import { parseProductionCalendarDate } from './production-calendar-date'
import { productionContext } from './production-history'
import { lockProjectRow } from './project-open'
import { requireOrderKickoff } from './order-kickoff'
import { editable } from './production-policy'
import {lockFinancialWriter} from './financial-lock-order'
import { randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import type { Prisma } from '@prisma/client'
import { dateRange, lockProductionRow, freshProductionActor, AccessError } from './production-lifecycle'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { permitsProductionAction, productionActionScope } from '@/lib/auth/production-actions'
import type { SessionUser } from '@/lib/auth/session'

export async function getMailProduction(id: string, actor: SessionUser, manage = false, db: Prisma.TransactionClient = prisma as unknown as Prisma.TransactionClient) {
  const production = await db.production.findFirst({
    where: { id, deletedAt: null, Project: { deletedAt: null } },
    include: {
      Project: { select: { managerId: true, externalNumber: true, name: true, status: true } },
      Counterparty: { select: { email: true, name: true, deletedAt: true } },
    },
  })
  if (!production) throw new NotFoundError('Наряд не найден.')
  const allowed = permitsProductionAction(actor,manage?'mail':'view',production.Project)
  if (!allowed) throw new NotFoundError('Наряд не найден.')
  return production
}

const mailSelect = {
  id: true, direction: true, status: true, addressFrom: true, addressTo: true,
  subject: true, body: true, warning: true, createdAt: true,
  Attachment: { select: { id: true, name: true, size: true } },
} as const

export function listProductionMail(productionId: string | null, actor:SessionUser, db:Prisma.TransactionClient=prisma as unknown as Prisma.TransactionClient) {
  const scope=productionActionScope(actor.roleCodes,'view')
  if(scope==='none'||(productionId===null&&productionActionScope(actor.roleCodes,'mail')!=='all'))throw new AccessError(403)
  return db.productionMail.findMany({
    where: { productionId, ...(productionId == null ? { direction: 'incoming' } : {Production:{deletedAt:null,Project:{deletedAt:null,...(scope==='own'?{managerId:actor.id}:{})}}}) },
    select: mailSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50,
  })
}

export async function authorizeManualMailbox(actorId:string,productionId:string) {
 return prisma.$transaction(async extended=>{
  const tx=extended as unknown as Prisma.TransactionClient
  const actor=await freshProductionActor(tx,actorId)
  if(productionActionScope(actor.roleCodes,'mail')==='none')throw new AccessError(403)
  await getMailProduction(productionId,actor,true,tx)
 })
}
export function findOutgoingMail(id: string, productionId: string, actorId:string) {
 return prisma.$transaction(async extended=>{
  const tx=extended as unknown as Prisma.TransactionClient
  const actor=await freshProductionActor(tx,actorId)
  if(productionActionScope(actor.roleCodes,'mail')==='none')throw new AccessError(403)
  await lockFinancialWriter(tx)
  await lockProductionRow(tx,productionId)
  const p=await getMailProduction(productionId,actor,true,tx)
  await lockProjectRow(tx,p.projectId)
  await getMailProduction(productionId,actor,true,tx)
  return tx.productionMail.findFirst({where:{id,productionId,direction:'outgoing'},select:mailSelect})
 })
}

// Financial writer -> production -> project -> mail row. No network I/O in this transaction.
async function target(tx: Prisma.TransactionClient, id:string) {
  await lockProductionRow(tx,id)
  const p = await tx.production.findFirst({where:{id,deletedAt:null},select:{projectId:true,status:true}})
  if (!p) return null
  await lockProjectRow(tx,p.projectId)
  const project = await tx.project.findFirst({where:{id:p.projectId,deletedAt:null},select:{status:true}})
  return project && project.status!=='completed' && editable(p.status) ? p : null
}

async function managedTarget(tx:Prisma.TransactionClient,id:string,actor:SessionUser) {
  const available=await target(tx,id)
  const p=await getMailProduction(id,actor,true,tx)
  if(!available)throw new ConflictError('Наряд или заказ закрыт.')
  return p
}

export async function createOutgoingMail(data: {
  id: string; productionId: string; messageId: string; addressFrom: string;
  addressTo: string; subject: string; body: string;
}, actor:SessionUser, expectedUpdatedAt:Date) {
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    actor=await freshProductionActor(tx,actor.id)
    await lockFinancialWriter(tx)
    const p=await managedTarget(tx,data.productionId,actor)
    if(p.updatedAt.getTime()!==expectedUpdatedAt.getTime() || p.Counterparty?.deletedAt ||
       p.Counterparty?.email?.trim()!==data.addressTo)throw new ConflictError('Данные наряда изменились. Обновите страницу.')
    await requireOrderKickoff(p.projectId,tx)
    await productionContext(tx,actor.id,'mail-send')
    return tx.productionMail.create({data:{...data,direction:'outgoing',status:'sending'},select:mailSelect})
  })
}

// Record a receipt for an admitted send even if the order has since closed.
export async function finishOutgoingMail(id:string, actorId:string, status:'sent'|'failed', warning:string|null=null) {
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    await productionContext(tx,actorId,'mail-result')
    return tx.productionMail.update({where:{id,direction:'outgoing',status:'sending'},data:{status,warning},select:mailSelect})
  })
}

