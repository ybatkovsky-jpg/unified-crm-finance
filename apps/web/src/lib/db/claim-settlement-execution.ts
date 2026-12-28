import { randomUUID } from 'node:crypto'
import type { ClaimFinancialEffect, Prisma } from '@prisma/client'
import type { SessionUser } from '@/lib/auth/session'
import { canViewClaim } from '@/lib/claims/policy'
import { trustedBrokerClaimExecutionGrant, TrustedBrokerUnavailable } from '@/lib/auth/trusted-broker-client'
import { prisma } from '@/lib/db/prisma'
import { ConflictError, NotFoundError, PostingForbidden, ValidationError } from '@/lib/db/errors'
import { parseFinanceIdempotencyKey } from '@/lib/finance/recognition-input'
import { resolveBusinessPeriod } from '@/lib/finance/business-date'
import { assertSettlementBindings, normalizeSettlementBinding, type SettlementBinding } from '@/lib/db/claim-settlement-bindings'
import { claimsModuleEnabled } from '@/lib/auth/pilot-scope'
import {
  canonicalClaimExecutionOperation,
  claimExecutionRequestHash,
  CLAIM_EXECUTION_COMMAND_PREFIX,
  type ClaimExecutionGrant,
  type ClaimExecutionOperation,
} from '@/lib/finance/claim-execution-grant-contract'

type Tx = Prisma.TransactionClient
type ExecuteResult = {
  status: 'EXECUTE' | 'REPLAY'
  commandKey: string
  requestHash?: string
  actorId?: string
  authorityId?: string
  businessDate?: string
  expectedVersion?: number
  claimId?: string
  settlementId?: string
  result?: unknown
}

export type ClaimSettlementExecutionGrantSource = (operation: ClaimExecutionOperation) => Promise<ClaimExecutionGrant>

const settlementInclude = { Lines: { orderBy: { claimLineId: 'asc' as const } } } satisfies Prisma.ClaimSettlementInclude
type SettlementWithLines = Prisma.ClaimSettlementGetPayload<{ include: typeof settlementInclude }>

function parseInput(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('Ожидается JSON-объект.')
  const input = raw as Record<string, unknown>
  if (Object.keys(input).some(key => key !== 'expectedVersion' && key !== 'businessDate')) throw new ValidationError('Неизвестное поле запроса.')
  const version = input.expectedVersion
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || version > 2_147_483_647) {
    throw new ValidationError('Укажите актуальную версию урегулирования.')
  }
  const period = resolveBusinessPeriod(input.businessDate, new Date())
  return { expectedVersion: version, businessDate: period.businessDate.toISOString().slice(0, 10) }
}

function settlementDto(s: SettlementWithLines) {
  const { Lines, mutationTxid: _mutationTxid, ...rest } = s
  return { ...rest, lines: Lines.map(line => ({ ...line, amountKopecks: line.amountKopecks.toString() })) }
}

function effectDto(e: ClaimFinancialEffect) {
  return { ...e, amountKopecks: e.amountKopecks.toString() }
}

function mapExecutionError(error: unknown): never {
  if (error instanceof ValidationError || error instanceof ConflictError || error instanceof NotFoundError ||
      error instanceof PostingForbidden || error instanceof TrustedBrokerUnavailable) throw error
  const message = error instanceof Error ? error.message : String(error)
  if (/GRANT_ACTOR_DENIED|GRANT_SESSION_DENIED|CLAIM_EXECUTION_INDEPENDENCE_REQUIRED|GRANT_INVALID|GRANT_UNREGISTERED|GRANT_OPERATION_MISMATCH|permission denied/i.test(message)) {
    throw new PostingForbidden('Недостаточно полномочий или сессия устарела.')
  }
  if (/CRM_PERIOD_CLOSED/.test(message)) throw new ConflictError('Финансовый период закрыт.')
  if (/CLAIM_EXECUTION_EFFECT_UNSUPPORTED|CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED/.test(message)) {
    throw new ConflictError('Урегулирование содержит неподдерживаемые финансовые операции.')
  }
  if (/GRANT_EXPIRED|GRANT_ALREADY_CONSUMED|GRANT_KEY_UNAVAILABLE|GRANT_CONSUME_DENIED|CLAIM_EXECUTION_COMMAND_CONFLICT|CLAIM_EXECUTION_STATE_INVALID|CLAIM_EXECUTION_PROJECT_INVALID|CLAIM_EXECUTION_SCOPE_INVALID/i.test(message)) {
    throw new ConflictError('Урегулирование изменилось или уже исполняется. Обновите данные.')
  }
  if (/CLAIM_EXECUTION_|CLAIM_CORRECTION_|CLAIM_SETTLEMENT_|CLAIM_EFFECT_|CLAIM_FINANCIAL_LINE_|CLAIM_LINE_|CLAIM_IMMUTABLE_STATE|CLAIM_SETTLEMENT_NOT_AVAILABLE|ORIGINAL_PARTIALLY_CORRECTED|FIN_B1_|FINANCIAL_|INVALID_GRANT/i.test(message)) {
    throw new ConflictError('Не удалось провести финансовое урегулирование: операция отклонена проверками целостности.')
  }
  if (/P2002|23505|unique constraint|duplicate key/i.test(message)) throw new ConflictError('Операция уже выполнена или дублирует финансовые данные.')
  throw error
}

