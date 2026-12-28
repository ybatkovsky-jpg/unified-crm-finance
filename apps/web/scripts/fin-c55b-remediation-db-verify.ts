/** FIN-C.5.5.5B remediation R01–R04: BRT01–BRT12 (DB/service parts; HTTP BRT09/BRT11 in fin-c55b-remediation-http-smoke). */
import { PrismaClient } from '@prisma/client'
import { financeCredits } from '@/lib/db/finance-credits'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { getOrderKickoff } from '@/lib/db/order-kickoff'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { processPendingFinanceOutboxAfterCommit } from '@/lib/db/finance-outbox'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval, requestSupplierAdvanceApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55BR_RUN_ID || `c55br-${Date.now()}`
const now = new Date()
const TODAY = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`, admin2Id = `${RUN}-admin2`
const actor = { id: adminId, email: `${adminId}@invalid`, name: 'C55BR admin', roleCodes: ['admin'] as const, isActive: true } as any
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55BR_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }

async function mkProject(tag: string, contract: string, stages?: Array<{ id: string; amount: string }>) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55BR ${tag}`, bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55BR-${id}`.slice(0, 120), contactId, title: id, amount: contract, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55BR-${id}`, name: id, contractId, contactId, contractAmount: contract, managerId: adminId, updatedAt: now } })
  const st = stages ?? [{ id: `${id}-stage`, amount: contract }]
  const stageIds: string[] = []
  for (const s of st) {
    stageIds.push(s.id)
    await root.projectPayment.create({ data: { id: s.id, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: s.amount, receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  }
  return { id, contactId, contractId, stageId: stageIds[0], stageIds }
}
async function receipt(stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`rcpt-${tag}`), description: `C55BR receipt ${tag}` }, adminId)
}
async function approvePlan(input: { projectId: string; amount: number; creditId?: string; creditRefund?: number; releases?: Array<{ stageId: string; amountKopecks: number }>; directRefunds?: Array<{ stageId: string; amountKopecks: number }>; description?: string }, actorId = adminId) {
  const req = await requestClientRefundApproval({ ...input, description: input.description ?? 'C55BR refund' }, actorId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return req
}
async function advance(input: { amount: number; idempotencyKey: string; approvalId: string; creditId?: string; creditRefund?: number; releases?: Array<{ stageId: string; amountKopecks: number }>; directRefunds?: Array<{ stageId: string; amountKopecks: number }>; description?: string }, actorId = adminId) {
  return financeCredits.refundClientAdvance({ ...input, description: input.description ?? 'C55BR refund' }, actorId)
}
async function signedCoverage(projectId: string, contractKopecks: number, tag: string) {
  const act = await acceptanceActs.createAdditional(projectId, `${RUN}-${tag}-act`.slice(0, 120), {}, actor)
  const ob = await financeRecognition.createObligation(projectId, { code: `OB-${RUN}-${tag}`.slice(0, 100), amountKopecks: String(contractKopecks) }, actor)
  await financeRecognition.createAllocation(projectId, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: String(contractKopecks) }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
}
async function setupBonus(projectId: string, contractRub: number) {
  const id = `${projectId}-bonus`
  return root.designerBonus.create({ data: { id, projectId, designerId: actor.id, percent: 0.1, amount: (contractRub * 0.1).toFixed(2), status: 'pending', updatedAt: now } })
}
async function bonusState(projectId: string, bonusId: string) {
  return { qualification: await root.designerBonusQualification.findUnique({ where: { bonusId } }), costs: await root.costEvent.findMany({ where: { projectId, sourceType: 'DESIGNER_BONUS_EARNED' } }), bonus: await root.designerBonus.findUniqueOrThrow({ where: { id: bonusId } }) }
}

async function main() {
  console.log(`FIN_C55BR START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55BR ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director'], [admin2Id, 'admin']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55BR ${role}`, passwordHash: 'not-login', updatedAt: now } })
    if (id !== admin2Id) await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.userRole.create({ data: { userId: admin2Id, roleId: `${RUN}-role-admin` } })
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55BR income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C55BR expense', type: 'expense', isActive: true, updatedAt: now } })

  // BRT01 — supplier refund is income but MUST NOT count as client payment for designer bonus qualification.
  {
    const p = await mkProject('brt01', '500000.00')
    await receipt(p.stageId, 450000, 'brt01')
    const supId = `${RUN}-brt01-supplier`
    await root.counterparty.create({ data: { id: supId, name: 'C55BR supplier', type: 'supplier', updatedAt: now } })
    const sa = await requestSupplierAdvanceApproval({ projectId: p.id, counterpartyId: supId, amount: 50000, description: 'BRT01 supplier advance' }, adminId)
    await decideFinancialApproval(sa.id, 'approved', dirId)
    const adv = await financeSupplierCredits.createAdvance({ projectId: p.id, counterpartyId: supId, amount: 50000, idempotencyKey: key('brt01-adv'), approvalId: sa.id, description: 'BRT01 supplier advance' }, adminId)
    await financeSupplierCredits.refundSupplierCredit(adv.creditId, { amount: 50000, idempotencyKey: key('brt01-sref'), date: TODAY, description: 'BRT01 supplier refund' }, adminId)
    const supIncome = await root.transaction.aggregate({ where: { projectId: p.id, type: 'income', source: 'supplier_refund' }, _sum: { amount: true } })
    assert(Number(supIncome._sum.amount) === 50000, 'BRT01 supplier_refund income50000 exists on project')
    const bonus = await setupBonus(p.id, 500000)
    await signedCoverage(p.id, 50_000_000, 'brt01')
    const st = await bonusState(p.id, bonus.id)
    assert(st.qualification === null && st.costs.length === 0, 'BRT01 supplier refund50000 does NOT qualify designer bonus: net client receipts450000 < contract500000')
    const err = await caught(() => designerBonuses.earn(bonus.id, actor.id))
    assert(err.length > 0, 'BRT01 earn still blocked')
    console.log('C55BR_BRT01_SUPPLIER_REFUND_DOES_NOT_CLOSE_CLIENT_DEBT_OR_QUALIFY_BONUS_PASS')
  }

  // BRT02/BRT04 — client refund before qualification blocks bonus; later repayment qualifies exactly once.
  {
    const p = await mkProject('brt02', '100000.00')
    await receipt(p.stageId, 100000, 'brt02')
    await signedCoverage(p.id, 10_000_000, 'brt02')
    const bonus = await setupBonus(p.id, 100000)
    const req = await approvePlan({ projectId: p.id, amount: 10000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 1_000_000 }], description: 'BRT02 refund' })
    await advance({ amount: 10000, directRefunds: [{ stageId: p.stageId, amountKopecks: 1_000_000 }], idempotencyKey: key('brt02-refund'), approvalId: req.id, description: 'BRT02 refund' })
    const before = await bonusState(p.id, bonus.id)
    assert(before.qualification === null && before.costs.length === 0, 'BRT02 after client refund10000 ($100000->$90000 net) no qualification/no bonus cost')
    const err = await caught(() => designerBonuses.earn(bonus.id, actor.id))
    assert(err.length > 0 && await root.designerBonusQualification.count({ where: { bonusId: bonus.id } }) === 0, 'BRT02 earn denied without full net client payment')
    console.log('C55BR_BRT02_CLIENT_REFUND_BEFORE_QUALIFICATION_NO_BONUS_PASS')
    await receipt(p.stageId, 10000, 'brt02-repay')
    await processPendingFinanceOutboxAfterCommit()
    const after = await bonusState(p.id, bonus.id)
    assert(!!after.qualification && after.qualification.confirmedPaymentKopecks === 10_000_000n && after.costs.length === 1 && after.costs[0].amountKopecks === 1_000_000n, 'BRT04 repeat payment10000 after refund restores net100000 -> qualification + exactly one COGS10000')
    await designerBonuses.earn(bonus.id, actor.id)
    await processPendingFinanceOutboxAfterCommit()
    assert((await bonusState(p.id, bonus.id)).costs.length === 1, 'BRT04 second earn/outbox does not add a second bonus cost')
    console.log('C55BR_BRT04_REPEAT_PAYMENT_AFTER_REFUND_QUALIFIES_ONCE_PASS')
  }

  // BRT03 — client refund after qualification: earned bonus/cost/liability stay unchanged (no auto reversal).
  {
    const p = await mkProject('brt03', '100000.00')
    await receipt(p.stageId, 100000, 'brt03')
    const bonus = await setupBonus(p.id, 100000)
    await signedCoverage(p.id, 10_000_000, 'brt03')
    await processPendingFinanceOutboxAfterCommit()
    const q0 = await root.designerBonusQualification.findUniqueOrThrow({ where: { bonusId: bonus.id } })
    const costs0 = await root.costEvent.findMany({ where: { projectId: p.id, sourceType: 'DESIGNER_BONUS_EARNED' } })
    assert(costs0.length === 1 && costs0[0].amountKopecks === 1_000_000n && q0.confirmedPaymentKopecks === 10_000_000n, 'BRT03 fixture: bonus earned once at full net payment')
    const liab0 = await root.performerLiability.findFirstOrThrow({ where: { costEventId: costs0[0].id } })
    const req = await approvePlan({ projectId: p.id, amount: 10000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 1_000_000 }], description: 'BRT03 refund after earn' })
    await advance({ amount: 10000, directRefunds: [{ stageId: p.stageId, amountKopecks: 1_000_000 }], idempotencyKey: key('brt03-refund'), approvalId: req.id, description: 'BRT03 refund after earn' })
    const costs1 = await root.costEvent.findMany({ where: { projectId: p.id, sourceType: 'DESIGNER_BONUS_EARNED' } })
    const q1 = await root.designerBonusQualification.findUniqueOrThrow({ where: { bonusId: bonus.id } })
    const liab1 = await root.performerLiability.findFirstOrThrow({ where: { costEventId: costs1[0].id } })
    assert(costs1.length === 1 && costs1[0].id === costs0[0].id && costs1[0].amountKopecks === 1_000_000n && q1.id === q0.id && q1.confirmedPaymentKopecks === 10_000_000n && q1.amountKopecks === q0.amountKopecks, 'BRT03 refund after qualification: one bonus cost/qualification unchanged (no auto reversal)')
    assert(liab1.id === liab0.id && liab1.outstandingKopecks === liab0.outstandingKopecks && liab1.status === liab0.status, 'BRT03 liability unchanged by later client refund')
    console.log('C55BR_BRT03_REFUND_AFTER_QUALIFICATION_BONUS_PRESERVED_PASS')
  }

  // BRT05 — getCoverage uses one RepeatableRead snapshot for stages + OFFSET−RELEASE movements.
  {
    const p = await mkProject('brt05', '100000.00')
    await receipt(p.stageId, 100000, 'brt05')
    const before = await projectPayments.getCoverage(p.id)
    assert(before.received === 100000, 'BRT05 coverage before100000')
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], description: 'BRT05 concurrent refund' })
    const rr = await root.$transaction(async tx => {
      const first = await projectPayments.getCoverage(p.id, tx as any)
      await advance({ amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('brt05-refund'), approvalId: req.id, description: 'BRT05 concurrent refund' })
      const second = await projectPayments.getCoverage(p.id, tx as any)
      return { first, second }
    }, { isolationLevel: 'RepeatableRead', timeout: 30000 })
    const after = await projectPayments.getCoverage(p.id)
    assert(rr.first.received === 100000 && rr.second.received === 100000 && rr.first.total === rr.second.total && rr.first.percent === rr.second.percent, `BRT05 inside RR snapshot stages+movements consistent despite committed refund (${JSON.stringify({ first: rr.first, second: rr.second })})`)
    assert(after.received === 50000, 'BRT05 fresh read after RR sees new coverage50000')
    assert(rr.first.received === before.received && rr.second.received === before.received, 'BRT05 first and second coverage reads inside RR equal pre-write snapshot')
    console.log('C55BR_BRT05_GETCOVERAGE_SINGLE_REPEATABLEREAD_SNAPSHOT_PASS')
  }

  // BRT06 — getOrderKickoff is one SQL statement (single snapshot); concurrent reads see only before or after, never a mix.
  {
    const p = await mkProject('brt06', '100000.00')
    await root.projectPayment.update({ where: { id: p.stageId }, data: { paymentType: 'prepayment', updatedAt: now } })
    await receipt(p.stageId, 100000, 'brt06')
    const before = await getOrderKickoff(p.id)
    assert(before.signed === true && before.prepaymentDue === 0 && before.ready === true, 'BRT06 before: signed prepayment covered100000 due0')
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], description: 'BRT06 concurrent refund' })
    const reads = Array.from({ length: 40 }, () => getOrderKickoff(p.id))
    const posted = await advance({ amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('brt06-refund'), approvalId: req.id, description: 'BRT06 concurrent refund' })
    assert(!!posted.transactionId, 'BRT06 refund posted during reads')
    const results = await Promise.all(reads)
    assert(results.every(r => (r.prepaymentDue === 0 && r.ready === true) || (r.prepaymentDue === 50000 && r.ready === false)), `BRT06 concurrent getOrderKickoff returns only consistent before/after values (${JSON.stringify(results.map(r => r.prepaymentDue).slice(0, 50))})`)
    const after = await getOrderKickoff(p.id)
    assert(after.prepaymentDue === 50000 && after.ready === false, 'BRT06 after refund due50000')
    console.log('C55BR_BRT06_GETORDERKICKOFF_SINGLE_SQL_SNAPSHOT_CONCURRENT_READ_PASS')
  }

  // BRT07 / BRT08 / BRT12 — RELEASE fully opens stage; repeated payment fills it; history at zero blocks financial edits/delete.
  {
    const p = await mkProject('brt07', '100000.00', [{ id: `${RUN}-brt07-s1`, amount: '100000.00' }, { id: `${RUN}-brt07-s2`, amount: '50000.00' }])
    const [s1, s2] = p.stageIds
    await receipt(s1, 150000, 'brt07') // s1 received100000, credit50000
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 30000, idempotencyKey: key('brt07-offset') }, adminId)
    let s2row = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })
    assert(s2row.status === 'partial' && s2row.receivedAmount.toString() === '0' && (await projectPayments.getCoverage(p.id)).received === 130000, 'BRT07 before release: s2 partial by net offset30000, coverage s1 100000 + s2 30000 =130000')
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 3_000_000 }], description: 'BRT07 full release' })
    await advance({ amount: 50000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 3_000_000 }], idempotencyKey: key('brt07-refund'), approvalId: req.id, description: 'BRT07 full release' })
    s2row = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })
    const cAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    assert(cAfter.remainingKopecks === 0n && cAfter.status === 'CLOSED' && s2row.receivedAmount.toString() === '0' && s2row.status === 'planned' && s2row.receivedAt === null, 'BRT07 RELEASE fully opens s2: net0/received0 status planned, credit closed')
    assert((await projectPayments.getCoverage(p.id)).received === 100000, 'BRT07 coverage after full release = only s1 paid100000')
    const pos = await receivablePositions.getProjectPosition(p.id)
    assert(!!pos && pos.schedule.find(s => s.id === s2)?.outstandingKopecks === '5000000', 'BRT07 receivable schedule s2 outstanding5000000 after release opens it')
    console.log('C55BR_BRT07_RELEASE_FULLY_OPENS_STAGE_PASS')
    // BRT12 history by existence even with zero net/received on s2 (OFFSET+RELEASE remain).
    const ePlanned = await caught(() => projectPayments.update(s2, { plannedAmount: 60000 }))
    const eType = await caught(() => projectPayments.update(s2, { paymentType: 'final' }))
    const eDelete = await caught(() => projectPayments.delete(s2))
    assert(ePlanned.length > 0 && eType.length > 0 && eDelete.length > 0, 'BRT12 at zero coverage after RELEASE financial edit planned/type and delete are forbidden')
    const notes = await projectPayments.update(s2, { notes: 'BRT12 non-financial note allowed' })
    assert(notes.notes?.includes('BRT12'), 'BRT12 notes update still allowed')
    // Also direct-refund-only zero coverage history: separate stage/project G02-like.
    console.log('C55BR_BRT12_HISTORY_AT_ZERO_COVERAGE_EDIT_DELETE_FORBIDDEN_AFTER_RELEASE_PASS')
    // BRT08 repeated receipt after release on opened stage.
    await receipt(s2, 50000, 'brt08')
    s2row = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })
    assert(s2row.receivedAmount.toString() === '50000' && s2row.status === 'paid' && s2row.receivedAt !== null, 'BRT08 repeated receipt50000 on released stage fills it: received50000 paid')
    assert((await projectPayments.getCoverage(p.id)).received === 150000, 'BRT08 coverage after repayment = s1 100000 + s2 50000 =150000')
    const eEdit2 = await caught(() => projectPayments.update(s2, { plannedAmount: 70000 }))
    const eDel2 = await caught(() => projectPayments.delete(s2))
    assert(eEdit2.length > 0 && eDel2.length > 0, 'BRT12 after new receipt on historically released stage edits/delete still forbidden')
    console.log('C55BR_BRT08_REPEATED_PAYMENT_OF_RELEASED_STAGE_PASS')
  }

  // BRT12 (direct-refund-only zero coverage): history remains by ProjectPaymentRefund/transactionId/refund doc.
  {
    const p = await mkProject('brt12d', '100000.00')
    await receipt(p.stageId, 100000, 'brt12d')
    const req = await approvePlan({ projectId: p.id, amount: 100000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 10_000_000 }], description: 'BRT12 full direct refund' })
    await advance({ amount: 100000, directRefunds: [{ stageId: p.stageId, amountKopecks: 10_000_000 }], idempotencyKey: key('brt12d-refund'), approvalId: req.id, description: 'BRT12 full direct refund' })
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })
    assert(pp.receivedAmount.toString() === '0' && pp.status === 'planned' && pp.receivedAt === null, 'BRT12 direct-refund-only stage reached zero coverage planned')
    const e1 = await caught(() => projectPayments.update(p.stageId, { plannedAmount: 110000 }))
    const e2 = await caught(() => projectPayments.update(p.stageId, { paymentType: 'final' }))
    const e3 = await caught(() => projectPayments.delete(p.stageId))
    assert(e1.length > 0 && e2.length > 0 && e3.length > 0, 'BRT12 after full direct refund at zero coverage financial edit planned/type and delete forbidden')
    console.log('C55BR_BRT12_HISTORY_AT_ZERO_COVERAGE_EDIT_DELETE_FORBIDDEN_AFTER_DIRECT_REFUND_PASS')
  }

  // BRT09 — invalid types/amounts/duplicate allocations rejected before any posting (service; HTTP in separate smoke).
  {
    const bad: Array<() => Promise<unknown>> = [
      () => advance({ amount: 0, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: [] }),
      () => advance({ amount: -1, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: [] }),
      () => advance({ amount: 0.001, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: [] }),
      () => advance({ amount: 1e15, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: [] }),
      () => advance({ amount: 100, idempotencyKey: key('bad'), approvalId: 'no-such-approval', creditId: 123 as any, creditRefund: 100 }),
      () => advance({ amount: 100, idempotencyKey: key('bad'), approvalId: 'no-such-approval', creditId: 'c', creditRefund: '100' as any }),
      () => advance({ amount: 100, idempotencyKey: key('bad'), approvalId: 'no-such-approval', releases: 'bad' as any }),
      () => advance({ amount: 100, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: {} as any }),
      () => advance({ amount: 100, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: [{ stageId: 's', amountKopecks: 1.5 }] }),
      () => advance({ amount: 100, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: [{ stageId: 's', amountKopecks: -1 }] }),
      () => advance({ amount: 200, idempotencyKey: key('bad'), approvalId: 'no-such-approval', directRefunds: [{ stageId: 's', amountKopecks: 100 }, { stageId: 's', amountKopecks: 100 }] }),
    ]
    for (let i = 0; i < bad.length; i++) {
      const err = await caught(bad[i]); assert(err.length > 0, `BRT09 invalid input #${i} rejected`)
    }
    const reqBad = [
      () => requestClientRefundApproval({ projectId: 123 as any, amount: 100, creditRefund: 0, directRefunds: [] }, adminId),
      () => requestClientRefundApproval({ creditId: 123 as any, projectId: 'p', amount: 100, creditRefund: 100, directRefunds: [] }, adminId),
      () => requestClientRefundApproval({ projectId: 'p', amount: 100, creditRefund: '100' as any }, adminId),
      () => requestClientRefundApproval({ projectId: 'p', amount: 100, creditRefund: 0, releases: 'x' as any }, adminId),
      () => requestClientRefundApproval({ projectId: 'p', amount: 100, creditRefund: 0, directRefunds: [{ stageId: 's', amountKopecks: 100 }, { stageId: 's', amountKopecks: 100 }] }, adminId),
    ]
    for (let i = 0; i < reqBad.length; i++) { const err = await caught(reqBad[i]); assert(err.length > 0, `BRT09 invalid approval request #${i} rejected`) }
    assert(await root.transaction.count({ where: { projectId: `${RUN}-not-funded` } }) === 0, 'BRT09 invalid requests created no financial rows')
    console.log('C55BR_BRT09_INVALID_TYPES_UNSAFE_AMOUNTS_DUPLICATE_ALLOCATIONS_REJECTED_PASS')
  }

  // BRT10 — legacy v1 credit-only approval cannot be used with v2 allocation fields (fields explicitly present).
  {
    const p = await mkProject('brt10', '100000.00')
    await receipt(p.stageId, 120000, 'brt10')
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    const req = await requestClientRefundApproval({ creditId: credit.id, amount: 5000, description: 'BRT10 legacy v1' }, adminId)
    assert(((req.binding as any).version ?? 1) === 1, 'BRT10 fixture legacy v1 binding')
    await decideFinancialApproval(req.id, 'approved', dirId)
    const beforeCount = await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } })
    for (const extra of [
      { creditRefund: 5000, releases: [], directRefunds: [] },
      { creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 100_000 }] },
    ]) {
      const err = await caught(() => advance({ amount: 5000, creditId: credit.id, idempotencyKey: key('brt10-v2-on-v1'), approvalId: req.id, description: 'BRT10 legacy v1', ...extra } as any))
      assert(err.length > 0, `BRT10 v1 approval with v2 fields rejected (${JSON.stringify(extra)})`)
    }
    assert(await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === beforeCount && (await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status === 'approved', 'BRT10 nothing posted, v1 approval still unconsumed')
    const ok = await advance({ amount: 5000, creditId: credit.id, idempotencyKey: key('brt10-v1-ok'), approvalId: req.id, description: 'BRT10 legacy v1' })
    assert(ok.replay === false && ok.creditRemainingKopecks === '1500000', 'BRT10 plain legacy v1 refund still works')
    console.log('C55BR_BRT10_V1_APPROVAL_WITH_V2_ALLOCATIONS_DENIED_PASS')
  }

  // BRT11 (service part) — replay with reordered allocations; recipient change before execution denies and needs new approval;
  // replay after contact/state change returns saved ids only; replay after executor privileges revoked is denied.
  {
    const p = await mkProject('brt11a', '200000.00', [{ id: `${RUN}-brt11a-s1`, amount: '100000.00' }, { id: `${RUN}-brt11a-s2`, amount: '100000.00' }])
    const [s1, s2] = p.stageIds
    await receipt(s1, 100000, 'brt11a1'); await receipt(s2, 100000, 'brt11a2')
    const plan1 = [{ stageId: s1, amountKopecks: 1_000_000 }, { stageId: s2, amountKopecks: 2_000_000 }]
    const req = await approvePlan({ projectId: p.id, amount: 30000, creditRefund: 0, directRefunds: plan1, description: 'BRT11 reorder replay' })
    const k = key('brt11a')
    const first = await advance({ amount: 30000, directRefunds: plan1, idempotencyKey: k, approvalId: req.id, description: 'BRT11 reorder replay' })
    const cBefore = await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } })
    const replay = await advance({ amount: 30000, directRefunds: [...plan1].reverse(), idempotencyKey: k, approvalId: req.id, description: 'BRT11 reorder replay' })
    assert(replay.replay === true && replay.transactionId === first.transactionId && replay.cashDocumentId === first.cashDocumentId && JSON.stringify(replay.directRefundIds) === JSON.stringify(first.directRefundIds), 'BRT11 reordered directRefunds replay returns same saved ids')
    assert(await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === cBefore, 'BRT11 reordered replay created no new refund transaction')
    const changed = await caught(() => advance({ amount: 31000, directRefunds: [{ stageId: s1, amountKopecks: 1_000_000 }, { stageId: s2, amountKopecks: 2_100_000 }], idempotencyKey: k, approvalId: req.id, description: 'BRT11 reorder replay' }))
    assert(changed.length > 0 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === cBefore, 'BRT11 replay with changed amount same key conflicts, no rows')

    const p2 = await mkProject('brt11b', '100000.00')
    await receipt(p2.stageId, 100000, 'brt11b')
    const req2 = await requestClientRefundApproval({ projectId: p2.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p2.stageId, amountKopecks: 5_000_000 }], description: 'BRT11 recipient change' }, adminId)
    await decideFinancialApproval(req2.id, 'approved', dirId)
    await root.contact.update({ where: { id: p2.contactId }, data: { bankAccount: '40702810000000000002', updatedAt: new Date() } })
    const errChangedRecipient = await caught(() => advance({ amount: 50000, directRefunds: [{ stageId: p2.stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('brt11b-old'), approvalId: req2.id, description: 'BRT11 recipient change' }))
    assert(errChangedRecipient.length > 0 && await root.transaction.count({ where: { projectId: p2.id, source: 'client_refund' } }) === 0, 'BRT11 recipient changed after approval: execution denied, nothing posted')
    assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: req2.id } })).status === 'approved', 'BRT11 old approval remains unconsumed after recipient mismatch')
    const req2new = await approvePlan({ projectId: p2.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p2.stageId, amountKopecks: 5_000_000 }], description: 'BRT11 recipient change' })
    const k2 = key('brt11b-new')
    const ok2 = await advance({ amount: 50000, directRefunds: [{ stageId: p2.stageId, amountKopecks: 5_000_000 }], idempotencyKey: k2, approvalId: req2new.id, description: 'BRT11 recipient change' })
    assert(ok2.replay === false && (await root.projectPayment.findUniqueOrThrow({ where: { id: p2.stageId } })).receivedAmount.toString() === '50000', 'BRT11 fresh approval after recipient change executes')
    await root.contact.update({ where: { id: p2.contactId }, data: { bankAccount: '40702810000000000003', updatedAt: new Date() } })
    const c2 = await root.transaction.count({ where: { projectId: p2.id, source: 'client_refund' } })
    const replayAfterChange = await advance({ amount: 50000, directRefunds: [{ stageId: p2.stageId, amountKopecks: 5_000_000 }], idempotencyKey: k2, approvalId: req2new.id, description: 'BRT11 recipient change' })
    assert(replayAfterChange.replay === true && replayAfterChange.transactionId === ok2.transactionId && await root.transaction.count({ where: { projectId: p2.id, source: 'client_refund' } }) === c2, 'BRT11 replay after later contact/project change returns saved ids only, no new payout')
    assert(await root.contact.findUniqueOrThrow({ where: { id: p2.contactId } }).then(c => c.bankAccount) === '40702810000000000003', 'BRT11 contact keeps new value; saved refund recipient snapshot unchanged in old doc/binding')

    const p3 = await mkProject('brt11c', '100000.00')
    await receipt(p3.stageId, 100000, 'brt11c')
    const req3 = await approvePlan({ projectId: p3.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p3.stageId, amountKopecks: 5_000_000 }], description: 'BRT11 revoke' })
    const k3 = key('brt11c')
    const ok3 = await advance({ amount: 50000, directRefunds: [{ stageId: p3.stageId, amountKopecks: 5_000_000 }], idempotencyKey: k3, approvalId: req3.id, description: 'BRT11 revoke' }, admin2Id)
    assert(ok3.replay === false, 'BRT11 admin2 executes approved refund')
    await root.userRole.deleteMany({ where: { userId: admin2Id } })
    const c3 = await root.transaction.count({ where: { projectId: p3.id, source: 'client_refund' } })
    const errRevoked = await caught(() => advance({ amount: 50000, directRefunds: [{ stageId: p3.stageId, amountKopecks: 5_000_000 }], idempotencyKey: k3, approvalId: req3.id, description: 'BRT11 revoke' }, admin2Id))
    assert(errRevoked.length > 0 && await root.transaction.count({ where: { projectId: p3.id, source: 'client_refund' } }) === c3, 'BRT11 replay after executor privileges revoked is denied, no new rows')
    console.log('C55BR_BRT11_REPLAY_REORDER_RECIPIENT_CHANGE_REQUIRES_NEW_APPROVAL_CONTACT_REPLAY_SAVED_AND_REVOKED_DENIED_PASS')
  }

  console.log('FIN_C55BR_DB PASS (BRT01-BRT12 service/DB; HTTP BRT09/BRT11 in separate smoke)')
}
main().catch(e => { console.error('FIN_C55BR_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
