import type { ClaimLineKind, Prisma } from '@prisma/client'
import { ValidationError } from '@/lib/db/errors'
import { calculateWorkshopWipOutflowValue } from '@/lib/finance/workshop-wip-cost'
import { assertClientRefundApprovalStillValid, normalizeClientRefundAllocations } from '@/lib/db/finance-approvals'

type Tx = Prisma.TransactionClient
type ClaimScope = { projectId: string; acceptanceActId: string | null; contactId: string | null }
type SettlementLine = { id: string; lineKind: ClaimLineKind; amountKopecks: bigint }
export type SettlementBinding = Record<string, string>

function invalid(): never {
  throw new ValidationError('Некорректное основание финансового урегулирования.')
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as Record<string, unknown>
}

/** Fixed key ordering makes the signed proposal and its idempotency hash deterministic. */
export function normalizeSettlementBinding(value: unknown): SettlementBinding {
  const input = record(value)
  const allowed = new Set(['allocationId', 'sourceMode', 'sourceIssueMovementId', 'quantityMicros', 'originalRevenueRecognitionId',
    'originalCostRecognitionId', 'compensationCashDocumentId', 'compensationClaimLineId', 'approvalRequestId', 'creditId'])
  const result: SettlementBinding = {}
  for (const key of Object.keys(input).sort()) {
    const field = input[key]
    if (!allowed.has(key) || typeof field !== 'string' || !field.trim() || field.length > 128) invalid()
    result[key] = field.trim()
  }
  return result
}

function requireKeys(binding: SettlementBinding, required: string[], optional: string[] = []) {
  if (required.some(key => !binding[key]) || Object.keys(binding).some(key => !required.includes(key) && !optional.includes(key))) invalid()
}

async function assertAllocation(tx: Tx, allocationId: string | undefined, claim: ClaimScope) {
  if (!allocationId) return
  const allocation = await tx.acceptanceAllocation.findUnique({ where: { id: allocationId }, select: { acceptanceActId: true, acceptanceAct: { select: { projectId: true } } } })
  if (!allocation || allocation.acceptanceAct.projectId !== claim.projectId ||
    (claim.acceptanceActId && allocation.acceptanceActId !== claim.acceptanceActId)) invalid()
}

async function assertWipSource(tx: Tx, claim: ClaimScope, line: SettlementLine, binding: SettlementBinding) {
  if (!/^[1-9]\d{0,17}$/.test(binding.quantityMicros)) invalid()
  const lot = await tx.workshopWipLot.findUnique({ where: { sourceIssueMovementId: binding.sourceIssueMovementId }, include: { sourceIssueMovement: true } })
  if (!lot || lot.sourceIssueMovement.projectId !== claim.projectId || lot.sourceIssueMovement.kind !== 'ISSUE_TO_WORKSHOP' ||
    BigInt(binding.quantityMicros) > lot.remainingQuantityMicros ||
    line.amountKopecks !== calculateWorkshopWipOutflowValue(lot.remainingQuantityMicros, lot.remainingValueKopecks, BigInt(binding.quantityMicros))) invalid()
}

