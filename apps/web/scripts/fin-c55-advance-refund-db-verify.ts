/** FIN-C.5.5.5B primary real-PG tests: v2 plan approvals, direct/mixed/release refund, controls, replay/compat. */
import { PrismaClient } from '@prisma/client'
import { financeCredits } from '@/lib/db/finance-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55B_RUN_ID || `c55b-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const actor = { id: adminId, email: `${adminId}@invalid`, name: 'C55B admin', roleCodes: ['admin'] as const, isActive: true } as any
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55B_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }
const DESC = 'C55B advance refund'

async function mkProject(tag: string, contract: string, stages?: Array<{ id: string; amount: string }>) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55B ${tag}`, bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55B-${id}`.slice(0, 120), contactId, title: id, amount: contract, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55B-${id}`, name: id, contractId, contactId, contractAmount: contract, managerId: adminId, updatedAt: now } })
  const st = stages ?? [{ id: `${id}-stage`, amount: contract }]
  const stageIds: string[] = []
  for (const s of st) {
    stageIds.push(s.id)
    await root.projectPayment.create({ data: { id: s.id, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: s.amount, receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  }
  return { id, contactId, contractId, stageId: stageIds[0], stageIds }
}
async function receipt(projectId: string, stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`rcpt-${tag}`), description: `C55B receipt ${tag}` }, adminId)
}
async function approvePlan(input: {
  projectId: string; amount: number; creditId?: string; creditRefund?: number
  releases?: Array<{ stageId: string; amountKopecks: number }>
  directRefunds?: Array<{ stageId: string; amountKopecks: number }>
  description?: string
}) {
  const req = await requestClientRefundApproval({ ...input, description: input.description ?? DESC }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return req
}
async function advance(input: {
  amount: number; idempotencyKey: string; approvalId: string; creditId?: string; creditRefund?: number
  releases?: Array<{ stageId: string; amountKopecks: number }>
  directRefunds?: Array<{ stageId: string; amountKopecks: number }>
  description?: string
}, actorId = adminId) {
  return financeCredits.refundClientAdvance({ ...input, description: input.description ?? DESC }, actorId)
}
async function projectCounts(projectId: string) {
  const [tx, docs, allocations, refunds, releases, credits, approvals, commands] = await Promise.all([
    root.transaction.count({ where: { projectId } }), root.financeCashDocument.count({ where: { projectId } }),
    root.projectPaymentRefund.count({ where: { projectId } }), root.financeCreditMovement.count({ where: { creditId: { in: (await root.financeCredit.findMany({ where: { projectId }, select: { id: true } })).map(x => x.id) }, kind: 'REFUND' } }),
    root.financeCreditMovement.count({ where: { creditId: { in: (await root.financeCredit.findMany({ where: { projectId }, select: { id: true } })).map(x => x.id) }, kind: 'RELEASE' } }),
    root.financeCredit.count({ where: { projectId } }), root.approvalRequest.count({ where: { projectId, type: 'client_refund' } }), root.financialCommand.count({ where: { projectId } }),
  ])
  return { tx, docs, allocations, refunds, releases, credits, approvals, commands }
}

async function main() {
  console.log(`FIN_C55B START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55B ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55B ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55B income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C55B expense', type: 'expense', isActive: true, updatedAt: now } })

  // G01 / control scenario 1: unrecognized direct advance 200000, refund 50000, no credit/movements.
  {
    const p = await mkProject('g01', '500000.00')
    await receipt(p.id, p.stageId, 200000, 'g01')
    const origTx = await root.transaction.findFirstOrThrow({ where: { projectId: p.id, type: 'income' } })
    const origDoc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: origTx.id } })
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], description: 'G01 direct advance refund' })
    assert((req.binding as any).version === 2 && (req.binding as any).creditId === null && (req.binding as any).creditRefundKopecks === 0 && (req.binding as any).directRefunds.length === 1, 'G01 v2 plan binding created (direct only)')
    const k = key('g01'), res = await advance({ amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: k, approvalId: req.id, description: 'G01 direct advance refund' })
    assert(res.replay === false && res.refundMovementId === null && res.releaseMovementIds.length === 0 && res.directRefundIds.length === 1 && res.creditId === null && res.creditRemainingKopecks === null, 'G01 direct-only result has no REFUND/RELEASE/credit')
    const tx = await root.transaction.findUniqueOrThrow({ where: { id: res.transactionId } })
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { id: res.cashDocumentId } })
    const alloc = await root.projectPaymentRefund.findUniqueOrThrow({ where: { id: res.directRefundIds[0] } })
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })
    assert(tx.type === 'expense' && tx.source === 'client_refund' && tx.status === 'confirmed' && Number(tx.amount) === 50000 && tx.projectId === p.id && tx.counterpartyId === null && tx.externalId === doc.commandKey, 'G01 one expense Transaction client_refund 50000')
    assert(doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 5_000_000n && doc.projectId === p.id && doc.counterpartyId === null && doc.transactionId === tx.id, 'G01 one CLIENT_REFUND doc 50000')
    assert(alloc.cashDocumentId === doc.id && alloc.targetPaymentId === p.stageId && alloc.amountKopecks === 5_000_000n && alloc.commandKey === doc.commandKey && alloc.createdBy === adminId, 'G01 one ProjectPaymentRefund 50000 for stage')
    assert(pp.receivedAmount.toString() === '150000' && pp.status === 'partial' && pp.receivedAt === null && pp.transactionId === origTx.id, 'G01 receivedAmount 200000→150000 partial, receivedAt null, original receipt link kept')
    assert(await root.financeCredit.count({ where: { projectId: p.id } }) === 0 && await root.financeCreditMovement.count({ where: { commandKey: doc.commandKey } }) === 0, 'G01 no FinanceCredit and no FinanceCreditMovement created')
    const origTxAfter = await root.transaction.findUniqueOrThrow({ where: { id: origTx.id } }), origDocAfter = await root.financeCashDocument.findUniqueOrThrow({ where: { id: origDoc.id } })
    assert(Number(origTxAfter.amount) === 200000 && origTxAfter.status === 'confirmed' && origDocAfter.amountKopecks === 20_000_000n && origDocAfter.kind === 'CLIENT_RECEIPT', 'G01 original receipt Transaction/doc untouched')
    const pos = await receivablePositions.getProjectPosition(p.id), fin = await getProjectFinancialResult(p.id)
    assert(!!pos && pos.contractKopecks === '50000000' && pos.grossClientReceiptsKopecks === '20000000' && pos.clientRefundsKopecks === '5000000' && pos.netClientReceiptsKopecks === '15000000' && pos.receivedKopecks === '15000000' && pos.contractRemainderKopecks === '35000000' && pos.recognizedRevenueKopecks === '0' && pos.receivableKopecks === '0' && pos.overpaymentKopecks === '0' && pos.anomalies.length === 0, `G01 position: net150000 remainder350000 recognizedRevenue0 receivable0 (${JSON.stringify({ received: pos?.receivedKopecks, rem: pos?.contractRemainderKopecks, rec: pos?.receivableKopecks, rev: pos?.recognizedRevenueKopecks })})`)
    assert(fin?.recognizedRevenueKopecks === '0' && fin?.recognizedCostKopecks === '0' && fin?.grossProfitKopecks === '0', 'G01 P&L zero, no revenue/cost created')
    console.log('C55B_G01_DIRECT_ADVANCE_REFUND_200000_TO_150000_NET150000_REMAINDER350000_RECOGNIZED0_PASS')
    const cBefore = await projectCounts(p.id)
    const replay = await advance({ amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: k, approvalId: req.id, description: 'G01 direct advance refund' })
    assert(replay.replay === true && replay.transactionId === res.transactionId && replay.cashDocumentId === res.cashDocumentId && replay.directRefundIds[0] === res.directRefundIds[0] && JSON.stringify(await projectCounts(p.id)) === JSON.stringify(cBefore), 'G01 replay returns same ids and no new rows/consume')
    const changed = await caught(() => advance({ amount: 40000, directRefunds: [{ stageId: p.stageId, amountKopecks: 4_000_000 }], idempotencyKey: k, approvalId: req.id, description: 'G01 different payload' }))
    assert(changed.length > 0 && JSON.stringify(await projectCounts(p.id)) === JSON.stringify(cBefore), 'G01 same key changed payload conflicts without rows')
    const reuse = await caught(() => advance({ amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('g01-reuse'), approvalId: req.id, description: 'G01 direct advance refund' }))
    assert(reuse.length > 0 && JSON.stringify(await projectCounts(p.id)) === JSON.stringify(cBefore), 'G01 consumed approval cannot be reused by a new command')
    const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })
    assert(ap.status === 'consumed' && ap.consumedBy === adminId && ap.consumedCommandKey === tx.externalId && ap.decidedBy === dirId, 'G01 approval consumed once by executor, director decided')
    console.log('C55B_G01_REPLAY_CHANGED_PAYLOAD_AND_SINGLE_USE_APPROVAL_PASS')
  }

  // G02: over-refund direct denied; partial 120000 + 80000 sums to full 200000; further refund denied.
  {
    const p = await mkProject('g02', '200000.00')
    await receipt(p.id, p.stageId, 200000, 'g02')
    let err = await caught(() => requestClientRefundApproval({ projectId: p.id, amount: 200001, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 20_000_100 }] }, adminId))
    assert(err.length > 0 && await root.approvalRequest.count({ where: { projectId: p.id } }) === 0, 'G02 request above receivedAmount denied, no approval')
    const r1 = await approvePlan({ projectId: p.id, amount: 120000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 12_000_000 }] })
    const a1 = await advance({ amount: 120000, directRefunds: [{ stageId: p.stageId, amountKopecks: 12_000_000 }], idempotencyKey: key('g02-a'), approvalId: r1.id })
    let pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })
    assert(pp.receivedAmount.toString() === '80000' && pp.status === 'partial', 'G02 first partial direct refund 120000 leaves receivedAmount80000')
    const r2 = await approvePlan({ projectId: p.id, amount: 80000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 8_000_000 }] })
    const a2 = await advance({ amount: 80000, directRefunds: [{ stageId: p.stageId, amountKopecks: 8_000_000 }], idempotencyKey: key('g02-b'), approvalId: r2.id })
    pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })
    assert(pp.receivedAmount.toString() === '0' && pp.status === 'planned' && pp.receivedAt === null, 'G02 second partial 80000 leaves receivedAmount0 planned, receivedAt null')
    assert((await root.projectPaymentRefund.aggregate({ where: { projectId: p.id }, _sum: { amountKopecks: true } }))._sum.amountKopecks === 20_000_000n, 'G02 direct allocations sum exactly200000')
    err = await caught(() => requestClientRefundApproval({ projectId: p.id, amount: 1, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 100 }] }, adminId))
    assert(err.length > 0, 'G02 further refund after full direct refund denied')
    assert(a1.directRefundIds.length === 1 && a2.directRefundIds.length === 1, 'G02 each refund has its own allocation')
    console.log('C55B_G02_DIRECT_OVERREFUND_DENIED_PARTIAL_120000_PLUS_80000_FULL_PLANNED_PASS')
  }

  // Control scenario 2: recognized revenue 500000/cost240000, direct refund50000 -> net450000, remainder50000, recognized receivable50000, P&L unchanged.
  {
    const p = await mkProject('c2', '500000.00')
    await receipt(p.id, p.stageId, 500000, 'c2')
    const act = await acceptanceActs.createAdditional(p.id, `C55B-C2-${RUN}`.slice(0, 120), {}, actor)
    const ob = await financeRecognition.createObligation(p.id, { code: `OB-C55B-${RUN}`.slice(0, 100), amountKopecks: '50000000' }, actor)
    await financeRecognition.createAllocation(p.id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '50000000' }, actor)
    await acceptanceActs.sign(act.data.id, {}, actor)
    const alloc = await root.acceptanceAllocation.findFirstOrThrow({ where: { acceptanceActId: act.data.id } })
    await financeCost.recordCost(p.id, key('c2cost'), { allocationId: alloc.id, costClass: 'OTHER_APPROVED', sourceType: 'OTHER_APPROVED', sourceId: `c2-cost-${RUN}`, amountKopecks: '24000000' }, actor)
    const finBefore = await getProjectFinancialResult(p.id)
    assert(finBefore?.recognizedRevenueKopecks === '50000000' && finBefore.recognizedCostKopecks === '24000000' && finBefore.grossProfitKopecks === '26000000', `C2 P&L before 500/240/260 got ${JSON.stringify(finBefore)}`)
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }] })
    await advance({ amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('c2-refund'), approvalId: req.id })
    const finAfter = await getProjectFinancialResult(p.id)
    assert(finAfter?.recognizedRevenueKopecks === '50000000' && finAfter.recognizedCostKopecks === '24000000' && finAfter.grossProfitKopecks === '26000000', 'C2 P&L after refund unchanged 500/240/260')
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })
    assert(pp.receivedAmount.toString() === '450000' && pp.status === 'partial' && pp.receivedAt === null, 'C2 after direct refund stage receivedAmount450000 partial')
    const pos = await receivablePositions.getProjectPosition(p.id)
    assert(!!pos && pos.grossClientReceiptsKopecks === '50000000' && pos.clientRefundsKopecks === '5000000' && pos.netClientReceiptsKopecks === '45000000' && pos.receivedKopecks === '45000000' && pos.contractRemainderKopecks === '5000000' && pos.recognizedRevenueKopecks === '50000000' && pos.receivableKopecks === '5000000' && pos.overpaymentKopecks === '0', `C2 position after: net450000 remainder50000 revenue500000 receivable50000 (${JSON.stringify({ p: pos && { net: pos.netClientReceiptsKopecks, rem: pos.contractRemainderKopecks, rev: pos.recognizedRevenueKopecks, rec: pos.receivableKopecks, ov: pos.overpaymentKopecks } })})`)
    assert(await root.revenueRecognition.count({ where: { projectId: p.id } }) === 1 && await root.costEvent.count({ where: { projectId: p.id } }) === 1, 'C2 refund added no revenue/cost rows')
    console.log('C55B_C2_RECOGNIZED_SCENARIO_NET450000_REMAINDER50000_REVENUE500000_RECEIVABLE50000_COST240000_PROFIT260000_PASS')
  }

  // Mixed scenario: remaining credit 20000 + previously offset 30000 + direct stage receipt 50000 = cash refund 100000.
  {
    const p = await mkProject('mixed', '500000.00', [{ id: `${RUN}-mixed-s1`, amount: '100000.00' }, { id: `${RUN}-mixed-s2`, amount: '200000.00' }])
    const s1 = p.stageIds[0], s2 = p.stageIds[1]
    await receipt(p.id, s1, 150000, 'mixed-a') // s1 received100000 + credit50000
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 30000, idempotencyKey: key('mixed-offset') }, adminId)
    await receipt(p.id, s2, 50000, 'mixed-direct')
    const cBefore = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    const s2Before = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })
    assert(cBefore.remainingKopecks === 2_000_000n && s2Before.receivedAmount.toString() === '50000', 'Mixed fixture: credit remaining20000 after offset30000; s2 received50000')
    const req = await approvePlan({ projectId: p.id, amount: 100000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 3_000_000 }], directRefunds: [{ stageId: s2, amountKopecks: 5_000_000 }], description: 'Mixed refund 100000' })
    const b = req.binding as any
    assert(b.version === 2 && b.amountKopecks === 10_000_000 && b.creditRefundKopecks === 5_000_000 && b.releases.length === 1 && b.releases[0].amountKopecks === 3_000_000 && b.directRefunds.length === 1 && b.directRefunds[0].amountKopecks === 5_000_000, 'Mixed v2 binding includes creditRefund50000 + release30000 + direct50000 total100000')
    const res = await advance({ amount: 100000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 3_000_000 }], directRefunds: [{ stageId: s2, amountKopecks: 5_000_000 }], idempotencyKey: key('mixed-refund'), approvalId: req.id, description: 'Mixed refund 100000' })
    assert(res.refundMovementId !== null && res.releaseMovementIds.length === 1 && res.directRefundIds.length === 1 && res.creditId === credit.id && res.creditRemainingKopecks === '0', 'Mixed result ids: one REFUND, one RELEASE, one direct allocation, credit closed')
    const tx = await root.transaction.findUniqueOrThrow({ where: { id: res.transactionId } }), doc = await root.financeCashDocument.findUniqueOrThrow({ where: { id: res.cashDocumentId } })
    assert(tx.type === 'expense' && tx.source === 'client_refund' && Number(tx.amount) === 100000 && doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 10_000_000n, 'Mixed one cash expense/doc exactly100000')
    const mvRefund = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: res.refundMovementId } }), mvRelease = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: res.releaseMovementIds[0] } })
    assert(mvRefund.kind === 'REFUND' && mvRefund.amountKopecks === 5_000_000n && mvRefund.cashDocumentId === doc.id && mvRefund.creditId === credit.id && mvRefund.targetPaymentId === null, 'Mixed REFUND movement 50000 credit-only, linked to doc')
    assert(mvRelease.kind === 'RELEASE' && mvRelease.amountKopecks === 3_000_000n && mvRelease.cashDocumentId === null && mvRelease.creditId === credit.id && mvRelease.targetPaymentId === s2 && mvRelease.targetType === 'PAYMENT_STAGE', 'Mixed RELEASE movement 30000 on s2, no cash document')
    const alloc = await root.projectPaymentRefund.findUniqueOrThrow({ where: { id: res.directRefundIds[0] } })
    assert(alloc.amountKopecks === 5_000_000n && alloc.targetPaymentId === s2 && alloc.cashDocumentId === doc.id && alloc.projectId === p.id, 'Mixed ProjectPaymentRefund 50000 on s2')
    const cAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } }), s2After = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })
    assert(cAfter.remainingKopecks === 0n && cAfter.status === 'CLOSED', 'Mixed credit remaining0 CLOSED after +release30000−creditRefund50000 from remaining20000')
    assert(s2After.receivedAmount.toString() === '0' && s2After.status === 'planned' && s2After.receivedAt === null, 'Mixed s2 receivedAmount50000→0, netApplied30000→0, status planned')
    assert(await root.financeCreditMovement.count({ where: { commandKey: doc.commandKey, kind: 'REFUND' } }) === 1 && await root.financeCreditMovement.count({ where: { commandKey: doc.commandKey, kind: 'RELEASE' } }) === 1 && await root.projectPaymentRefund.count({ where: { cashDocumentId: doc.id } }) === 1, 'Mixed command exactly one REFUND, one RELEASE, one direct allocation')
    const expenseSum = await root.transaction.aggregate({ where: { projectId: p.id, type: 'expense', source: 'client_refund' }, _sum: { amount: true } })
    assert(Number(expenseSum._sum.amount) === 100000, 'Mixed cash expense strictly100000; RELEASE not double-counted')
    const pos = await receivablePositions.getProjectPosition(p.id)
    assert(!!pos && pos.grossClientReceiptsKopecks === '20000000' && pos.clientRefundsKopecks === '10000000' && pos.netClientReceiptsKopecks === '10000000' && pos.contractRemainderKopecks === '40000000' && pos.recognizedRevenueKopecks === '0' && pos.receivableKopecks === '0' && pos.overpaymentKopecks === '0', `Mixed position net receipts100000, remainder400000, recognized0 (${JSON.stringify({ p: pos && { gross: pos.grossClientReceiptsKopecks, ref: pos.clientRefundsKopecks, net: pos.netClientReceiptsKopecks, rem: pos.contractRemainderKopecks, rec: pos.receivableKopecks } })})`)
    console.log('C55B_MIXED_CREDIT_REFUND_50000_RELEASE_30000_DIRECT_50000_CASH100000_NO_DOUBLE_COUNT_PASS')
  }

  // G08: v2 plan approval mismatch at execution is rejected atomically; correct plan then posts.
  {
    const p = await mkProject('g08', '100000.00')
    await receipt(p.id, p.stageId, 100000, 'g08')
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], description: 'G08 approved50000' })
    const before = await projectCounts(p.id)
    const err = await caught(() => advance({ amount: 40000, directRefunds: [{ stageId: p.stageId, amountKopecks: 4_000_000 }], idempotencyKey: key('g08-bad'), approvalId: req.id, description: 'G08 approved50000' }))
    assert(err.length > 0 && JSON.stringify(await projectCounts(p.id)) === JSON.stringify(before), 'G08 changed allocation vs approved plan rejected, nothing created')
    const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } }); assert(ap.status === 'approved' && ap.consumedAt === null, 'G08 approval remains approved after failed changed-plan execution')
    const ok = await advance({ amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('g08-ok'), approvalId: req.id, description: 'G08 approved50000' })
    assert(ok.replay === false && (await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })).receivedAmount.toString() === '50000', 'G08 exact approved plan executes after mismatch')
    assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status === 'consumed', 'G08 exact plan consumes approval')
    console.log('C55B_G08_CHANGED_ALLOCATION_VS_APPROVAL_REJECTED_EXACT_PLAN_POSTS_PASS')
  }

  // B3 compatibility: refundClientAdvance on a legacy v1 (credit-only) approval delegates to v1 semantics unchanged.
  {
    const p = await mkProject('v1compat', '100000.00')
    await receipt(p.id, p.stageId, 120000, 'v1compat')
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    const req = await requestClientRefundApproval({ creditId: credit.id, amount: 5000, description: 'C55B v1 compat' }, adminId)
    assert(((req.binding as any).version ?? 1) === 1, 'B3 legacy approval remains v1 binding')
    await decideFinancialApproval(req.id, 'approved', dirId)
    const res = await financeCredits.refundClientAdvance({ amount: 5000, creditId: credit.id, idempotencyKey: key('v1compat-refund'), approvalId: req.id, description: 'C55B v1 compat' }, adminId) as any
    assert(res.replay === false && typeof res.movementId === 'string' && res.movementId.length > 0 && res.creditRemainingKopecks === '1500000' && res.refundMovementId === res.movementId && res.releaseMovementIds?.length === 0 && res.directRefundIds?.length === 0, 'B3 refundClientAdvance delegates v1 credit-only approval to unchanged C5.5.3 posting/result semantics')
    const mv = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: res.movementId } })
    assert(mv.kind === 'REFUND' && mv.amountKopecks === 500_000n && mv.cashDocumentId === res.cashDocumentId, 'B3 v1 REFUND movement remains')
    console.log('C55B_B3_V1_CREDIT_ONLY_APPROVAL_COMPATIBLE_VIA_UNIFIED_METHOD_PASS')
  }

  console.log('FIN_C55B_DB PASS (primary G01/G02/C1/C2/mixed/G08/B3)')
}
main().catch(e => { console.error('FIN_C55B_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
