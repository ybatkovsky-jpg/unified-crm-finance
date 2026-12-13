import { randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { ConflictError, NotFoundError } from './errors'
import { canManageProduction, canViewAllProjects, hasSection } from '@/lib/auth/roles'
import type { SessionUser } from '@/lib/auth/session'

export async function getMailProduction(id: string, actor: SessionUser, manage = false) {
  const production = await prisma.production.findFirst({
    where: { id, deletedAt: null, Project: { deletedAt: null } },
    include: {
      Project: { select: { managerId: true, externalNumber: true, name: true } },
      Counterparty: { select: { email: true, name: true, deletedAt: true } },
    },
  })
  if (!production || !hasSection(actor.roleCodes, 'projects')) throw new NotFoundError('Наряд не найден.')
  const ownsProject = production.Project.managerId === actor.id
  const allowed = manage ? canManageProduction(actor.roleCodes, ownsProject)
    : ownsProject || canViewAllProjects(actor.roleCodes)
  if (!allowed) throw new NotFoundError('Наряд не найден.')
  return production
}

const mailSelect = {
  id: true, direction: true, status: true, addressFrom: true, addressTo: true,
  subject: true, body: true, warning: true, createdAt: true,
  Attachment: { select: { id: true, name: true, size: true } },
} as const

export function listProductionMail(productionId: string | null) {
  return prisma.productionMail.findMany({
    where: { productionId, ...(productionId == null ? { direction: 'incoming' } : {}) },
    select: mailSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50,
  })
}

export function findOutgoingMail(id: string, productionId: string) {
  return prisma.productionMail.findFirst({ where: { id, productionId, direction: 'outgoing' }, select: mailSelect })
}

export async function createOutgoingMail(data: {
  id: string; productionId: string; messageId: string; addressFrom: string;
  addressTo: string; subject: string; body: string;
}) {
  return prisma.productionMail.create({ data: { ...data, direction: 'outgoing', status: 'sending' }, select: mailSelect })
}

export async function finishOutgoingMail(id: string, status: 'sent' | 'failed', warning: string | null = null) {
  return prisma.productionMail.update({ where: { id }, data: { status, warning }, select: mailSelect })
}

export async function getMailboxCursor(mailbox: string) {
  const { _max } = await prisma.productionMail.aggregate({ where: { mailbox }, _max: { uid: true } })
  return _max.uid ?? 0
}

export async function storeIncomingMail(data: {
  mailbox: string; uid: number; addressFrom: string; addressTo: string; messageId?: string;
  subject: string; body: string; references: string[]; warning?: string;
  attachments: { name: string; content: Uint8Array<ArrayBuffer> }[];
}) {
  const { references, attachments, ...message } = data
  const related = references.length && data.addressFrom ? await prisma.productionMail.findFirst({
    where: {
      direction: 'outgoing',
      status: { in: ['sent', 'sending'] },
      messageId: { in: references },
      addressTo: { equals: data.addressFrom, mode: 'insensitive' },
      Production: { deletedAt: null, Project: { deletedAt: null } },
    },
    select: { productionId: true },
    orderBy: { createdAt: 'desc' },
  }) : null
  return prisma.productionMail.upsert({
    where: { mailbox_uid: { mailbox: data.mailbox, uid: data.uid } },
    create: {
      ...message, id: randomUUID(), productionId: related?.productionId ?? null,
      direction: 'incoming', status: 'received',
      Attachment: { create: attachments.map(({ name, content }) => ({
        id: randomUUID(), name, content, size: content.byteLength,
      })) },
    },
    update: {},
    select: { id: true, productionId: true },
  })
}

export async function attachIncomingMail(id: string, productionId: string) {
  const result = await prisma.productionMail.updateMany({
    where: { id, productionId: null, direction: 'incoming' },
    data: { productionId },
  })
  if (!result.count) throw new ConflictError('Письмо уже распределено или недоступно.')
}

export async function confirmProductionMailDate(id: string, date: Date) {
  const reply = await prisma.productionMail.findFirst({
    where: { productionId: id, direction: 'incoming' }, select: { id: true },
  })
  if (!reply) throw new ConflictError('Сначала получите подтверждение от партнёра.')
  await prisma.production.update({
    where: { id, deletedAt: null }, data: { plannedEndDate: date, partnerConfirmedAt: new Date(), updatedAt: new Date() },
  })
}

export async function getProductionMailAttachment(id: string) {
  return prisma.productionMailAttachment.findUnique({
    where: { id },
    select: { name: true, content: true, Mail: { select: { productionId: true } } },
  })
}