/** Approval links concrete, same-project sources. Execution must revalidate their live balances. */
export async function assertSettlementBinding(tx: Tx, claim: ClaimScope, line: SettlementLine,
  binding: SettlementBinding, allLines: Map<string, SettlementLine>) {
  switch (line.lineKind) {
    case 'ADDITIONAL_MATERIAL': {
      if (binding.sourceMode === 'WIP_CONSUMPTION') {
        requireKeys(binding, ['sourceMode', 'sourceIssueMovementId', 'quantityMicros'], ['allocationId'])
        await assertWipSource(tx, claim, line, binding)
      } else {
        requireKeys(binding, ['sourceMode'], ['allocationId'])
        if (binding.sourceMode !== 'CLAIM_COST') invalid()
      }
      await assertAllocation(tx, binding.allocationId, claim)
      return
    }
    case 'ADDITIONAL_PRODUCTION':
    case 'ADDITIONAL_DELIVERY':
    case 'ADDITIONAL_INSTALLATION':
      requireKeys(binding, [], ['allocationId'])
      await assertAllocation(tx, binding.allocationId, claim)
      return
    case 'REVENUE_CORRECTION': {
      requireKeys(binding, ['originalRevenueRecognitionId'])
      const original = await tx.revenueRecognition.findUnique({ where: { id: binding.originalRevenueRecognitionId }, include: { reversal: { select: { id: true } } } })
      if (!original || original.entryType !== 'ORIGINAL' || original.projectId !== claim.projectId || original.reversal ||
        line.amountKopecks > original.amountKopecks || (claim.acceptanceActId && original.acceptanceActId !== claim.acceptanceActId)) invalid()
      return
    }
    case 'COST_CORRECTION': {
      requireKeys(binding, ['originalCostRecognitionId'], ['compensationCashDocumentId', 'compensationClaimLineId'])
      if (Boolean(binding.compensationCashDocumentId) === Boolean(binding.compensationClaimLineId)) invalid()
      const original = await tx.costRecognition.findUnique({ where: { id: binding.originalCostRecognitionId }, include: { reversal: { select: { id: true } } } })
      if (!original || original.entryType !== 'ORIGINAL' || original.projectId !== claim.projectId || original.reversal || line.amountKopecks > original.amountKopecks) invalid()
      await assertAllocation(tx, original.allocationId ?? undefined, claim)
      if (binding.compensationCashDocumentId) {
        const compensation = await tx.financeCashDocument.findUnique({ where: { id: binding.compensationCashDocumentId } })
        if (!compensation || compensation.kind !== 'SUPPLIER_REFUND' || compensation.projectId !== claim.projectId || line.amountKopecks > compensation.amountKopecks) invalid()
      } else {
        const compensation = allLines.get(binding.compensationClaimLineId)
        if (!compensation || compensation.lineKind !== 'SUPPLIER_RECOVERY' || line.amountKopecks > compensation.amountKopecks) invalid()
      }
      return
    }
    case 'CLIENT_COMPENSATION': {
      requireKeys(binding, ['approvalRequestId'])
      const approval = await tx.approvalRequest.findUnique({ where: { id: binding.approvalRequestId } })
      if (!approval || approval.type !== 'client_refund' || approval.projectId !== claim.projectId || approval.status !== 'approved' || approval.consumedAt ||
        approval.entityId !== claim.projectId || approval.counterpartyId !== null || !approval.decidedBy || approval.decidedBy === approval.requestedBy ||
        approval.amount == null || BigInt(Math.round(Number(approval.amount) * 100)) !== line.amountKopecks) invalid()
      const approvedBinding = record(approval.binding)
      const recipient = record(approvedBinding.recipient)
      if (approvedBinding.kind !== 'client_refund' || approvedBinding.projectId !== claim.projectId ||
        approvedBinding.amountKopecks !== Number(line.amountKopecks) || !claim.contactId || recipient.contactId !== claim.contactId) invalid()
      const decider = await tx.user.findFirst({ where: { id: approval.decidedBy, isActive: true, deletedAt: null, UserRole: { some: { Role: { code: 'director' } } } }, select: { id: true } })
      if (!decider) invalid()
      await assertClientRefundApprovalStillValid(tx, approval)
      return approvedBinding
    }
    case 'SUPPLIER_RECOVERY': {
      requireKeys(binding, ['creditId'])
      const credit = await tx.financeCredit.findUnique({ where: { id: binding.creditId } })
      if (!credit || credit.kind !== 'SUPPLIER_ADVANCE' || credit.projectId !== claim.projectId || credit.status !== 'OPEN' || line.amountKopecks > credit.remainingKopecks) invalid()
      return
    }
    case 'STOCK_RETURN':
      requireKeys(binding, ['sourceIssueMovementId', 'quantityMicros'])
      await assertWipSource(tx, claim, line, binding)
      return
  }
}

