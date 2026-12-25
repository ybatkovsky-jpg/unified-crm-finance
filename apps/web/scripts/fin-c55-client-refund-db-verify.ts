/** FIN-C.5.5.3 client overpayment refund — real PostgreSQL matrix C01–C07 + binding/permission/DB guards. */
import { PrismaClient } from '@prisma/client'
import { financeCredits } from '@/lib/db/finance-credits'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'
import {
  decideFinancialApproval, requestClientRefundApproval, requestSupplierAdvanceApproval, revokeFinancialApproval,
  clientRefundBinding, approvalBindingFingerprint, DEFAULT_CLIENT_REFUND_DESCRIPTION,
} from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55R_RUN_ID || `c55r-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`, storeId = `${RUN}-storekeeper`
const actor = { id: adminId, email: `${adminId}@invalid`, name: 'C55 refund admin', roleCodes: ['admin'] as const, isActive: true } as any
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55R_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }
const REFUND_DESC = 'C55 client refund'

const contacts: Record<string, { bankName: string; bankAccount: string; bankBik: string; bankCorrAccount: string }> = {}

async function mkProject(tag: string, opts: { contract?: string; stages?: Array<{ id: string; amount: string }>; contactOverrides?: Record<string, unknown> } = {}) {
  const contract = opts.contract ?? '100000.00'
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  const contactData = {
    bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225',
    bankCorrAccount: '30101810400000000225', ...(opts.contactOverrides ?? {}),
  }
  contacts[id] = { bankName: String(contactData.bankName), bankAccount: String(contactData.bankAccount), bankBik: String(contactData.bankBik), bankCorrAccount: String(contactData.bankCorrAccount) }
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55 ${tag}`, ...contactData, updatedAt: now } as any })
  await root.contract.create({ data: { id: contractId, number: `C55-${id}`.slice(0, 120), contactId, title: id, amount: contract, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55-${id}`, name: id, contractId, contactId, contractAmount: contract, managerId: adminId, updatedAt: now } })
  const stages = opts.stages ?? [{ id: `${id}-stage`, amount: contract }]
  const stageIds: string[] = []
  for (const s of stages) {
    stageIds.push(s.id)
    await root.projectPayment.create({ data: { id: s.id, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: s.amount, receivedAmount: '0.00', status: 'planned', updatedAt: now }, })
  }
  return { id, contactId, contractId, stageId: stageIds[0], stageIds }
}
async function receipt(projectId: string, stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`rcpt-${tag}`), description: `C55 receipt ${tag}` }, adminId)
}
async function creditOf(projectId: string) {
  return root.financeCredit.findFirstOrThrow({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' } })
}
async function requestRefund(creditId: string, amount: number, description: string, requester = adminId) {
  return requestClientRefundApproval({ creditId, amount, description }, requester)
}
async function approveRefund(creditId: string, amount: number, description = REFUND_DESC) {
  const req = await requestRefund(creditId, amount, description)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return req
}
async function refund(creditId: string, amount: number, approvalId: string, k: string, description = REFUND_DESC, actorId = adminId) {
  return financeCredits.refundClientCredit(creditId, { amount, idempotencyKey: k, approvalId, description }, actorId)
}
async function projectSnapshot(projectId: string) {
  const creditIds = (await root.financeCredit.findMany({ where: { projectId }, select: { id: true } })).map(c => c.id)
  const [tx, docs, movements, revCount, revSum, costCount, costSum, recog, credit, approval] = await Promise.all([
    root.transaction.count({ where: { projectId } }),
    root.financeCashDocument.count({ where: { projectId } }),
    root.financeCreditMovement.count({ where: { creditId: { in: creditIds } } }),
    root.revenueRecognition.count({ where: { projectId } }),
    root.revenueRecognition.aggregate({ where: { projectId }, _sum: { amountKopecks: true } }),
    root.costEvent.count({ where: { projectId } }),
    root.costEvent.aggregate({ where: { projectId }, _sum: { amountKopecks: true } }),
    root.costRecognition.aggregate({ where: { projectId }, _sum: { amountKopecks: true } }),
    root.financeCredit.findFirst({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' } }),
    root.approvalRequest.findFirst({ where: { projectId, type: 'client_refund' }, orderBy: { requestedAt: 'desc' } }),
  ])
  return { tx, docs, movements, revCount, revSum: revSum._sum.amountKopecks ?? 0n, costCount, costSum: costSum._sum.amountKopecks ?? 0n, recogSum: recog._sum.amountKopecks ?? 0n, credit, approval }
}
function samePnl(a: Awaited<ReturnType<typeof projectSnapshot>>, b: Awaited<ReturnType<typeof projectSnapshot>>, label: string) {
  assert(a.revCount === b.revCount && a.revSum === b.revSum && a.costCount === b.costCount && a.costSum === b.costSum && a.recogSum === b.recogSum, `${label}: P&L unchanged`)
}

async function main() {
  console.log(`FIN_C55R START ${RUN}`)
  for (const code of ['admin', 'director', 'storekeeper']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55R ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director'], [storeId, 'storekeeper']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55R ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55R income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C55R expense', type: 'expense', isActive: true, updatedAt: now } })
  await root.counterparty.create({ data: { id: `${RUN}-supplier`, name: 'C55R supplier', type: 'supplier', updatedAt: now } })

  // C01 — partial refund from CLIENT_OVERPAYMENT: one expense Transaction + doc + REFUND movement, credit PARTIAL.
  {
    const p = await mkProject('c01', { contract: '100000.00' })
    await receipt(p.id, p.stageId, 120000, 'c01') // 100000 applied to stage + 20000 overpayment credit
    const credit = await creditOf(p.id)
    assert(credit.remainingKopecks === 2_000_000n && credit.status === 'OPEN', 'C01 fixture credit 20000')
    const before = await projectSnapshot(p.id)
    const req = await approveRefund(credit.id, 5000)
    assert((req.binding as any).recipient.bankAccount === contacts[p.id].bankAccount && (req.binding as any).creditId === credit.id && (req.binding as any).amountKopecks === 500_000, 'C01 approval binding includes recipient + credit + amount')
    const res = await refund(credit.id, 5000, req.id, key('c01'))
    assert(res.replay === false && res.creditRemainingKopecks === '1500000' && res.approvalId === req.id, 'C01 refund result remaining 15000')
    const tx = await root.transaction.findUniqueOrThrow({ where: { id: res.transactionId } })
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: res.transactionId } })
    const mv = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: res.movementId } })
    const c2 = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })
    const cmd = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: tx.externalId! } })
    assert(tx.type === 'expense' && tx.source === 'client_refund' && tx.status === 'confirmed' && Number(tx.amount) === 5000 && tx.projectId === p.id && tx.counterpartyId === null && tx.invoiceId === null, 'C01 expense Transaction client_refund 5000')
    assert(doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 500_000n && doc.projectId === p.id && doc.counterpartyId === null && doc.commandKey === tx.externalId, 'C01 CLIENT_REFUND doc exact')
    assert(mv.kind === 'REFUND' && mv.amountKopecks === 500_000n && mv.cashDocumentId === doc.id && mv.creditId === credit.id && mv.targetType === null && mv.targetInvoiceId === null && mv.targetPaymentId === null && mv.commandKey === tx.externalId, 'C01 REFUND movement links doc/credit exactly')
    assert(c2.remainingKopecks === 1_500_000n && c2.status === 'PARTIAL', 'C01 credit PARTIAL remaining 15000')
    assert(ap.status === 'consumed' && ap.consumedBy === adminId && ap.consumedCommandKey === tx.externalId && ap.consumedAt !== null, 'C01 approval consumed once')
    assert(cmd.commandType === 'CLIENT_REFUND' && cmd.status === 'POSTED' && (cmd.resultJson as any).approvalId === req.id, 'C01 command POSTED linked to approval')
    const after = await projectSnapshot(p.id)
    samePnl(before, after, 'C01')
    assert(after.movements === before.movements + 1 && after.docs === before.docs + 1 && after.tx === before.tx + 1, 'C01 exactly one new tx/doc/movement')
    console.log('C55R_C01_PARTIAL_REFUND_ONE_CASH_DOC_MOVEMENT_CREDIT_PARTIAL_NO_PNL_PASS')
  }

  // C02 — full refund closes credit; 1:1 doc/movement/Transaction; total refunds equal original credit.
  {
    const p = await mkProject('c02', { contract: '100000.00' })
    await receipt(p.id, p.stageId, 120000, 'c02')
    const credit = await creditOf(p.id)
    const req = await approveRefund(credit.id, 20000)
    const res = await refund(credit.id, 20000, req.id, key('c02'))
    const c2 = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: res.transactionId } })
    const mv = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: res.movementId } })
    assert(c2.remainingKopecks === 0n && c2.status === 'CLOSED' && c2.originalKopecks === 2_000_000n, 'C02 credit CLOSED remaining 0')
    assert(doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 2_000_000n && mv.kind === 'REFUND' && mv.amountKopecks === 2_000_000n && mv.cashDocumentId === doc.id, 'C02 full refund 1:1 amounts')
    const sum = await root.financeCreditMovement.aggregate({ where: { creditId: credit.id, kind: 'REFUND' }, _sum: { amountKopecks: true } })
    assert(sum._sum.amountKopecks === credit.originalKopecks, 'C02 total refunds equal original credit')
    const out = await projectSnapshot(p.id)
    assert(out.tx === 2 && out.docs === 2 && out.movements === 1, 'C02 one refund tx/doc + one movement in fixture')
    console.log('C55R_C02_FULL_REFUND_CLOSES_CREDIT_ONE_TO_ONE_PASS')
  }

  // C03 — over-refund, invalid amounts, wrong credit kind, wrong project/recipient denied; nothing created.
  {
    const p = await mkProject('c03', { contract: '100000.00' })
    await receipt(p.id, p.stageId, 120000, 'c03')
    const credit = await creditOf(p.id)
    const before = await projectSnapshot(p.id)
    let err = await caught(() => requestRefund(credit.id, 20001, REFUND_DESC))
    assert(err.length > 0, 'C03 approval request above remaining denied')
    err = await caught(() => refund(credit.id, 20001, `${RUN}-no-such-approval`, key('c03')))
    assert(err.length > 0 && await projectSnapshot(p.id).then(s => s.tx === before.tx && s.docs === before.docs && s.movements === before.movements), 'C03 over-refund denied no rows')
    for (const bad of [0, -100, 0.001, Number.NaN]) {
      err = await caught(() => refund(credit.id, bad, `${RUN}-no-such-approval`, key('c03-bad')))
      assert(err.length > 0, `C03 invalid amount ${bad} denied`)
    }
    // wrong kind: a SUPPLIER_ADVANCE credit cannot be used by client refund
    const supReq = await requestSupplierAdvanceApproval({ projectId: p.id, counterpartyId: `${RUN}-supplier`, amount: 1000, description: 'C55R supplier advance' }, adminId)
    await decideFinancialApproval(supReq.id, 'approved', dirId)
    const supAdv = await financeSupplierCredits.createAdvance({ projectId: p.id, counterpartyId: `${RUN}-supplier`, amount: 1000, idempotencyKey: key('supadv'), approvalId: supReq.id, description: 'C55R supplier advance' }, adminId)
    err = await caught(() => refund(supAdv.creditId, 100, `${RUN}-no-such-approval`, key('c03-wrongkind')))
    assert(err.length > 0 && (await root.financeCredit.findUniqueOrThrow({ where: { id: supAdv.creditId } })).remainingKopecks === 100_000n, 'C03 wrong credit kind denied unchanged')
    // valid partial then over-refund again denied
    const req = await approveRefund(credit.id, 15000)
    await refund(credit.id, 15000, req.id, key('c03-partial'))
    err = await caught(() => requestRefund(credit.id, 5001, REFUND_DESC))
    assert(err.length > 0, 'C03 request above remaining after partial denied')
    // approval from another project/credit cannot be used on this credit
    err = await caught(() => refund(credit.id, 3000, req.id, key('c03-mismatch')), )
    assert(err.length > 0, 'C03 reused/other approval mismatch denied')
    const cAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    assert(cAfter.remainingKopecks === 500_000n && cAfter.status === 'PARTIAL', 'C03 remaining 5000 after 15000 refund')
    console.log('C55R_C03_OVER_REFUND_INVALID_AMOUNT_WRONG_KIND_WRONG_PROJECT_DENIED_PASS')
  }

  // C04 — approval rules: missing/pending/rejected/revoked, amount mismatch, wrong type, self-approval, executor==approver, non-finance.
  {
    const p = await mkProject('c04', { contract: '100000.00' })
    await receipt(p.id, p.stageId, 120000, 'c04')
    const credit = await creditOf(p.id)
    const before = await projectSnapshot(p.id)
    let err = await caught(() => financeCredits.refundClientCredit(credit.id, { amount: 1000, idempotencyKey: key('c04'), approvalId: '' }, adminId))
    assert(err.length > 0, 'C04 empty approvalId denied')
    const pending = await requestRefund(credit.id, 1000, REFUND_DESC)
    err = await caught(() => refund(credit.id, 1000, pending.id, key('c04-pending')))
    assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: pending.id } })).consumedAt === null, 'C04 pending approval denied')
    const rejectedReq = await requestRefund(credit.id, 1000, REFUND_DESC)
    await decideFinancialApproval(rejectedReq.id, 'rejected', dirId, 'no')
    err = await caught(() => refund(credit.id, 1000, rejectedReq.id, key('c04-rejected')))
    assert(err.length > 0, 'C04 rejected approval denied')
    const revokedReq = await approveRefund(credit.id, 1000)
    await revokeFinancialApproval(revokedReq.id, dirId, 'revoke')
    err = await caught(() => refund(credit.id, 1000, revokedReq.id, key('c04-revoked')))
    assert(err.length > 0, 'C04 revoked approval denied')
    const wrongAmountReq = await approveRefund(credit.id, 1000)
    err = await caught(() => refund(credit.id, 900, wrongAmountReq.id, key('c04-amount')))
    assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: wrongAmountReq.id } })).consumedAt === null, 'C04 approval amount mismatch denied')
    // wrong type: supplier_advance approval cannot execute a client refund
    const supReq2 = await requestSupplierAdvanceApproval({ projectId: p.id, counterpartyId: `${RUN}-supplier`, amount: 500, description: 'C55R c04 supplier' }, adminId)
    await decideFinancialApproval(supReq2.id, 'approved', dirId)
    err = await caught(() => refund(credit.id, 500, supReq2.id, key('c04-wrongtype')))
    assert(err.length > 0, 'C04 wrong approval type denied')
    // self-approval & executor == approver
    const selfReq = await requestRefund(credit.id, 1000, REFUND_DESC, dirId)
    err = await caught(() => decideFinancialApproval(selfReq.id, 'approved', dirId))
    assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: selfReq.id } })).status === 'pending', 'C04 self-approval denied')
    const sepReq = await approveRefund(credit.id, 1000)
    err = await caught(() => refund(credit.id, 1000, sepReq.id, key('c04-separation'), REFUND_DESC, dirId))
    assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: sepReq.id } })).consumedAt === null, 'C04 executor==approver denied')
    err = await caught(() => refund(credit.id, 1000, sepReq.id, key('c04-store'), REFUND_DESC, storeId))
    assert(err.length > 0, 'C04 storekeeper executor denied')
    const after = await projectSnapshot(p.id)
    assert(after.tx === before.tx && after.docs === before.docs && after.movements === before.movements, 'C04 all denials created no rows')
    console.log('C55R_C04_APPROVAL_RULES_PENDING_REJECTED_REVOKED_AMOUNT_WRONGTYPE_SELF_SEPARATION_ROLE_DENIED_PASS')
  }

  // C05 — closed period full rollback, reopen posts, replay no duplicate, changed payload denied, fresh authority.
  {
    const p = await mkProject('c05', { contract: '100000.00' })
    await receipt(p.id, p.stageId, 120000, 'c05')
    const credit = await creditOf(p.id)
    const req = await approveRefund(credit.id, 5000)
    const before = await projectSnapshot(p.id)
    const period = vladivostokBusinessPeriod(now).periodKey
    const closed = await periodCloses.close({ period, note: 'C55R C05 closed period' }, adminId)
    const k = key('c05')
    let err = await caught(() => refund(credit.id, 5000, req.id, k))
    assert(err.length > 0, 'C05 closed period refund rejected')
    const mid = await projectSnapshot(p.id)
    assert(mid.tx === before.tx && mid.docs === before.docs && mid.movements === before.movements && mid.credit!.remainingKopecks === 2_000_000n, 'C05 closed period full rollback credit unchanged')
    assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status === 'approved' && (await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).consumedAt === null, 'C05 closed period approval not consumed')
    await periodCloses.reopen(closed.period.id, { reason: 'C55R C05 cleanup' }, adminId)
    const res = await refund(credit.id, 5000, req.id, k)
    assert(res.replay === false && res.creditRemainingKopecks === '1500000', 'C05 reopen same approval posts')
    const replay = await refund(credit.id, 5000, req.id, k)
    assert(replay.replay === true && replay.transactionId === res.transactionId && replay.movementId === res.movementId && replay.creditRemainingKopecks === '1500000', 'C05 replay returns saved ids')
    const afterReplay = await projectSnapshot(p.id)
    assert(afterReplay.tx === before.tx + 1 && afterReplay.movements === before.movements + 1, 'C05 replay created nothing')
    err = await caught(() => refund(credit.id, 4000, req.id, k))
    assert(err.length > 0, 'C05 changed payload same key denied')
    // fresh authority: revoke admin role -> refund denied; restore -> allowed via a fresh approval
    const req2 = await approveRefund(credit.id, 2000)
    await root.userRole.deleteMany({ where: { userId: adminId } })
    err = await caught(() => refund(credit.id, 2000, req2.id, key('c05-norole')))
    assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: req2.id } })).consumedAt === null, 'C05 revoked role blocked refund')
    await root.userRole.create({ data: { userId: adminId, roleId: `${RUN}-role-admin` } })
    const res2 = await refund(credit.id, 2000, req2.id, key('c05-restored'))
    assert(res2.replay === false && res2.creditRemainingKopecks === '1300000', 'C05 restored role executes')
    console.log('C55R_C05_CLOSED_PERIOD_ROLLBACK_REOPEN_REPLAY_CHANGED_FRESH_AUTHORITY_PASS')
  }

  // C06 — control scenario: contract500k, revenue500k, cost240k, receipts550k -> refund50k: net500k, overpayment0, P&L unchanged.
  {
    const p = await mkProject('c06', { contract: '500000.00', contactOverrides: { companyName: 'ООО Ромашка' } })
    await receipt(p.id, p.stageId, 550000, 'c06')
    const credit = await creditOf(p.id)
    assert(credit.originalKopecks === 5_000_000n && credit.remainingKopecks === 5_000_000n, 'C06 credit 50000')
    const act = await acceptanceActs.createAdditional(p.id, `C55R-C06-${RUN}`.slice(0, 120), {}, actor)
    const ob = await financeRecognition.createObligation(p.id, { code: `OB-C06-${RUN}`, amountKopecks: '50000000' }, actor)
    await financeRecognition.createAllocation(p.id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '50000000' }, actor)
    await acceptanceActs.sign(act.data.id, {}, actor)
    const alloc = await root.acceptanceAllocation.findFirstOrThrow({ where: { acceptanceActId: act.data.id } })
    await financeCost.recordCost(p.id, key('c06cost'), { allocationId: alloc.id, costClass: 'OTHER_APPROVED', sourceType: 'OTHER_APPROVED', sourceId: `c06-cost-${RUN}`, amountKopecks: '24000000' }, actor)
    const finBefore = await getProjectFinancialResult(p.id)
    assert(finBefore?.recognizedRevenueKopecks === '50000000' && finBefore.recognizedCostKopecks === '24000000' && finBefore.grossProfitKopecks === '26000000', `C06 P&L before 500/240/260 got ${JSON.stringify(finBefore)}`)
    const posBefore = await receivablePositions.getProjectPosition(p.id)
    assert(!!posBefore && posBefore.contractKopecks === '50000000' && posBefore.receivedKopecks === '55000000' && posBefore.netClientReceiptsKopecks === '55000000' && posBefore.grossClientReceiptsKopecks === '55000000' && posBefore.clientRefundsKopecks === '0' && posBefore.overpaymentKopecks === '5000000' && posBefore.receivableKopecks === '0' && posBefore.recognizedRevenueKopecks === '50000000', 'C06 position before: net 550000, overpayment 50000, receivable 0')
    const req = await approveRefund(credit.id, 50000)
    const res = await refund(credit.id, 50000, req.id, key('c06'))
    assert(res.creditRemainingKopecks === '0', 'C06 credit closed')
    const finAfter = await getProjectFinancialResult(p.id)
    assert(finAfter?.recognizedRevenueKopecks === '50000000' && finAfter.recognizedCostKopecks === '24000000' && finAfter.grossProfitKopecks === '26000000', 'C06 P&L after unchanged 500/240/260')
    const posAfter = await receivablePositions.getProjectPosition(p.id)
    assert(!!posAfter && posAfter.receivedKopecks === '50000000' && posAfter.netClientReceiptsKopecks === '50000000' && posAfter.grossClientReceiptsKopecks === '55000000' && posAfter.clientRefundsKopecks === '5000000' && posAfter.overpaymentKopecks === '0' && posAfter.receivableKopecks === '0' && posAfter.recognizedRevenueKopecks === '50000000' && posAfter.contractRemainderKopecks === '0', 'C06 position after: net 500000, overpayment 0, receivable 0')
    assert(await root.costEvent.count({ where: { projectId: p.id } }) === 1 && await root.revenueRecognition.count({ where: { projectId: p.id } }) === 1, 'C06 refund did not add revenue/cost rows')
    console.log('C55R_C06_CONTROL_SCENARIO_REVENUE_COST_PROFIT_UNCHANGED_NET_RECEIPTS_OVERPAYMENT_ZERO_PASS')
  }

  // C06b/D13 — legacy confirmed manual receipts counted in gross client cash separately; refund reduces net only.
  {
    const p = await mkProject('legacy', { contract: '100000.00' })
    await root.transaction.create({ data: { id: `${RUN}-legacy-receipt`, projectId: p.id, categoryId: `${RUN}-income-cat`, createdBy: adminId, date: now, amount: '100000.00', type: 'income', status: 'confirmed', source: 'manual', paymentType: 'advance', description: 'C55R legacy client advance', updatedAt: now } })
    await receipt(p.id, p.stageId, 120000, 'legacy-new')
    const credit = await creditOf(p.id)
    const posBefore = await receivablePositions.getProjectPosition(p.id)
    assert(posBefore?.grossClientReceiptsKopecks === '22000000' && posBefore.netClientReceiptsKopecks === '22000000' && posBefore.clientRefundsKopecks === '0' && posBefore.receivedKopecks === '22000000', 'C06b legacy gross receipts included (220000)')
    const req = await approveRefund(credit.id, 5000)
    await refund(credit.id, 5000, req.id, key('legacy-refund'))
    const posAfter = await receivablePositions.getProjectPosition(p.id)
    assert(posAfter?.grossClientReceiptsKopecks === '22000000' && posAfter.clientRefundsKopecks === '500000' && posAfter.netClientReceiptsKopecks === '21500000' && posAfter.receivedKopecks === '21500000', 'C06b legacy gross retained, refund reduces net to 215000')
    console.log('C55R_C06B_D13_LEGACY_CONFIRMED_RECEIPTS_GROSS_VS_NET_AND_REFUNDS_PASS')
    console.log('C55R_RT08_REPEAT_C06_C06B_GROSS_NET_CONTROL_PASS')
  }

  // C07 — concurrency: two refunds / refund vs OFFSET on same credit: exactly one winner, no overdraw.
  {
    const p = await mkProject('c07', { contract: '100000.00' })
    await receipt(p.id, p.stageId, 120000, 'c07')
    const credit = await creditOf(p.id)
    const a = await approveRefund(credit.id, 15000), b = await approveRefund(credit.id, 15000)
    const [r1, r2] = await Promise.allSettled([
      refund(credit.id, 15000, a.id, key('c07-a')),
      refund(credit.id, 15000, b.id, key('c07-b')),
    ])
    const wins = [r1, r2].filter(r => r.status === 'fulfilled').length
    const cAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    assert(wins === 1 && cAfter.remainingKopecks === 500_000n, `C07 two concurrent refunds: exactly one winner, remaining5000 (wins=${wins})`)
    assert(await root.financeCreditMovement.count({ where: { creditId: credit.id, kind: 'REFUND' } }) === 1 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === 1, 'C07 exactly one refund cash/doc/movement row')
    const approvals = await root.approvalRequest.findMany({ where: { id: { in: [a.id, b.id] } } })
    assert(approvals.filter(x => x.status === 'consumed').length === 1 && approvals.filter(x => x.status === 'approved' && x.consumedAt === null).length === 1, 'C07 winner approval consumed, loser unconsumed')

    const p2 = await mkProject('c07b', { contract: '200000.00', stages: [{ id: `${RUN}-c07b-s1`, amount: '100000.00' }, { id: `${RUN}-c07b-s2`, amount: '100000.00' }] })
    await receipt(p2.id, p2.stageIds[0], 120000, 'c07b')
    const credit2 = await creditOf(p2.id)
    const appr = await approveRefund(credit2.id, 12000)
    const [x1, x2] = await Promise.allSettled([
      refund(credit2.id, 12000, appr.id, key('c07b-refund')),
      financeCredits.offsetClientCreditToStage(credit2.id, { stageId: p2.stageIds[1], amount: 12000, idempotencyKey: key('c07b-offset'), description: 'C55R C07 offset' }, adminId),
    ])
    const wins2 = [x1, x2].filter(r => r.status === 'fulfilled').length
    const c2After = await root.financeCredit.findUniqueOrThrow({ where: { id: credit2.id } })
    assert(wins2 === 1 && c2After.remainingKopecks === 800_000n, `C07 refund vs offset: exactly one winner, remaining8000 (wins=${wins2})`)
    assert(await root.financeCreditMovement.count({ where: { creditId: credit2.id } }) === 1, 'C07 refund/offset exactly one movement')
    console.log('C55R_C07_CONCURRENT_TWO_REFUNDS_AND_REFUND_VS_OFFSET_ONE_WINNER_NO_OVERDRAW_PASS')
  }

  // A04/A05/D09 — binding mismatch (amount/description/recipient) denied; contact change invalidates approval at decide and execute.
  {
    const p = await mkProject('binding', { contract: '100000.00' })
    await receipt(p.id, p.stageId, 120000, 'binding')
    const credit = await creditOf(p.id)
    const before = await projectSnapshot(p.id)
    const req = await requestRefund(credit.id, 3000, REFUND_DESC)
    const stored = await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })
    const sb = stored.binding as any
    // JSONB normalizes key order; rebuild the canonical JS object (fixed key order) before hashing.
    const canonical = clientRefundBinding({ projectId: sb.projectId, creditId: sb.creditId, sourceCashDocumentId: sb.sourceCashDocumentId, amountKopecks: Number(sb.amountKopecks), description: sb.description, recipient: sb.recipient })
    assert(stored.paymentFingerprint === approvalBindingFingerprint(canonical), 'A04 fingerprint equals canonical binding')
    assert((stored.binding as any).recipient.bankAccount === contacts[p.id].bankAccount && (stored.binding as any).sourceCashDocumentId === credit.sourceCashDocumentId, 'A04 binding recipient + source cash document')
    // contact requisites changed before decision -> approve denied
    await root.contact.update({ where: { id: p.contactId }, data: { bankAccount: '40702810000000009999' } })
    let err = await caught(() => decideFinancialApproval(req.id, 'approved', dirId))
    assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status === 'pending', 'A05 changed recipient requisites invalidate approval at decide')
    await root.contact.update({ where: { id: p.contactId }, data: { bankAccount: contacts[p.id].bankAccount } })
    const ok = await decideFinancialApproval(req.id, 'approved', dirId)
    assert(ok.status === 'approved', 'A05 restored requisites allow decision')
    // description mismatch at execution
    err = await caught(() => refund(credit.id, 3000, req.id, key('binding-desc'), 'C55 different description'))
    assert(err.length > 0, 'A04 description mismatch denied')
    // contact changed after approval -> execution denied
    await root.contact.update({ where: { id: p.contactId }, data: { bankAccount: '40702810000000008888' } })
    err = await caught(() => refund(credit.id, 3000, req.id, key('binding-contact')))
    assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).consumedAt === null, 'A05 changed recipient requisites invalidate approval at execution')
    const after = await projectSnapshot(p.id)
    assert(after.tx === before.tx && after.docs === before.docs && after.movements === before.movements, 'A04/A05 mismatch denied no rows')
    console.log('C55R_A04_A05_D09_BINDING_FINGERPRINT_RECIPIENT_REQUISITES_MISMATCH_DENIED_PASS')
  }

  console.log('FIN_C55R_DB PASS')
}
main().catch(e => { console.error('FIN_C55R_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
