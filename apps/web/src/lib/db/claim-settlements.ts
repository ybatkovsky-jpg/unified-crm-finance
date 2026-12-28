import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { SessionUser } from '@/lib/auth/session'
import { canCreateClaim, canViewClaim, isClaimDirector } from '@/lib/claims/policy'
import { parseFinanceIdempotencyKey } from '@/lib/finance/recognition-input'
import { prisma } from '@/lib/db/prisma'
import { ConflictError, NotFoundError, PostingForbidden, ValidationError } from '@/lib/db/errors'
import { lockFinancialWriter } from '@/lib/db/financial-lock-order'
import { freshClaimActor, isProjectMember, lockClaim, type ClaimAuthorization } from '@/lib/db/claims'
import { assertSettlementBindings, normalizeSettlementBinding, type SettlementBinding } from '@/lib/db/claim-settlement-bindings'
import { claimsModuleEnabled } from '@/lib/auth/pilot-scope'

type Tx = Prisma.TransactionClient
const include = { Lines: { orderBy: { claimLineId: 'asc' as const } } } satisfies Prisma.ClaimSettlementInclude
type Proposal = Prisma.ClaimSettlementGetPayload<{ include: typeof include }>
const eligibleStates = ['APPROVED', 'IN_PROGRESS', 'RESOLVED']

function dto(proposal: Proposal) {
  const { Lines, mutationTxid: _mutationTxid, requestHash: _requestHash, ...rest } = proposal
  return { ...rest, lines: Lines.map(line => ({ ...line, amountKopecks: line.amountKopecks.toString() })) }
}

function inputObject(raw: unknown, fields: string[]) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('Ожидается JSON-объект.')
  const input = raw as Record<string, unknown>
  if (Object.keys(input).some(key => !fields.includes(key))) throw new ValidationError('Неизвестное поле запроса.')
  return input
}

function version(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) throw new ValidationError('Укажите актуальную версию записи.')
  return value
}

function parseProposal(raw: unknown) {
  const input = inputObject(raw, ['expectedClaimVersion', 'lines'])
  const expectedClaimVersion = version(input.expectedClaimVersion)
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 100) throw new ValidationError('Укажите от 1 до 100 строк урегулирования.')
  const lines = input.lines.map(rawLine => {
    const line = inputObject(rawLine, ['claimLineId', 'binding'])
    if (typeof line.claimLineId !== 'string' || !line.claimLineId || line.claimLineId.length > 128) throw new ValidationError('Некорректная строка рекламации.')
    return { claimLineId: line.claimLineId, binding: normalizeSettlementBinding(line.binding) }
  }).sort((a, b) => a.claimLineId.localeCompare(b.claimLineId))
  if (new Set(lines.map(line => line.claimLineId)).size !== lines.length) throw new ValidationError('Строка указана повторно.')
  return { expectedClaimVersion, lines }
}

function assertEligible(claim: { operationStatus: string; settlementStatus: string }) {
  if (!eligibleStates.includes(claim.operationStatus) || claim.settlementStatus !== 'PENDING')
    throw new ConflictError('Рекламация недоступна для финансового урегулирования.')
}

async function authorizedClaim(tx: Tx, claimId: string, actor: SessionUser, authorize?: ClaimAuthorization) {
  const fresh = await freshClaimActor(tx, actor, authorize)
  await lockFinancialWriter(tx)
  const claim = await lockClaim(tx, claimId)
  const member = await isProjectMember(tx, claim.projectId, fresh.id)
  if (!canViewClaim(fresh, claim.Project, member)) throw new NotFoundError('Рекламация не найдена.')
  return { fresh, claim, member }
}

async function currentLines(tx: Tx, claimId: string, proposed: Array<{ claimLineId: string; binding: SettlementBinding }>) {
  const rows = await tx.claimLine.findMany({ where: { claimId, status: { not: 'CANCELLED' } }, orderBy: { id: 'asc' } })
  const byId = new Map(proposed.map(line => [line.claimLineId, line.binding]))
  if (rows.length === 0 || rows.length !== proposed.length || rows.some(row => !byId.has(row.id))) throw new ValidationError('Урегулирование должно содержать все действующие строки рекламации.')
  return rows.map(row => ({ id: row.id, lineKind: row.lineKind, amountKopecks: row.amountKopecks, binding: byId.get(row.id)! }))
}