/** Proposals cannot promise the same cash, original amount, or WIP cost twice. */
export async function assertSettlementBindings(tx: Tx, claim: ClaimScope,
  lines: Array<SettlementLine & { binding: SettlementBinding }>) {
  const allLines = new Map(lines.map(line => [line.id, line]))
  const totals = new Map<string, { field: string; id: string; amount: bigint }>()
  const approvals = new Set<string>()
  const lots = new Set<string>()
  const refundStages = new Map<string, bigint>()
  const refundCredits = new Map<string, { amount: bigint; count: number; hasRelease: boolean }>()
  const costLocationTotals = new Map<string, { costEventId: string; location: 'WIP' | 'COGS'; amount: bigint }>()
  const limitedFields = ['originalRevenueRecognitionId', 'originalCostRecognitionId', 'compensationCashDocumentId', 'compensationClaimLineId', 'creditId']
  for (const line of lines) {
    const refund = await assertSettlementBinding(tx, claim, line, line.binding, allLines)
    if (refund) {
      const version2 = refund.version === 2
      const directRefunds = version2 ? normalizeClientRefundAllocations(refund.directRefunds, 'directRefunds') : []
      const releases = version2 ? normalizeClientRefundAllocations(refund.releases, 'releases') : []
      for (const row of directRefunds) refundStages.set(row.stageId, (refundStages.get(row.stageId) ?? 0n) + BigInt(row.amountKopecks))
      if (typeof refund.creditId === 'string') {
        const amount = BigInt(Number(version2 ? refund.creditRefundKopecks : refund.amountKopecks))
        const previous = refundCredits.get(refund.creditId)
        refundCredits.set(refund.creditId, { amount: (previous?.amount ?? 0n) + amount, count: (previous?.count ?? 0) + 1,
          hasRelease: Boolean(previous?.hasRelease || releases.length) })
      }
    }
    for (const field of limitedFields) {
      const id = line.binding[field]
      if (!id) continue
      const key = `${field}:${id}`
      const total = totals.get(key)
      totals.set(key, { field, id, amount: (total?.amount ?? 0n) + line.amountKopecks })
    }
    const approvalId = line.binding.approvalRequestId
    if (approvalId) {
      if (approvals.has(approvalId)) invalid()
      approvals.add(approvalId)
    }
    const lotId = line.binding.sourceIssueMovementId
    if (lotId) {
      if (lots.has(lotId)) invalid()
      lots.add(lotId)
    }
  }
  for (const { field, id, amount } of totals.values()) {
    let limit: bigint | undefined
    switch (field) {
      case 'originalRevenueRecognitionId': {
        const original = await tx.revenueRecognition.findUnique({ where: { id } })
        const prior = await tx.revenueRecognition.aggregate({ where: { correctionOfId: id }, _sum: { amountKopecks: true } })
        if (original) limit = original.amountKopecks + (prior._sum.amountKopecks ?? 0n)
        break
      }
      case 'originalCostRecognitionId': {
        const original = await tx.costRecognition.findUnique({ where: { id } })
        const prior = await tx.costRecognition.aggregate({ where: { correctionOfId: id }, _sum: { amountKopecks: true } })
        if (original) {
          limit = original.amountKopecks + (prior._sum.amountKopecks ?? 0n)
          const key = `${original.costEventId}:${original.location}`
          const total = costLocationTotals.get(key)
          costLocationTotals.set(key, { costEventId: original.costEventId, location: original.location, amount: (total?.amount ?? 0n) + amount })
        }
        break
      }
      case 'compensationCashDocumentId': {
        const document = await tx.financeCashDocument.findUnique({ where: { id } })
        const prior = await tx.costRecognition.aggregate({ where: { compensationCashDocumentId: id }, _sum: { amountKopecks: true } })
        if (document) limit = document.amountKopecks + (prior._sum.amountKopecks ?? 0n)
        break
      }
      case 'compensationClaimLineId': limit = allLines.get(id)?.amountKopecks; break
      case 'creditId': limit = (await tx.financeCredit.findUnique({ where: { id } }))?.remainingKopecks; break
    }
    if (limit === undefined || amount > limit) invalid()
  }
  for (const { costEventId, location, amount } of costLocationTotals.values()) {
    const net = await tx.costRecognition.aggregate({ where: { costEventId, location }, _sum: { amountKopecks: true } })
    if (amount > (net._sum.amountKopecks ?? 0n)) invalid()
  }
  for (const [id, amount] of refundStages) {
    const stage = await tx.projectPayment.findUnique({ where: { id }, select: { receivedAmount: true } })
    if (!stage || amount > BigInt(Math.round(Number(stage.receivedAmount) * 100))) invalid()
  }
  for (const [id, total] of refundCredits) {
    if (total.count < 2) continue
    // Two separately approved release plans are bound to the same starting
    // credit balance. Combine releases into one FIN-C approval before posting.
    const credit = await tx.financeCredit.findUnique({ where: { id }, select: { remainingKopecks: true } })
    if (!credit || total.hasRelease || total.amount > credit.remainingKopecks) invalid()
  }
}