/** Existing FIN-C supplier refunds are evidence; this step never creates a cash movement. */
async function assertSupplierCompensation(tx: Tx, documentId: string, projectId: string) {
  const document = await tx.financeCashDocument.findUnique({ where: { id: documentId } })
  if (!document || document.kind !== 'SUPPLIER_REFUND' || document.projectId !== projectId || !document.counterpartyId || document.amountKopecks <= 0n) {
    throw new ConflictError('Документ возмещения поставщика недоступен.')
  }
  const movement = await tx.financeCreditMovement.findUnique({ where: { cashDocumentId: documentId } })
  const transaction = await tx.transaction.findUnique({ where: { id: document.transactionId } })
  const command = await tx.financialCommand.findUnique({ where: { idempotencyKey: document.commandKey } })
  const credit = movement ? await tx.financeCredit.findUnique({ where: { id: movement.creditId } }) : null
  const source = credit ? await tx.financeCashDocument.findUnique({ where: { id: credit.sourceCashDocumentId } }) : null
  const saved = command?.resultJson as Record<string, unknown> | null
  if (!movement || movement.kind !== 'REFUND' || movement.commandKey !== document.commandKey || movement.amountKopecks !== document.amountKopecks ||
      !transaction || transaction.type !== 'income' || transaction.source !== 'supplier_refund' || transaction.status !== 'confirmed' ||
      transaction.deletedAt !== null || transaction.projectId !== projectId || transaction.counterpartyId !== document.counterpartyId ||
      transaction.externalId !== document.commandKey || BigInt(Math.round(Number(transaction.amount) * 100)) !== document.amountKopecks ||
      !credit || credit.kind !== 'SUPPLIER_ADVANCE' || credit.projectId !== projectId || credit.counterpartyId !== document.counterpartyId ||
      !source || source.kind !== 'SUPPLIER_ADVANCE' || source.projectId !== projectId || source.counterpartyId !== document.counterpartyId || source.amountKopecks !== credit.originalKopecks ||
      !command || command.commandType !== 'SUPPLIER_REFUND' || command.status !== 'POSTED' || command.projectId !== projectId ||
      command.resultKind !== 'SUPPLIER_REFUND' || command.resultId !== movement.id || !saved ||
      saved.transactionId !== transaction.id || saved.cashDocumentId !== document.id || saved.movementId !== movement.id || saved.creditId !== credit.id ||
      saved.sourceCashDocumentId !== source.id || String(saved.amountKopecks) !== document.amountKopecks.toString()) {
    throw new ConflictError('Документ возмещения поставщика не соответствует проведённому возврату.')
  }
}

async function lockCorrectionSources(tx: Tx, lines: Array<{ lineKind: string; binding: SettlementBinding }>, projectId: string) {
  const revenueIds = [...new Set(lines.filter(line => line.lineKind === 'REVENUE_CORRECTION').map(line => line.binding.originalRevenueRecognitionId))].sort()
  const costIds = [...new Set(lines.filter(line => line.lineKind === 'COST_CORRECTION').map(line => line.binding.originalCostRecognitionId))].sort()
  const documentIds = [...new Set(lines.filter(line => line.lineKind === 'COST_CORRECTION').map(line => line.binding.compensationCashDocumentId))].sort()
  for (const id of revenueIds) await tx.$queryRaw`SELECT id FROM "RevenueRecognition" WHERE id=${id} FOR UPDATE`
  const originals = await tx.costRecognition.findMany({ where: { id: { in: costIds } }, select: { costEventId: true } })
  for (const id of [...new Set(originals.map(row => row.costEventId))].sort()) await tx.$queryRaw`SELECT id FROM "CostEvent" WHERE id=${id} FOR UPDATE`
  for (const id of costIds) await tx.$queryRaw`SELECT id FROM "CostRecognition" WHERE id=${id} FOR UPDATE`
  for (const id of documentIds) {
    await tx.$queryRaw`SELECT id FROM "FinanceCashDocument" WHERE id=${id} FOR UPDATE`
    await assertSupplierCompensation(tx, id, projectId)
  }
}

