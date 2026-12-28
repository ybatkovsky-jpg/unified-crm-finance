import { randomUUID } from 'node:crypto'
import type { ClaimEventType, ClaimLineKind, ClaimOperationStatus, ClaimSettlementStatus, Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/prisma'
import { ConflictError, NotFoundError, PostingForbidden, ValidationError } from '@/lib/db/errors'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import type { SessionUser } from '@/lib/auth/session'
import { isRoleCode } from '@/lib/auth/roles'
import { canActClaim, canAssignResponsible, canCreateClaim, canEditDraft, canViewAllClaims, canViewClaim, OPERATIONAL_CLAIM_LINE_KINDS, type ClaimAction } from '@/lib/claims/policy'
import { claimsModuleEnabled } from '@/lib/auth/pilot-scope'

type Tx = Prisma.TransactionClient
export type ClaimAuthorization = (tx: Tx) => Promise<SessionUser | null>
const operationStatuses: ClaimOperationStatus[] = ['DRAFT','SUBMITTED','APPROVED','REJECTED','IN_PROGRESS','RESOLVED','CLOSED','CANCELLED']
const enumLineKinds: ClaimLineKind[] = ['ADDITIONAL_MATERIAL', 'ADDITIONAL_PRODUCTION', 'ADDITIONAL_DELIVERY', 'ADDITIONAL_INSTALLATION', 'REVENUE_CORRECTION', 'COST_CORRECTION', 'CLIENT_COMPENSATION', 'SUPPLIER_RECOVERY', 'STOCK_RETURN']
const fullInclude = {
  Lines: { orderBy: { createdAt: 'asc' as const } },
  Events: { orderBy: [{ createdAt: 'asc' as const }, { claimVersion: 'asc' as const }, { id: 'asc' as const }] },
  Project: { select: { id: true, name: true, contactId: true, managerId: true, warrantyStartDate: true, warrantyEndDate: true, Contact: { select: { id: true } } } },
  Contact: { select: { id: true, firstName: true, lastName: true, companyName: true } },
  AcceptanceAct: { select: { id: true, number: true, status: true, signedAt: true } },
} satisfies Prisma.ClaimCaseInclude
type ClaimFull = Prisma.ClaimCaseGetPayload<{ include: typeof fullInclude }>

function dto(claim: ClaimFull) {
  const { Lines, Events, mutationTxid: _mutationTxid, ...rest } = claim
  return {
    ...rest,
    lines: Lines.map(line => ({ ...line, amountKopecks: line.amountKopecks.toString() })),
    events: Events,
  }
}

function object(value: unknown, label = 'Запрос'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError(`${label}: ожидается JSON-объект.`)
  return value as Record<string, unknown>
}
function rejectUnknown(body: Record<string, unknown>, allowed: string[]) {
  const unknown = Object.keys(body).filter(key => !allowed.includes(key))
  if (unknown.length) throw new ValidationError(`Неизвестное поле запроса: ${unknown[0]}.`)
}
function requiredText(value: unknown, label: string, max: number) {
  if (typeof value !== 'string') throw new ValidationError(`Поле ${label} обязательно.`)
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f]/.test(text)) throw new ValidationError(`Поле ${label}: непустой текст до ${max} символов.`)
  return text
}
function optionalText(value: unknown, label: string, max: number) {
  if (value === undefined || value === null || value === '') return null
  return requiredText(value, label, max)
}
function calendarDate(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ValidationError(`${label}: дата в формате YYYY-MM-DD.`)
  const date = new Date(`${value}T00:00:00.000Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new ValidationError(`${label}: некорректная дата.`)
  return date
}
function decimalKopecks(value: unknown) {
  let amount: bigint
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) amount = BigInt(value)
  else if (typeof value === 'string' && /^\d{1,16}$/.test(value)) amount = BigInt(value)
  else throw new ValidationError('amountKopecks должен быть целым положительным числом копеек.');
  if (amount <= 0n || amount > 999_999_999_999_999n) throw new ValidationError('Некорректная сумма строки рекламации.')
  return amount
}
function parseLines(value: unknown, allowExisting = false) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new ValidationError('lines: массив до 100 строк.')
  const rows = value.map((raw, index) => {
    const line = object(raw, `Строка ${index + 1}`)
    rejectUnknown(line, ['lineKind', 'amountKopecks', 'description', ...(allowExisting ? ['id'] : [])])
    if (typeof line.lineKind !== 'string' || !enumLineKinds.includes(line.lineKind as ClaimLineKind)) throw new ValidationError('Некорректный вид строки рекламации.')
    const existingId = allowExisting ? optionalText(line.id, 'id строки', 128) : null
    return {
      existing: existingId !== null,
      id: existingId ?? randomUUID(), lineKind: line.lineKind as ClaimLineKind,
      amountKopecks: decimalKopecks(line.amountKopecks),
      description: requiredText(line.description, 'описание строки', 2000),
    }
  })
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new ValidationError('Строка указана повторно.')
  return rows
}
function expectedVersion(input: Record<string, unknown>) {
  const value = input.expectedVersion
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError('Укажите expectedVersion — версию рекламации, которую вы просмотрели.')
  }
  return value
}
function lineSnapshot(line: { id: string; lineKind: ClaimLineKind; amountKopecks: bigint; description: string; status: string }) {
  return { id: line.id, lineKind: line.lineKind, amountKopecks: line.amountKopecks.toString(), description: line.description, status: line.status }
}
type JsonLineSnapshot = { id: string; lineKind: ClaimLineKind; amountKopecks: string; description: string; status: string }

async function assertResponsible(tx: Tx, userId: string, projectId: string, project: { managerId: string | null }) {
  const user = await tx.user.findFirst({ where: { id: userId, isActive: true, deletedAt: null }, select: {
    id: true, name: true, email: true, UserRole: { select: { Role: { select: { code: true } } } },
  } })
  if (!user) throw new ValidationError('Ответственный не найден или неактивен.')
  const roleCodes = user.UserRole.map(({ Role }) => Role.code).filter(isRoleCode)
  if (!canCreateClaim({ id: user.id, name: user.name, email: user.email, isActive: true, roleCodes },
    project, await isProjectMember(tx, projectId, user.id))) throw new ValidationError('Ответственный не имеет операционного доступа к проекту.')
  return user.id
}
export async function isProjectMember(tx: Tx, projectId: string, userId: string) {
  const member = await tx.projectMember.findFirst({ where: { projectId, userId, leftAt: null }, select: { id: true } })
  return Boolean(member)
}
async function detailTx(tx: Tx, id: string) {
  const claim = await tx.claimCase.findUnique({ where: { id }, include: fullInclude })
  if (!claim) throw new NotFoundError('Рекламация не найдена.')
  return claim
}
export async function freshClaimActor(tx: Tx, actor: SessionUser, authorize?: ClaimAuthorization) {
  const fresh = authorize ? await authorize(tx) : await lockFreshActorForUpdate(tx, actor.id)
  if (!fresh || fresh.id !== actor.id) throw new PostingForbidden('Сессия или полномочия устарели.')
  return fresh
}
export async function lockClaim(tx: Tx, id: string) {
  const reference = await tx.claimCase.findUnique({ where: { id }, select: { projectId: true } })
  if (!reference) throw new NotFoundError('Рекламация не найдена.')
  const project = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Project" WHERE id=${reference.projectId} AND "deletedAt" IS NULL FOR UPDATE`
  if (!project.length) throw new NotFoundError('Проект не найден.')
  await tx.$queryRaw`SELECT id FROM "ClaimCase" WHERE id=${id} FOR UPDATE`
  const claim = await tx.claimCase.findUnique({ where: { id }, include: { Project: { select: { managerId: true } } } })
  if (!claim) throw new NotFoundError('Рекламация не найдена.')
  return claim
}
async function event(tx: Tx, claimId: string, claimVersion: number, eventType: ClaimEventType, fromStatus: ClaimOperationStatus | null,
  toStatus: ClaimOperationStatus | null, actorId: string, reason: string | null = null, payload?: Prisma.InputJsonValue) {
  await tx.claimEvent.create({ data: { id: randomUUID(), claimId, claimVersion, eventType, fromStatus, toStatus, actorId, reason, ...(payload === undefined ? {} : { payload }) } })
}

export const claims = {
  async list(actor: SessionUser, filters: { projectId?: string | null; operationStatus?: string | null; page?: number; pageSize?: number } = {}) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    if (!actor.isActive) throw new PostingForbidden('Недостаточно прав для просмотра рекламаций.')
    const page = filters.page ?? 1, pageSize = filters.pageSize ?? 50
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
      (page - 1) * pageSize > 2_147_483_647)
      throw new ValidationError('Некорректные параметры страницы.')
    const where: Prisma.ClaimCaseWhereInput = { Project: { deletedAt: null } }
    if (filters.projectId) where.projectId = filters.projectId
    if (filters.operationStatus) {
      if (!operationStatuses.includes(filters.operationStatus as ClaimOperationStatus)) throw new ValidationError('Некорректный статус рекламации.')
      where.operationStatus = filters.operationStatus as ClaimOperationStatus
    }
    if (!canViewAllClaims(actor)) where.OR = [
      { Project: { managerId: actor.id } },
      { Project: { ProjectMember: { some: { userId: actor.id, leftAt: null } } } },
    ]
    const [rows, totalCount] = await prisma.$transaction([
      prisma.claimCase.findMany({ where, include: fullInclude, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.claimCase.count({ where }),
    ])
    return { data: rows.map(dto), count: rows.length, totalCount, page, pageSize, totalPages: Math.ceil(totalCount / pageSize) }
  },

  async get(id: string, actor: SessionUser) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const claim = await prisma.claimCase.findFirst({ where: { id, Project: { deletedAt: null } }, include: fullInclude })
    if (!claim) throw new NotFoundError('Рекламация не найдена.')
    if (!canViewClaim(actor, claim.Project, await isProjectMember(prisma as unknown as Tx, claim.projectId, actor.id))) throw new NotFoundError('Рекламация не найдена.')
    return dto(claim)
  },

  async create(actor: SessionUser, raw: unknown, authorize?: ClaimAuthorization) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const input = object(raw)
    rejectUnknown(input, ['projectId', 'acceptanceActId', 'caseType', 'reasonCode', 'description', 'discoveredAt', 'businessDate', 'responsibleUserId', 'lines'])
    const projectId = requiredText(input.projectId, 'projectId', 128)
    const caseType = input.caseType
    if (caseType !== 'WARRANTY' && caseType !== 'NON_WARRANTY') throw new ValidationError('caseType: WARRANTY или NON_WARRANTY.')
    const reasonCode = requiredText(input.reasonCode, 'reasonCode', 100)
    const description = requiredText(input.description, 'description', 10000)
    const discoveredAt = calendarDate(input.discoveredAt, 'discoveredAt')
    const businessDate = input.businessDate === undefined ? discoveredAt : calendarDate(input.businessDate, 'businessDate')
    const acceptanceActId = optionalText(input.acceptanceActId, 'acceptanceActId', 128)
    const responsibleInput = optionalText(input.responsibleUserId, 'responsibleUserId', 128)
    const lines = parseLines(input.lines)
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Prisma.TransactionClient
      const fresh = await freshClaimActor(tx, actor, authorize)
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId} AND "deletedAt" IS NULL FOR UPDATE`
      const project = await tx.project.findFirst({ where: { id: projectId, deletedAt: null }, select: { id: true, contactId: true, managerId: true, warrantyStartDate: true, warrantyEndDate: true } })
      if (!project) throw new NotFoundError('Проект не найден.')
      if (!canCreateClaim(fresh, project, await isProjectMember(tx, project.id, fresh.id))) throw new PostingForbidden('Недостаточно прав для создания рекламации по этому проекту.')
      if (caseType === 'WARRANTY') {
        if (!project.warrantyStartDate || !project.warrantyEndDate) throw new ValidationError('Не установлен гарантийный срок проекта.')
        const discovered = discoveredAt.toISOString().slice(0, 10)
        if (discovered < project.warrantyStartDate.toISOString().slice(0, 10) || discovered > project.warrantyEndDate.toISOString().slice(0, 10)) throw new ConflictError('Дата обнаружения вне гарантийного срока проекта.')
      }
      if (acceptanceActId) {
        const act = await tx.acceptanceAct.findFirst({ where: { id: acceptanceActId, projectId: project.id,
          ...(caseType === 'WARRANTY' ? { status: 'signed', signedAt: { not: null } } : {}) }, select: { id: true } })
        if (!act) throw new ValidationError('Акт приёмки не принадлежит выбранному проекту.')
      }
      const responsibleUserId = responsibleInput ? await assertResponsible(tx, responsibleInput, project.id, project) : null
      const year = businessDate.getUTCFullYear(), prefix = `CLM-${year}-`
      const last = await tx.claimCase.findFirst({ where: { number: { startsWith: prefix } }, orderBy: { number: 'desc' }, select: { number: true } })
      const next = last ? Number(last.number.slice(prefix.length)) + 1 : 1
      if (!Number.isSafeInteger(next) || next > 99999) throw new ConflictError('Исчерпан диапазон номеров рекламаций на год.')
      const id = randomUUID(), now = new Date()
      await tx.claimCase.create({ data: {
        id, number: `${prefix}${String(next).padStart(5, '0')}`, projectId: project.id, contactId: project.contactId, acceptanceActId,
        caseType, reasonCode, description, discoveredAt, businessDate,
        operationStatus: 'DRAFT', settlementStatus: lines.length ? 'PENDING' : 'NOT_REQUIRED',
        responsibleUserId, createdBy: fresh.id, updatedAt: now,
        Lines: { create: lines.map(({ existing: _existing, ...line }) => line) },
      } })
      await event(tx, id, 1, 'CREATED', null, 'DRAFT', fresh.id, null, {
        lineIds: lines.map(line => line.id),
        lines: lines.map(line => ({ id: line.id, lineKind: line.lineKind, amountKopecks: line.amountKopecks.toString(), description: line.description, status: 'DRAFT' })),
      })
      return dto(await detailTx(tx, id))
    }, { timeout: 15000, maxWait: 10000 })
  },

  async updateDraft(id: string, actor: SessionUser, raw: unknown, authorize?: ClaimAuthorization) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const input = object(raw)
    rejectUnknown(input, ['description', 'reasonCode', 'lines', 'expectedVersion'])
    const expected = expectedVersion(input)
    const data: Prisma.ClaimCaseUpdateInput = {}
    const nextDescription = input.description === undefined ? undefined : requiredText(input.description, 'description', 10000)
    const nextReasonCode = input.reasonCode === undefined ? undefined : requiredText(input.reasonCode, 'reasonCode', 100)
    if (nextDescription !== undefined) data.description = nextDescription
    if (nextReasonCode !== undefined) data.reasonCode = nextReasonCode
    const lines = input.lines === undefined ? undefined : parseLines(input.lines, true)
    if (!Object.keys(data).length && !lines) throw new ValidationError('Нет полей для изменения черновика.')
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Prisma.TransactionClient
      const fresh = await freshClaimActor(tx, actor, authorize)
      const claim = await lockClaim(tx,id)
      if (!canViewClaim(fresh, claim.Project, await isProjectMember(tx, claim.projectId, fresh.id))) throw new NotFoundError('Рекламация не найдена.')
      if (!canEditDraft(fresh, claim)) throw new ConflictError('Черновик рекламации уже недоступен для редактирования.')
      if (claim.version !== expected) throw new ConflictError('Версия рекламации устарела. Обновите данные и повторите.')
      const currentLines = lines ? await tx.claimLine.findMany({ where: { claimId: id, status: 'DRAFT' }, orderBy: { createdAt: 'asc' } }) : []
      const draftIds = new Set(currentLines.map(line => line.id))
      if (lines?.some(line => line.existing && !draftIds.has(line.id))) throw new ValidationError('Строка не принадлежит черновику рекламации.')
      if (lines) data.settlementStatus = lines.length ? 'PENDING' : 'NOT_REQUIRED'
      const fieldChanges: Record<string, { from: string; to: string }> = {}
      if (nextDescription !== undefined && nextDescription !== claim.description) fieldChanges.description = { from: claim.description, to: nextDescription }
      if (nextReasonCode !== undefined && nextReasonCode !== claim.reasonCode) fieldChanges.reasonCode = { from: claim.reasonCode, to: nextReasonCode }
      const oldById = new Map(currentLines.map(line => [line.id, line]))
      const lineChanges: {
        added: JsonLineSnapshot[]
        updated: Array<{ id: string; before: JsonLineSnapshot; after: JsonLineSnapshot }>
        cancelled: JsonLineSnapshot[]
      } = { added: [], updated: [], cancelled: [] }
      if (lines) {
        const kept = new Set(lines.map(line => line.id))
        for (const row of lines) {
          const after: JsonLineSnapshot = { id: row.id, lineKind: row.lineKind, amountKopecks: row.amountKopecks.toString(), description: row.description, status: 'DRAFT' }
          if (row.existing) {
            const old = oldById.get(row.id)!
            const before = lineSnapshot(old)
            if (JSON.stringify(before) !== JSON.stringify(after)) lineChanges.updated.push({ id: row.id, before, after })
          } else lineChanges.added.push(after)
        }
        for (const old of currentLines) if (!kept.has(old.id)) lineChanges.cancelled.push({ ...lineSnapshot(old), status: 'CANCELLED' })
      }
      await tx.claimCase.update({ where: { id }, data: { ...data, version: { increment: 1 }, updatedAt: new Date() } })
      const kept = new Set(lines?.map(line => line.id) ?? [])
      if (lines) {
        for (const { existing, id: lineId, ...line } of lines) {
          if (existing) await tx.claimLine.update({ where: { id: lineId }, data: line })
          else await tx.claimLine.create({ data: { id: lineId, claimId: id, ...line } })
        }
        await tx.claimLine.updateMany({ where: { claimId: id, status: 'DRAFT', id: { notIn: [...kept] } }, data: { status: 'CANCELLED' } })
      }
      await event(tx, id, claim.version+1, 'UPDATED', 'DRAFT', 'DRAFT', fresh.id, null, lines
        ? { fields: fieldChanges, lines: lineChanges }
        : { fields: fieldChanges })
      return dto(await detailTx(tx, id))
    }, { timeout: 15000, maxWait: 10000 })
  },

  async act(id: string, action: ClaimAction, actor: SessionUser, raw: unknown = {}, authorize?: ClaimAuthorization) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const actions: ClaimAction[] = ['assign', 'submit', 'approve', 'reject', 'start', 'resolve', 'close', 'cancel']
    if (!actions.includes(action)) throw new NotFoundError('Действие рекламации не найдено.')
    const input = object(raw)
    const actionKeys: Record<ClaimAction, string[]> = {
      assign: ['responsibleUserId', 'reason'], submit: ['reason'], approve: ['reason'], reject: ['reason'],
      start: ['reason'], resolve: ['reason'], close: ['reason'], cancel: ['reason'],
    }
    rejectUnknown(input, ['expectedVersion', ...actionKeys[action]])
    const expected = expectedVersion(input)
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Prisma.TransactionClient
      const fresh = await freshClaimActor(tx, actor, authorize)
      const claim = await lockClaim(tx,id)
      if (!canViewClaim(fresh, claim.Project, await isProjectMember(tx, claim.projectId, fresh.id))) throw new NotFoundError('Рекламация не найдена.')
      if (!canActClaim(fresh, claim, action)) {
        const statusInvalid = (action === 'submit' && claim.operationStatus !== 'DRAFT') ||
          (action === 'approve' || action === 'reject') && claim.operationStatus !== 'SUBMITTED' ||
          (action === 'start' && claim.operationStatus !== 'APPROVED') ||
          (action === 'resolve' && claim.operationStatus !== 'IN_PROGRESS') ||
          (action === 'close' && claim.operationStatus !== 'RESOLVED')
        throw statusInvalid ? new ConflictError('Переход статуса рекламации недопустим.') : new PostingForbidden('Недостаточно прав для этого действия с рекламацией.')
      }
      if (claim.version !== expected) throw new ConflictError('Версия рекламации устарела. Обновите данные и повторите.')
      const reason = optionalText(input.reason, 'reason', 2000)
      if ((action === 'reject' || action === 'cancel') && !reason) throw new ValidationError('Укажите причину.')
      const now = new Date()
      const eventType: Record<ClaimAction, ClaimEventType> = {
        assign: 'ASSIGNED', submit: 'SUBMITTED', approve: 'APPROVED', reject: 'REJECTED',
        start: 'STARTED', resolve: 'RESOLVED', close: 'CLOSED', cancel: 'CANCELLED',
      }
      if (action === 'assign') {
        if (!canAssignResponsible(fresh, claim)) throw new PostingForbidden('Недостаточно прав для назначения ответственного.')
        const responsibleUserId = await assertResponsible(tx, requiredText(input.responsibleUserId, 'responsibleUserId', 128), claim.projectId, claim.Project)
        await tx.claimCase.update({ where: { id }, data: { responsibleUserId, version: { increment: 1 }, updatedAt: now } })
        await event(tx, id, claim.version+1, 'ASSIGNED', claim.operationStatus, claim.operationStatus, fresh.id, reason, {
          previousResponsibleUserId: claim.responsibleUserId, responsibleUserId,
        })
        return dto(await detailTx(tx, id))
      }
      if (action === 'close' && !['SETTLED', 'NOT_REQUIRED'].includes(claim.settlementStatus)) throw new ConflictError('Операционное закрытие запрещено при неурегулированных финансовых обязательствах.')
      if (action === 'cancel' && await tx.claimSettlement.findFirst({ where: { claimId: id, status: { in: ['SUBMITTED', 'APPROVED'] } }, select: { id: true } })) {
        throw new ConflictError('Сначала завершите рассмотрение или отзовите финансовое урегулирование.')
      }
      if (action === 'cancel' && await tx.claimSettlement.findFirst({ where: { claimId: id, status: 'EXECUTED' }, select: { id: true } })) {
        throw new ConflictError('Рекламация с исполненным финансовым урегулированием не может быть отменена.')
      }
      const nextStatus = action === 'cancel' ? 'CANCELLED' as const : ({
        submit: 'SUBMITTED', approve: 'APPROVED', reject: 'REJECTED', start: 'IN_PROGRESS', resolve: 'RESOLVED', close: 'CLOSED',
      } as const)[action]
      const data: Prisma.ClaimCaseUpdateInput = { operationStatus: nextStatus, version: { increment: 1 }, updatedAt: now }
      const lineStatusActions = action === 'approve' || action === 'reject' || action === 'cancel'
      const beforeLines = lineStatusActions ? await tx.claimLine.findMany({ where: { claimId: id }, orderBy: { createdAt: 'asc' } }) : []
      if (action === 'approve') { data.Approver = { connect: { id: fresh.id } }; data.approvedAt = now }
      if (action === 'close') { data.Closer = { connect: { id: fresh.id } }; data.closedAt = now }
      if (action === 'cancel') data.cancelReason = reason
      if (action === 'reject' || action === 'cancel') data.settlementStatus = 'NOT_REQUIRED'
      await tx.claimCase.update({ where: { id }, data })
      if (action === 'approve') await tx.claimLine.updateMany({ where: { claimId: id, status: 'DRAFT', lineKind: { in: [...OPERATIONAL_CLAIM_LINE_KINDS] as ClaimLineKind[] } }, data: { status: 'APPROVED', updatedAt: now } })
      if (action === 'reject' || action === 'cancel') await tx.claimLine.updateMany({ where: { claimId: id, status: { in: ['DRAFT','APPROVED'] } }, data: { status: 'CANCELLED', updatedAt: now } })
      const afterLines = lineStatusActions ? await tx.claimLine.findMany({ where: { claimId: id }, orderBy: { createdAt: 'asc' } }) : []
      const beforeStatus = new Map(beforeLines.map(line => [line.id, line.status]))
      const lineStatusChanges = afterLines.filter(line => beforeStatus.get(line.id) !== line.status).map(line => ({
        id: line.id, lineKind: line.lineKind, amountKopecks: line.amountKopecks.toString(),
        fromStatus: beforeStatus.get(line.id), toStatus: line.status,
      }))
      await event(tx, id, claim.version+1, eventType[action], claim.operationStatus, nextStatus, fresh.id, reason,
        lineStatusChanges.length ? { lineStatusChanges } : undefined)
      return dto(await detailTx(tx, id))
    }, { timeout: 15000, maxWait: 10000 })
  },
}

export type { ClaimAction }