export const claimSettlements = {
  async list(claimId: string, actor: SessionUser) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const claim = await prisma.claimCase.findFirst({ where: { id: claimId, Project: { deletedAt: null } }, include: { Project: { select: { managerId: true, ProjectMember: { where: { userId: actor.id, leftAt: null }, select: { id: true } } } } } })
    if (!claim || !canViewClaim(actor, claim.Project, claim.Project.ProjectMember.length > 0)) throw new NotFoundError('Рекламация не найдена.')
    const rows = await prisma.claimSettlement.findMany({ where: { claimId }, include, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] })
    return rows.map(dto)
  },

  async submit(claimId: string, rawKey: unknown, raw: unknown, actor: SessionUser, authorize?: ClaimAuthorization) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const key = parseFinanceIdempotencyKey(rawKey)
    const input = parseProposal(raw)
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx
      const { fresh, claim, member } = await authorizedClaim(tx, claimId, actor, authorize)
      if (!fresh.roleCodes.includes('accountant') && !canCreateClaim(fresh, claim.Project, member)) throw new PostingForbidden('Недостаточно прав для подготовки урегулирования.')
      const [fingerprint] = await tx.$queryRaw<Array<{ hash: string }>>`SELECT public.crm_claim_settlement_request_hash(${claimId}, ${input.expectedClaimVersion}::integer, ${JSON.stringify(input.lines)}::jsonb) AS hash`
      const requestHash = fingerprint.hash
      const existing = await tx.claimSettlement.findUnique({ where: { idempotencyKey: key }, include })
      if (existing) {
        if (existing.claimId !== claimId || existing.createdBy !== fresh.id || existing.requestHash !== requestHash) throw new ConflictError('Ключ идемпотентности уже использован.')
        return { data: dto(existing), replayed: true }
      }
      assertEligible(claim)
      if (claim.version !== input.expectedClaimVersion) throw new ConflictError('Версия рекламации устарела. Обновите данные и повторите.')
      const live = await tx.claimSettlement.findFirst({ where: { claimId, status: { in: ['SUBMITTED', 'APPROVED'] } }, select: { id: true } })
      if (live) throw new ConflictError('Для рекламации уже существует действующее урегулирование.')
      const lines = await currentLines(tx, claimId, input.lines)
      await assertSettlementBindings(tx, claim, lines)
      const proposal = await tx.claimSettlement.create({ data: {
        id: randomUUID(), claimId, claimVersion: claim.version, createdBy: fresh.id, idempotencyKey: key, requestHash,
        Lines: { create: lines.map(line => ({ id: randomUUID(), claimLineId: line.id, lineKind: line.lineKind, amountKopecks: line.amountKopecks, binding: line.binding })) },
      }, include })
      return { data: dto(proposal), replayed: false }
    }, { timeout: 15000, maxWait: 10000 })
  },

  async review(claimId: string, proposalId: string, decision: 'approve' | 'reject' | 'void', raw: unknown, actor: SessionUser, authorize?: ClaimAuthorization) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const input = inputObject(raw, ['expectedVersion', 'reason'])
    const expected = version(input.expectedVersion)
    const reason = typeof input.reason === 'string' ? input.reason.trim() || null : null
    if ((input.reason != null && typeof input.reason !== 'string') || (reason && reason.length > 2000) || (decision !== 'approve' && !reason)) throw new ValidationError('Укажите корректную причину решения.')
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx
      const { fresh, claim } = await authorizedClaim(tx, claimId, actor, authorize)
      const proposal = await tx.claimSettlement.findFirst({ where: { id: proposalId, claimId }, include })
      if (!proposal) throw new NotFoundError('Урегулирование не найдено.')
      if (!isClaimDirector(fresh) || proposal.createdBy === fresh.id) throw new PostingForbidden('Согласование доступно независимому директору.')
      const requiredStatus = decision === 'void' ? 'APPROVED' : 'SUBMITTED'
      if (proposal.status !== requiredStatus || proposal.version !== expected) throw new ConflictError('Версия или статус урегулирования изменились.')
      assertEligible(claim)
      if (decision === 'approve') {
        const lines = await currentLines(tx, claimId, proposal.Lines.map(line => ({ claimLineId: line.claimLineId, binding: normalizeSettlementBinding(line.binding) })))
        const snapshots = new Map(proposal.Lines.map(line => [line.claimLineId, line]))
        if (lines.some(line => snapshots.get(line.id)?.amountKopecks !== line.amountKopecks || snapshots.get(line.id)?.lineKind !== line.lineKind))
          throw new ConflictError('Состав урегулирования изменился.')
        await assertSettlementBindings(tx, claim, lines)
      }
      const now = new Date()
      const changes: Prisma.ClaimSettlementUncheckedUpdateInput = { version: { increment: 1 }, updatedAt: now }
      if (decision === 'approve') Object.assign(changes, { status: 'APPROVED', approvedBy: fresh.id, approvedAt: now, reason })
      if (decision === 'reject') Object.assign(changes, { status: 'REJECTED', rejectedBy: fresh.id, rejectedAt: now, reason })
      if (decision === 'void') Object.assign(changes, { status: 'VOIDED', voidedBy: fresh.id, voidedAt: now, voidReason: reason })
      const result = await tx.claimSettlement.update({ where: { id: proposalId }, data: changes, include })
      return dto(result)
    }, { timeout: 15000, maxWait: 10000 })
  },
}