export const claimSettlementExecution = {
  async execute(
    claimId: string,
    settlementId: string,
    rawKey: unknown,
    raw: unknown,
    actor: SessionUser,
    options: { sessionToken?: string; grantSource?: ClaimSettlementExecutionGrantSource } = {},
  ) {
    if (!claimsModuleEnabled()) throw new NotFoundError('Рекламация не найдена.')
    const idempotencyKey = parseFinanceIdempotencyKey(rawKey)
    const input = parseInput(raw)
    const commandKey = `${CLAIM_EXECUTION_COMMAND_PREFIX}${settlementId}:${idempotencyKey}`

    // Scope check only; all authoritative checks run again under locks in the DB RPC.
    const initial = await prisma.claimSettlement.findFirst({
      where: { id: settlementId, claimId },
      include: { Claim: { select: { id: true, projectId: true, Project: { select: {
        id: true, managerId: true, deletedAt: true,
        ProjectMember: { where: { userId: actor.id, leftAt: null }, select: { id: true } },
      } } } } },
    })
    if (!initial || !initial.Claim?.Project || initial.Claim.Project.deletedAt ||
        !canViewClaim(actor, { managerId: initial.Claim.Project.managerId }, initial.Claim.Project.ProjectMember.length > 0)) {
      throw new NotFoundError('Урегулирование не найдено.')
    }
    const projectId = initial.Claim.Project.id
    const operation: ClaimExecutionOperation = {
      endpoint: 'claim-settlement.execute',
      projectId,
      commandKey,
      details: {
        claimId,
        settlementId,
        expectedVersion: input.expectedVersion,
        businessDate: input.businessDate,
        snapshotHash: initial.requestHash,
      },
    }
    const canonical = canonicalClaimExecutionOperation(operation)
    let grant: ClaimExecutionGrant
    if (options.grantSource) {
      grant = await options.grantSource(operation)
    } else {
      if (!options.sessionToken) throw new PostingForbidden('Для проведения операции необходима действующая сессия.')
      const obtained = await trustedBrokerClaimExecutionGrant(options.sessionToken, operation)
      if (!obtained) throw new PostingForbidden('Недостаточно полномочий для проведения финансовой операции.')
      if (typeof obtained.payload !== 'string' || typeof obtained.mac !== 'string') throw new TrustedBrokerUnavailable()
      grant = obtained
    }
    if (typeof grant.payload !== 'string' || typeof grant.mac !== 'string') throw new TrustedBrokerUnavailable()

    try {
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Tx
        const rows = await tx.$queryRaw<Array<{ result: unknown }>>`
          SELECT crm_finance_guard.authorize_claim_settlement_execution(${grant.payload}, ${grant.mac}, ${canonical}) AS result
        `
        const rpc = rows[0]?.result as ExecuteResult | undefined
        if (!rpc || (rpc.status !== 'EXECUTE' && rpc.status !== 'REPLAY') || rpc.commandKey !== commandKey) {
          throw new ConflictError('Не удалось подтвердить полномочия на проведение урегулирования.')
        }
        if (rpc.status === 'REPLAY') {
          const stored = await tx.claimSettlement.findUniqueOrThrow({ where: { id: settlementId }, include: settlementInclude })
          if (stored.status !== 'EXECUTED') throw new ConflictError('Ранее выполненная команда не соответствует состоянию урегулирования.')
          const command = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey }, select: { status: true } })
          if (!command || command.status !== 'POSTED') throw new ConflictError('Ранее выполненная команда не найдена.')
          const effects = await tx.claimFinancialEffect.findMany({ where: { settlementId, commandKey }, orderBy: { id: 'asc' } })
          return { data: { settlement: settlementDto(stored), effects: effects.map(effectDto), commandKey }, replayed: true }
        }

        const requestHash = claimExecutionRequestHash({
          claimId, settlementId, expectedVersion: input.expectedVersion,
          businessDate: input.businessDate, snapshotHash: initial.requestHash,
        })
        if (rpc.requestHash !== requestHash || rpc.claimId !== claimId || rpc.settlementId !== settlementId ||
            rpc.expectedVersion !== input.expectedVersion || rpc.businessDate !== input.businessDate ||
            typeof rpc.actorId !== 'string' || !rpc.actorId) {
          throw new ConflictError('Полномочия не соответствуют утверждённому снимку урегулирования.')
        }
        const actorId = rpc.actorId
        const claim = await tx.claimCase.findUniqueOrThrow({
          where: { id: claimId },
          select: { id: true, projectId: true, acceptanceActId: true, contactId: true, version: true, operationStatus: true, settlementStatus: true },
        })
        const settlement = await tx.claimSettlement.findUniqueOrThrow({ where: { id: settlementId }, include: settlementInclude })
        if (settlement.status !== 'APPROVED' || settlement.version !== input.expectedVersion || settlement.requestHash !== initial.requestHash) {
          throw new ConflictError('Урегулирование изменилось. Обновите данные.')
        }
        if (claim.operationStatus === 'CLOSED' || claim.operationStatus === 'CANCELLED' || claim.operationStatus === 'REJECTED') {
          throw new ConflictError('Рекламация недоступна для финансового исполнения.')
        }
        const lines = settlement.Lines.map(line => ({
          id: line.claimLineId, lineKind: line.lineKind, amountKopecks: line.amountKopecks,
          binding: normalizeSettlementBinding(line.binding) as SettlementBinding,
        }))
        const claimLines = await tx.claimLine.findMany({
          where: { claimId, status: { not: 'CANCELLED' } },
          select: { id: true, lineKind: true, amountKopecks: true },
        })
        const snapshotByLine = new Map(settlement.Lines.map(line => [line.claimLineId, line]))
        if (claimLines.length !== settlement.Lines.length ||
            claimLines.some(line => {
              const snapshot = snapshotByLine.get(line.id)
              return !snapshot || snapshot.lineKind !== line.lineKind || snapshot.amountKopecks !== line.amountKopecks
            })) {
          throw new ConflictError('Утверждённый снимок урегулирования не соответствует текущим строкам рекламации.')
        }
        if (lines.some(line => line.lineKind !== 'REVENUE_CORRECTION' &&
            (line.lineKind !== 'COST_CORRECTION' || !line.binding.compensationCashDocumentId || line.binding.compensationClaimLineId))) {
          throw new ConflictError('Урегулирование содержит неподдерживаемые финансовые операции.')
        }
        await lockCorrectionSources(tx, lines, claim.projectId)
        try {
          await assertSettlementBindings(tx, claim, lines)
        } catch (error) {
          if (error instanceof ValidationError) throw new ConflictError('Источники финансового урегулирования недоступны или лимит превышен.')
          throw error
        }

        const now = new Date()
        const businessDate = new Date(`${input.businessDate}T00:00:00.000Z`)
        const periodKey = input.businessDate.slice(0, 7)
        const effectIds: string[] = []
        const revenueCorrectionIds: string[] = []
        const costCorrectionIds: string[] = []
        for (const line of settlement.Lines) {
          const binding = normalizeSettlementBinding(line.binding)
          if (line.lineKind === 'COST_CORRECTION') {
            const original = await tx.costRecognition.findUnique({ where: { id: binding.originalCostRecognitionId } })
            if (!original || original.entryType !== 'ORIGINAL' || original.projectId !== claim.projectId || original.amountKopecks < line.amountKopecks) {
              throw new ConflictError('Исходное признание себестоимости недоступно для корректировки.')
            }
            const correctionId = randomUUID()
            await tx.costRecognition.create({ data: {
              id: correctionId, costEventId: original.costEventId, projectId: original.projectId, allocationId: original.allocationId,
              costClass: original.costClass, location: original.location, revenueRecognitionId: original.revenueRecognitionId,
              amountKopecks: -line.amountKopecks, entryType: 'CORRECTION', correctionOfId: original.id,
              claimSettlementLineId: line.id, compensationCashDocumentId: binding.compensationCashDocumentId,
              businessDate, periodKey, commandKey, entryKey: `${commandKey}:cost:${line.id}`,
            } })
            const effectId = randomUUID()
            await tx.claimFinancialEffect.create({ data: {
              id: effectId, claimId, claimLineId: line.claimLineId, settlementId, settlementLineId: line.id,
              kind: 'COST_CORRECTION', amountKopecks: line.amountKopecks, commandKey,
              businessDate, periodKey, costRecognitionId: correctionId,
            } })
            effectIds.push(effectId)
            costCorrectionIds.push(correctionId)
            continue
          }
          const originalId = binding.originalRevenueRecognitionId
          const original = await tx.revenueRecognition.findUnique({ where: { id: originalId } })
          if (!original || original.entryType !== 'ORIGINAL' || original.projectId !== claim.projectId ||
              original.amountKopecks < line.amountKopecks) {
            throw new ConflictError('Исходное признание выручки недоступно для корректировки.')
          }
          const alreadyReversed = await tx.revenueRecognition.findFirst({ where: { reversalOfId: original.id }, select: { id: true } })
          if (alreadyReversed) throw new ConflictError('Исходное признание выручки уже сторнировано.')
          const correctionId = randomUUID()
          await tx.revenueRecognition.create({ data: {
            id: correctionId, projectId: original.projectId, acceptanceActId: original.acceptanceActId,
            allocationId: original.allocationId, recognitionGeneration: original.recognitionGeneration,
            amountKopecks: -line.amountKopecks, entryType: 'CORRECTION', correctionOfId: original.id,
            claimSettlementLineId: line.id, businessDate, periodKey, occurredAt: now,
            commandKey, entryKey: `${commandKey}:revenue:${line.id}`,
          } })
          const effectId = randomUUID()
          await tx.claimFinancialEffect.create({ data: {
            id: effectId, claimId, claimLineId: line.claimLineId, settlementId, settlementLineId: line.id,
            kind: 'REVENUE_CORRECTION', amountKopecks: line.amountKopecks, commandKey,
            businessDate, periodKey, revenueRecognitionId: correctionId,
          } })
          effectIds.push(effectId)
          revenueCorrectionIds.push(correctionId)
        }

        const executedAt = now
        await tx.claimSettlement.update({ where: { id: settlementId }, data: {
          status: 'EXECUTED', version: 3, executedBy: actorId, executedAt,
          executionCommandKey: commandKey, updatedAt: executedAt,
        } })
        const updatedClaim = await tx.claimCase.update({ where: { id: claimId }, data: {
          settlementStatus: 'SETTLED', version: { increment: 1 }, updatedAt: executedAt,
        }, select: { id: true, version: true, operationStatus: true, settlementStatus: true } })
        await tx.claimLine.updateMany({ where: { claimId, status: { notIn: ['CANCELLED', 'EXECUTED'] } }, data: {
          status: 'EXECUTED', updatedAt: executedAt,
        } })
        const unfinished = await tx.claimLine.count({ where: { claimId, status: { notIn: ['CANCELLED', 'EXECUTED'] } } })
        if (unfinished > 0) throw new ConflictError('Не все строки рекламации получили состояние исполнения.')
        await tx.claimEvent.create({ data: {
          id: randomUUID(), claimId, claimVersion: updatedClaim.version, eventType: 'SETTLEMENT_EXECUTED',
          fromStatus: claim.operationStatus, toStatus: updatedClaim.operationStatus, actorId,
          reason: 'Финансовое урегулирование исполнено',
          payload: { settlementId, commandKey, settlementStatus: 'SETTLED', effectIds, revenueCorrectionIds, costCorrectionIds },
        } })
        await tx.auditLog.create({ data: {
          id: randomUUID(), userId: actorId, entityType: 'claim_settlement', entityId: settlementId,
          action: 'claim_settlement_executed',
          changes: {
            before: { status: 'APPROVED', version: 2 },
            after: { status: 'EXECUTED', version: 3, claimSettlementStatus: 'SETTLED', effectIds },
          },
          metadata: { claimId, projectId, commandKey, requestHash, businessDate: input.businessDate, expectedVersion: input.expectedVersion },
        } })
        await tx.financeOutbox.create({ data: {
          id: randomUUID(), topic: 'CLAIM_SETTLEMENT_EXECUTED',
          dedupeKey: `claim-settlement-executed:${settlementId}`,
          payload: { settlementId, claimId, projectId, commandKey, requestHash, effectIds, revenueCorrectionIds, costCorrectionIds,
            businessDate: input.businessDate, executedAt: executedAt.toISOString(), executedBy: actorId },
          availableAt: executedAt,
        } })
        const resultJson = {
          settlementId, claimId, commandKey, effectIds, revenueCorrectionIds, costCorrectionIds,
          executedBy: actorId, executedAt: executedAt.toISOString(), requestHash, businessDate: input.businessDate,
        }
        await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: {
          status: 'POSTED', completedAt: executedAt, resultKind: 'CLAIM_SETTLEMENT_EXECUTION',
          resultId: settlementId, resultJson,
        } })
        const stored = await tx.claimSettlement.findUniqueOrThrow({ where: { id: settlementId }, include: settlementInclude })
        const effects = await tx.claimFinancialEffect.findMany({ where: { settlementId, commandKey }, orderBy: { id: 'asc' } })
        return { data: { settlement: settlementDto(stored), effects: effects.map(effectDto), commandKey }, replayed: false }
      }, { timeout: 20000, maxWait: 10000, isolationLevel: 'ReadCommitted' })
    } catch (error) {
      mapExecutionError(error)
    }
  },
}
