/** FIN-D.2B financial proposal repository verification on an isolated PostgreSQL database. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { SessionUser } from '@/lib/auth/session'
import { claims } from '@/lib/db/claims'
import { claimSettlements } from '@/lib/db/claim-settlements'
import { disconnectPrisma } from '@/lib/db/prisma'
import { postAcceptanceActRevenue } from '@/lib/db/finance-recognition'
import { projects } from '@/lib/db/projects'
import { projectPayments } from '@/lib/db/project-payments'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname))
const db = new PrismaClient({ datasourceUrl: database.toString() })
const now = new Date()
const code = (status: number) => (error: unknown) => (error as { statusCode?: number }).statusCode === status

async function actor(name: string, roleCode: SessionUser['roleCodes'][number]): Promise<SessionUser> {
  const role = await db.role.upsert({ where: { code: roleCode }, update: {}, create: { id: randomUUID(), code: roleCode, name: roleCode, updatedAt: now } })
  const user = await db.user.create({ data: { id: randomUUID(), email: `${name}@invalid`, name, passwordHash: 'no-login', updatedAt: now } })
  await db.userRole.create({ data: { userId: user.id, roleId: role.id } })
  return { id: user.id, email: user.email, name, roleCodes: [roleCode], isActive: true }
}

async function main() {
  const manager = await actor('d2b-manager', 'manager_designer'), outsider = await actor('d2b-other', 'manager_designer')
  const director = await actor('d2b-director', 'director'), director2 = await actor('d2b-director2', 'director')
  const accountant = await actor('d2b-accountant', 'accountant'), admin = await actor('d2b-admin', 'admin')
  const project = await db.project.create({ data: { id: randomUUID(), externalNumber: 'D2B-SERVICE', name: 'Claims authorization', managerId: manager.id, updatedAt: now } })
  const financialCounts = async () => ({ commands: await db.financialCommand.count(), cost: await db.costEvent.count(), revenue: await db.revenueRecognition.count(), cash: await db.financeCashDocument.count(), stock: await db.inventoryValuationLedger.count() })
  const originalCounts = await financialCounts()

  async function approvedClaim(lines: Array<{ lineKind: string; amountKopecks: string; description: string }>) {
    const claim = await claims.create(manager, { projectId: project.id, caseType: 'NON_WARRANTY', reasonCode: 'DEFECT', description: 'Claim proposal', discoveredAt: now.toISOString().slice(0, 10), lines })
    await claims.act(claim.id, 'submit', manager, { expectedVersion: 1 })
    return claims.act(claim.id, 'approve', director, { expectedVersion: 2 })
  }
  const claim = await approvedClaim([{ lineKind: 'ADDITIONAL_MATERIAL', amountKopecks: '15000', description: 'Материалы' }, { lineKind: 'ADDITIONAL_PRODUCTION', amountKopecks: '7000', description: 'Работы' }])
  const input = { expectedClaimVersion: claim.version, lines: claim.lines.map(line => ({ claimLineId: line.id, binding: line.lineKind === 'ADDITIONAL_MATERIAL' ? { sourceMode: 'CLAIM_COST' } : {} })) }
  const key = 'd2b-proposal-key-0001'
  await assert.rejects(claimSettlements.submit(claim.id, key, input, outsider), code(404))
  await assert.rejects(claimSettlements.submit(claim.id, key, { ...input, expectedClaimVersion: 2 }, manager), code(409))
  await assert.rejects(claimSettlements.submit(claim.id, key, { ...input, lines: input.lines.slice(0, 1) }, manager), code(400))
  const submitted = await claimSettlements.submit(claim.id, key, input, director)
  assert.equal(submitted.replayed, false)
  assert.equal(submitted.data.status, 'SUBMITTED')
  assert.equal(submitted.data.lines.length, 2)
  await assert.rejects(claims.act(claim.id, 'cancel', manager, { expectedVersion: claim.version, reason: 'Отмена' }), code(409))
  await assert.rejects(projects.softDelete(project.id), code(409))
  const replay = await claimSettlements.submit(claim.id, key, { ...input, lines: [...input.lines].reverse() }, director)
  assert.equal(replay.replayed, true)
  assert.equal(replay.data.id, submitted.data.id)
  await assert.rejects(claimSettlements.submit(claim.id, key, input, manager), code(409))
  await assert.rejects(claimSettlements.submit(claim.id, 'd2b-proposal-key-0002', input, manager), code(409))
  await assert.rejects(claimSettlements.review(claim.id, submitted.data.id, 'approve', { expectedVersion: 1 }, director), code(403))
  await assert.rejects(claimSettlements.review(claim.id, submitted.data.id, 'approve', { expectedVersion: 1 }, admin), code(403))
  await assert.rejects(claimSettlements.review(claim.id, submitted.data.id, 'approve', { expectedVersion: 1 }, accountant), code(403))
  const rejected = await claimSettlements.review(claim.id, submitted.data.id, 'reject', { expectedVersion: 1, reason: 'Требуется уточнение' }, director2)
  assert.equal(rejected.status, 'REJECTED')
  const reopened = await claimSettlements.submit(claim.id, 'd2b-proposal-key-0003', input, accountant)
  assert.equal(reopened.data.status, 'SUBMITTED')
  const results = await Promise.allSettled([
    claimSettlements.review(claim.id, reopened.data.id, 'approve', { expectedVersion: 1 }, director),
    claimSettlements.review(claim.id, reopened.data.id, 'approve', { expectedVersion: 1 }, director2),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const failed = results.find(result => result.status === 'rejected') as PromiseRejectedResult
  assert(code(409)(failed.reason))
  await assert.rejects(claims.act(claim.id, 'cancel', manager, { expectedVersion: claim.version, reason: 'Отмена' }), code(409))
  const original = await db.claimCase.findUniqueOrThrow({ where: { id: claim.id }, include: { Lines: true } })
  assert.equal(original.version, 3); assert.equal(original.settlementStatus, 'PENDING'); assert.equal(original.operationStatus, 'APPROVED')
  assert(original.Lines.every(line => line.status === 'APPROVED'))
  const proposals = await claimSettlements.list(claim.id, accountant)
  assert.equal(proposals.length, 2)
  assert(proposals.some(proposal => proposal.status === 'APPROVED' && proposal.approvedBy !== proposal.createdBy))
  await assert.rejects(claimSettlements.list(claim.id, outsider), code(404))
  const active = proposals.find(proposal => proposal.status === 'APPROVED')!
  await assert.rejects(claimSettlements.review(claim.id, active.id, 'void', { expectedVersion: 2, reason: 'Изменилось основание' }, accountant), code(403))
  const voided = await claimSettlements.review(claim.id, active.id, 'void', { expectedVersion: 2, reason: 'Изменилось основание' }, director2)
  assert.equal(voided.status, 'VOIDED'); assert.equal(voided.version, 3); assert.equal(voided.approvedBy, active.approvedBy)
  assert.equal(voided.voidedBy, director2.id); assert.equal(voided.voidReason, 'Изменилось основание')
  assert.deepEqual(voided.lines, active.lines)
  const replacement = await claimSettlements.submit(claim.id, 'd2b-proposal-key-0005', input, manager)
  assert.equal(replacement.data.status, 'SUBMITTED')
  await claimSettlements.review(claim.id, replacement.data.id, 'reject', { expectedVersion: 1, reason: 'Отказ' }, director)
  assert.equal((await claims.act(claim.id, 'cancel', manager, { expectedVersion: claim.version, reason: 'Отмена' })).operationStatus, 'CANCELLED')

  const refundClaim = await approvedClaim([{ lineKind: 'CLIENT_COMPENSATION', amountKopecks: '5000', description: 'Возврат' }])
  assert.equal(refundClaim.lines[0].status, 'DRAFT')
  await assert.rejects(claimSettlements.submit(refundClaim.id, 'd2b-proposal-key-0004', { expectedClaimVersion: refundClaim.version, lines: [{ claimLineId: refundClaim.lines[0].id, binding: { approvalRequestId: 'missing' } }] }, manager), code(400))
  assert.equal(await db.claimSettlement.count({ where: { claimId: refundClaim.id } }), 0)
  assert.deepEqual(await financialCounts(), originalCounts)
  const contact = await db.contact.create({ data: { id: randomUUID(), type: 'company', companyName: 'Клиент договора', bankName: 'Fixture Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  const contract = await db.contract.create({ data: { id: randomUUID(), contactId: contact.id, number: 'D2B-REVENUE', title: 'Договор', status: 'signed', amount: 1000, signedAt: now, updatedAt: now } })
  await db.project.update({ where: { id: project.id }, data: { contractId: contract.id, contactId: contact.id } })
  const act = await db.acceptanceAct.create({ data: { id: randomUUID(), projectId: project.id, number: 1, status: 'signed', signedAt: now, updatedAt: now } })
  const obligation = await db.contractObligation.create({ data: { id: randomUUID(), contractId: contract.id, projectId: project.id, code: 'D2B', amountKopecks: 100000n } })
  await db.acceptanceAllocation.create({ data: { id: randomUUID(), acceptanceActId: act.id, obligationId: obligation.id, amountKopecks: 100000n } })
  const { revenueIds: [originalRevenueRecognitionId] } = await db.$transaction(tx => postAcceptanceActRevenue(tx, { actId: act.id, projectId: project.id, actorId: director.id, now }))
  const baselineAfterRevenue = await financialCounts()
  const overLimit = await approvedClaim([{ lineKind: 'REVENUE_CORRECTION', amountKopecks: '60000', description: 'Корректировка 1' }, { lineKind: 'REVENUE_CORRECTION', amountKopecks: '50000', description: 'Корректировка 2' }])
  await assert.rejects(claimSettlements.submit(overLimit.id, 'd2b-proposal-key-0006', { expectedClaimVersion: overLimit.version,
    lines: overLimit.lines.map(line => ({ claimLineId: line.id, binding: { originalRevenueRecognitionId } })) }, manager), code(400))
  const correction = await approvedClaim([{ lineKind: 'REVENUE_CORRECTION', amountKopecks: '30000', description: 'Корректировка 1' }, { lineKind: 'REVENUE_CORRECTION', amountKopecks: '20000', description: 'Корректировка 2' }])
  const correctionProposal = await claimSettlements.submit(correction.id, 'd2b-proposal-key-0007', { expectedClaimVersion: correction.version,
    lines: correction.lines.map(line => ({ claimLineId: line.id, binding: { originalRevenueRecognitionId } })) }, accountant)
  const correctionApproval = await claimSettlements.review(correction.id, correctionProposal.data.id, 'approve', { expectedVersion: 1 }, director)
  assert.equal(correctionApproval.status, 'APPROVED')
  assert.equal((await db.revenueRecognition.findUniqueOrThrow({ where: { id: originalRevenueRecognitionId } })).amountKopecks, 100000n)
  assert.deepEqual(await financialCounts(), baselineAfterRevenue)
  await db.category.create({ data: { id: randomUUID(), name: 'D2B income', type: 'income', updatedAt: now } })
  const stage = await db.projectPayment.create({ data: { id: randomUUID(), projectId: project.id, paymentType: 'other', plannedPercent: 0, plannedAmount: 1000, receivedAmount: 0, status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stage.id, { amount: 300, paymentMethod: 'bank', idempotencyKey: 'd2b-fixture-receipt-001', description: 'Поступление' }, admin.id)
  const refundApproval = await requestClientRefundApproval({ projectId: project.id, amount: 50, creditRefund: 0, directRefunds: [{ stageId: stage.id, amountKopecks: 5000 }], description: 'Возврат по рекламации' }, admin.id)
  await decideFinancialApproval(refundApproval.id, 'approved', director.id)
  const cashBaseline = await financialCounts()
  const compensation = await approvedClaim([{ lineKind: 'CLIENT_COMPENSATION', amountKopecks: '5000', description: 'Возврат' }])
  const compensationProposal = await claimSettlements.submit(compensation.id, 'd2b-proposal-key-0008', { expectedClaimVersion: compensation.version,
    lines: [{ claimLineId: compensation.lines[0].id, binding: { approvalRequestId: refundApproval.id } }] }, accountant)
  await db.contact.update({ where: { id: contact.id }, data: { bankAccount: '40702810000000000002' } })
  await assert.rejects(claimSettlements.review(compensation.id, compensationProposal.data.id, 'approve', { expectedVersion: 1 }, director2), code(409))
  assert.equal((await db.claimSettlement.findUniqueOrThrow({ where: { id: compensationProposal.data.id } })).status, 'SUBMITTED')
  await db.contact.update({ where: { id: contact.id }, data: { bankAccount: contact.bankAccount } })
  assert.equal((await claimSettlements.review(compensation.id, compensationProposal.data.id, 'approve', { expectedVersion: 1 }, director2)).status, 'APPROVED')
  assert.equal((await db.approvalRequest.findUniqueOrThrow({ where: { id: refundApproval.id } })).consumedAt, null)
  assert.deepEqual(await financialCounts(), cashBaseline)
  async function refundProposal(amount: number, tag: string, creditId?: string) {
    const request = await requestClientRefundApproval({ projectId: project.id, amount, creditRefund: creditId ? amount : 0,
      ...(creditId ? { creditId } : { directRefunds: [{ stageId: stage.id, amountKopecks: amount * 100 }] }), description: `Возврат ${tag}` }, admin.id)
    await decideFinancialApproval(request.id, 'approved', director.id)
    return request.id
  }
  async function multiRefund(amount: number, tag: string, creditId?: string) {
    const first = await refundProposal(amount, `${tag}-1`, creditId), second = await refundProposal(amount, `${tag}-2`, creditId)
    const current = await approvedClaim([{ lineKind: 'CLIENT_COMPENSATION', amountKopecks: String(amount * 100), description: 'Возврат 1' },
      { lineKind: 'CLIENT_COMPENSATION', amountKopecks: String(amount * 100), description: 'Возврат 2' }])
    return { current, input: { expectedClaimVersion: current.version, lines: current.lines.map((line, index) => ({ claimLineId: line.id, binding: { approvalRequestId: index ? second : first } })) } }
  }
  const excessiveRefund = await multiRefund(200, 'excess')
  await assert.rejects(claimSettlements.submit(excessiveRefund.current.id, 'd2b-proposal-key-0009', excessiveRefund.input, accountant), code(400))
  async function rawProposal(fixture: Awaited<ReturnType<typeof multiRefund>>) {
    const { current, input } = fixture
    return db.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{ hash: string }[]>`SELECT public.crm_claim_settlement_request_hash(${current.id},${current.version}::integer,${JSON.stringify(input.lines)}::jsonb) AS hash`
      return tx.claimSettlement.create({ data: {
        id: randomUUID(), claimId: current.id, claimVersion: current.version, createdBy: accountant.id,
        idempotencyKey: randomUUID(), requestHash: row.hash,
        Lines: { create: current.lines.map(line => ({ id: randomUUID(), claimLineId: line.id, lineKind: line.lineKind,
          amountKopecks: BigInt(line.amountKopecks), binding: input.lines.find(item => item.claimLineId === line.id)!.binding })) },
      } })
    })
  }
  await assert.rejects(rawProposal(excessiveRefund), /CLAIM_SETTLEMENT_REFUND_STAGE_AGGREGATE_EXCEEDED/)
  assert.equal(await db.claimSettlement.count({ where: { claimId: excessiveRefund.current.id } }), 0)
  const validRefund = await multiRefund(100, 'valid')
  const multi = await claimSettlements.submit(validRefund.current.id, 'd2b-proposal-key-0010', validRefund.input, accountant)
  assert.equal((await claimSettlements.review(validRefund.current.id, multi.data.id, 'approve', { expectedVersion: 1 }, director2)).status, 'APPROVED')
  assert.deepEqual(await financialCounts(), cashBaseline)
  await projectPayments.recordPayment(stage.id, { amount: 1200, paymentMethod: 'bank', idempotencyKey: 'd2b-fixture-receipt-002', description: 'Переплата' }, admin.id)
  const credit = await db.financeCredit.findFirstOrThrow({ where: { projectId: project.id, kind: 'CLIENT_OVERPAYMENT' } })
  assert.equal(credit.remainingKopecks, 50000n)
  const creditBaseline = await financialCounts()
  const excessiveCredit = await multiRefund(300, 'credit-excess', credit.id)
  await assert.rejects(claimSettlements.submit(excessiveCredit.current.id, 'd2b-proposal-key-0011', excessiveCredit.input, accountant), code(400))
  await assert.rejects(rawProposal(excessiveCredit), /CLAIM_SETTLEMENT_REFUND_CREDIT_AGGREGATE_EXCEEDED/)
  const validCredit = await multiRefund(200, 'credit-valid', credit.id)
  const creditProposal = await claimSettlements.submit(validCredit.current.id, 'd2b-proposal-key-0012', validCredit.input, accountant)
  assert.equal((await claimSettlements.review(validCredit.current.id, creditProposal.data.id, 'approve', { expectedVersion: 1 }, director2)).status, 'APPROVED')
  assert.deepEqual(await financialCounts(), creditBaseline)
  console.log('D2B_REFUND_SOURCE_AGGREGATE_PASS: two distinct FIN-C approvals over one stage exceed balance rejected; within balance approved without posting')
  console.log('D2B_SERVICE_AUTHORIZATION_PASS: scoped proposal, exact line snapshot, idempotency, accountant preparation, independent director review, stale/concurrent rejection, cancellation guard and void/replacement, invalid refund binding, no financial effects')
}

main().catch(error => { console.error(error instanceof Error ? error.message : 'Settlement verification failed'); process.exitCode = 1 })
  .finally(async () => { await db.$disconnect(); await disconnectPrisma() })