export async function getMailboxCursor(mailbox: string) {
  const { _max } = await prisma.productionMail.aggregate({ where: { mailbox }, _max: { uid: true } })
  return _max.uid ?? 0
}

export async function storeIncomingMail(data: {
  mailbox: string; uid: number; addressFrom: string; addressTo: string; messageId?: string;
  subject: string; body: string; references: string[]; warning?: string;
  attachments: { name: string; content: Uint8Array<ArrayBuffer> }[];
}, actorId:string, manualProductionId?:string) {
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    if(manualProductionId!==undefined){
      const actor=await freshProductionActor(tx,actorId)
      if(productionActionScope(actor.roleCodes,'mail')==='none')throw new AccessError(403)
      await getMailProduction(manualProductionId,actor,true,tx)
    }
    await lockFinancialWriter(tx)
    const key=JSON.stringify([data.mailbox,data.uid])
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261223,hashtext(${key}))`
    const existing=await tx.productionMail.findUnique({
      where:{mailbox_uid:{mailbox:data.mailbox,uid:data.uid}},select:{id:true,productionId:true}
    })
    if(existing)return existing
    const { references, attachments, ...message } = data
    const related = references.length && data.addressFrom ? await tx.productionMail.findFirst({
      where: {
        direction: 'outgoing',
        status: { in: ['sent', 'sending'] },
        messageId: { in: references },
        addressTo: { equals: data.addressFrom, mode: 'insensitive' },
        Production: { deletedAt: null, Project: { deletedAt: null } },
      },
      select: { id:true, productionId: true },
      orderBy: [{ createdAt: 'desc' },{id:'desc'}],
    }) : null
    let productionId:string|null=null
    if(related?.productionId && await target(tx,related.productionId)){
      await tx.$queryRaw`SELECT id FROM "ProductionMail" WHERE id=${related.id} FOR UPDATE`
      const valid=await tx.productionMail.findFirst({where:{id:related.id,productionId:related.productionId,
        direction:'outgoing',status:{in:['sent','sending']}},select:{id:true}})
      if(valid) productionId=related.productionId
    }
    await productionContext(tx,actorId,'mail-receive')
    return tx.productionMail.create({
      data: {
        ...message, id: randomUUID(), productionId,
        direction: 'incoming', status: 'received',
        Attachment: { create: attachments.map(({ name, content }) => ({
          id: randomUUID(), name, content, size: content.byteLength,
        })) },
      },
      select: { id: true, productionId: true },
    })
  })
}

export async function attachIncomingMail(id:string, productionId:string, actor:SessionUser) {
  if(productionActionScope(actor.roleCodes,'mail')==='none')throw new NotFoundError('Письмо недоступно.')
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    actor=await freshProductionActor(tx,actor.id)
    await lockFinancialWriter(tx)
    await managedTarget(tx,productionId,actor)
    await productionContext(tx,actor.id,'mail-attach')
    const result = await tx.productionMail.updateMany({
      where: { id, productionId: null, direction: 'incoming' },
      data: { productionId },
    })
    if (!result.count) throw new ConflictError('Письмо уже распределено или недоступно.')
  })
}

export async function confirmProductionMailDate(id: string, value: unknown, actor: SessionUser) {
  // Retain the mail endpoint's date-only contract and conceal inaccessible records.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError('Укажите согласованную дату в формате ГГГГ-ММ-ДД.')
  }
  const date = parseProductionCalendarDate(value)
  if (!date) throw new ValidationError('Укажите согласованную дату.')
  return prisma.$transaction(async extended => {
    const tx = extended as unknown as Prisma.TransactionClient
    actor=await freshProductionActor(tx,actor.id)
    await lockFinancialWriter(tx)
    await lockProductionRow(tx, id)
    // Stabilize project ownership while the mail policy is checked again.
    const current = await tx.production.findFirst({ where: { id, deletedAt: null }, select: { projectId: true } })
    if (!current) throw new NotFoundError('Наряд не найден.')
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${current.projectId} FOR UPDATE`
    const production = await getMailProduction(id, actor, true, tx)
    // Scope has been checked under the project row lock. Confirming a date mutates
    // the production order and must obey the same terminal guard as PATCH.
    if (production.Project.status === 'completed') throw new ConflictError('Заказ уже закрыт.')
    if (!editable(production.status)) throw new ConflictError('Нельзя изменить срок закрытого наряда.')
    dateRange(production.plannedStartDate, date)
    const reply = await tx.productionMail.findFirst({
      where: { productionId: id, direction: 'incoming' }, select: { id: true },
    })
    if (!reply) throw new ConflictError('Сначала получите подтверждение от партнёра.')
    const now = new Date()
    await productionContext(tx,actor.id,'confirm-date')
    return tx.production.update({
      where: { id, deletedAt: null },
      data: { plannedEndDate: date, partnerConfirmedAt: now, updatedAt: now },
    })
  }, { isolationLevel: 'ReadCommitted' })
}

export async function getProductionMailAttachment(id: string,actor:SessionUser) {
  const scope=productionActionScope(actor.roleCodes,'view')
  if(scope==='none')throw new NotFoundError('Вложение не найдено.')
  return prisma.productionMailAttachment.findFirst({
    where: { id,Mail:{Production:{deletedAt:null,Project:{deletedAt:null,...(scope==='own'?{managerId:actor.id}:{})}}} },
    select: { name: true, content: true, Mail: { select: { productionId: true } } },
  })
}
