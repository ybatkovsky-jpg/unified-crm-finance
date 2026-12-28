/** FIN-C.2 debt/liability consistency verification on a disposable real PostgreSQL DB. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { projectPayments } from '@/lib/db/project-payments'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { settlePerformerLiability } from '@/lib/db/finance-liability'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { debts } from '@/lib/db/debts'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.C2_RUN_ID || `c2-${Date.now()}`
const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'C2 verify', roleCodes: ['admin'], isActive: true }
let seq = 0
const key = (tag: string) => `${RUN}-${tag}-${String(++seq).padStart(4, '0')}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C2_ASSERT: ${m}`) }

async function draftProject(tag: string, amountKopecks: string) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`, rub = (Number(amountKopecks) / 100).toFixed(2)
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C2 ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C2-${id}`, contactId, title: `C2 ${tag}`, amount: rub, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C2-${id}`, name: `C2 ${tag}`, contractId, contactId, contractAmount: rub, managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(id, {}, actor)
  const ob = await financeRecognition.createObligation(id, { code: `OB-${tag}-${RUN}`, amountKopecks }, actor)
  const al = await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks }, actor)
  return { id, actId: act.data.id, allocationId: al.id }
}
async function signedConfiguredBonus(tag: string) {
  const p = await draftProject(tag, '50000000')
  await acceptanceActs.sign(p.actId, {}, actor)
  const bonusId = `${p.id}-bonus`, stage = `${p.id}-stage`
  await root.designerBonus.create({ data: { id: bonusId, projectId: p.id, designerId: actor.id, percent: 0.05, amount: '25000.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: stage, projectId: p.id, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '500000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return { ...p, bonusId, stage }
}
async function earnBonus(p: Awaited<ReturnType<typeof signedConfiguredBonus>>) {
  await projectPayments.recordPayment(p.stage, { amount: 500000, paymentMethod: 'bank', description: `C2 earn ${p.id}` }, actor.id)
  await processPendingFinanceOutbox()
  const liability = await root.performerLiability.findFirstOrThrow({ where: { costEvent: { projectId: p.id, sourceType: 'DESIGNER_BONUS_EARNED' } } })
  return liability
}
async function designerDebtAmount(projectId: string) {
  const d = await debts.getSummary()
  return (d.payables as any[]).filter(p => p.projectName?.includes(projectId)).reduce((s, p) => s + Math.round(Number(p.amount) * 100), 0) / 100
}

async function main() {
  console.log(`FIN_C2_DB START run=${RUN}`)
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin C2', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C2 income', type: 'income', updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-payout-cat`, name: 'C2 performer payout', type: 'expense', updatedAt: now } })
  await root.setting.create({ data: { id: `${RUN}-payout-setting`, key: 'finance.performerPayoutCategoryId', value: `${RUN}-payout-cat` } })

  const p1 = await signedConfiguredBonus('c2-t01-t08')
  // T01: configured pending bonus is not debt before qualification/earning.
  assert(await root.performerLiability.count({ where: { costEvent: { projectId: p1.id } } }) === 0, 'T01 no earned liability before payment')
  assert(await designerDebtAmount(p1.id) === 0, `T01 unearned pending bonus not designer debt (got ${await designerDebtAmount(p1.id)})`)
  console.log('C2_T01_UNEARNED_BONUS_DEBT_ZERO_PASS')

  const liab1 = await earnBonus(p1)
  const resultBefore = await getProjectFinancialResult(p1.id)
  assert(liab1.status === 'OPEN' && liab1.outstandingKopecks === 2_500_000n, 'T02 earned liability OPEN2500000')
  const debt2 = await debts.getSummary()
  const row2 = (debt2.payables as any[]).find(p => p.refId === liab1.id)
  assert(!!row2 && Math.round(Number(row2.amount) * 100) === 2_500_000 && await designerDebtAmount(p1.id) === 25000, 'T02 earned bonus debt25000 from liability id')
  console.log('C2_T02_EARNED_BONUS_DEBT_25000_PASS')

  const partial = await settlePerformerLiability(liab1.id, key('C2-partial'), { amountKopecks: '1000000' }, actor)
  assert(!partial.replayed && partial.data.status === 'PARTIAL' && partial.data.outstandingKopecks === '1500000', 'T03 partial payout leaves15000')
  assert(await designerDebtAmount(p1.id) === 15000, `T03 debt after partial is15000 (got ${await designerDebtAmount(p1.id)})`)
  console.log('C2_T03_PARTIAL_PAYOUT_DEBT_15000_PASS')

  const settleLedgerBefore = await root.performerLiabilityLedger.count({ where: { liabilityId: liab1.id, kind: 'SETTLE' } })
  const final = await settlePerformerLiability(liab1.id, key('C2-final'), { amountKopecks: '1500000' }, actor)
  const liabAfter = await root.performerLiability.findUniqueOrThrow({ where: { id: liab1.id } })
  const bonusAfter = await root.designerBonus.findUniqueOrThrow({ where: { id: p1.bonusId } })
  assert(!final.replayed && liabAfter.status === 'SETTLED' && liabAfter.outstandingKopecks === 0n && bonusAfter.status === 'paid' && !!bonusAfter.paidAt, 'T04 final generic payout settles liability and atomically derives bonus paid')
  assert(await designerDebtAmount(p1.id) === 0, 'T04 settled bonus debt zero')
  console.log('C2_T04_FINAL_PAYOUT_DEBT_ZERO_STATUS_SYNC_PASS')

  const countsBefore = { commands: await root.financialCommand.count({ where: { projectId: p1.id } }), ledger: await root.performerLiabilityLedger.count({ where: { liabilityId: liab1.id } }), costs: await root.costEvent.count({ where: { projectId: p1.id } }), transactions: await root.transaction.count({ where: { projectId: p1.id } }) }
  const paidAgain = await designerBonuses.markPaid(p1.bonusId, false, actor.id)
  const countsAfter = { commands: await root.financialCommand.count({ where: { projectId: p1.id } }), ledger: await root.performerLiabilityLedger.count({ where: { liabilityId: liab1.id } }), costs: await root.costEvent.count({ where: { projectId: p1.id } }), transactions: await root.transaction.count({ where: { projectId: p1.id } }) }
  assert(paidAgain.status === 'paid' && JSON.stringify(countsAfter) === JSON.stringify(countsBefore) && countsAfter.ledger === 3 && settleLedgerBefore === 1 && liabAfter.outstandingKopecks === 0n, `T05 markPaid after full generic settlement makes no extra payout/cost/command/cash row ${JSON.stringify({ countsBefore, countsAfter, settleLedgerBefore })}`)
  console.log('C2_T05_MARKPAID_AFTER_GENERIC_FULL_NO_DUPLICATE_PAYOUT_PASS')

  const resultAfter = await getProjectFinancialResult(p1.id)
  assert(JSON.stringify(resultAfter) === JSON.stringify(resultBefore) && resultAfter?.recognizedCostKopecks === '2500000' && resultAfter.wipKopecks === '0' && await root.costEvent.count({ where: { projectId: p1.id, sourceType: 'DESIGNER_BONUS_EARNED' } }) === 1, 'T08 payout does not change cost/gross/WIP or create a second CostEvent')
  console.log('C2_T08_PAYOUT_DOES_NOT_CHANGE_COST_GROSS_WIP_PASS')

  // T06: concurrent generic partial settlement and markPaid use one locked project/liability path.
  const p2 = await signedConfiguredBonus('c2-t06-race')
  const liab2 = await earnBonus(p2)
  const race = await Promise.allSettled([
    settlePerformerLiability(liab2.id, key('C2-race-partial'), { amountKopecks: '1500000' }, actor),
    designerBonuses.markPaid(p2.bonusId, false, actor.id),
  ])
  const l2 = await root.performerLiability.findUniqueOrThrow({ where: { id: liab2.id } })
  const rows2 = await root.performerLiabilityLedger.findMany({ where: { liabilityId: liab2.id } })
  const settled2 = rows2.filter(r => r.kind === 'SETTLE').reduce((s, r) => s + (-r.amountKopecks), 0n)
  const accrued2 = rows2.filter(r => r.kind === 'ACCRUE').reduce((s, r) => s + r.amountKopecks, 0n)
  const b2status = await root.designerBonus.findUniqueOrThrow({ where: { id: p2.bonusId } })
  assert(race[0].status === 'fulfilled' || race[1].status === 'fulfilled', 'T06 at least one concurrent payout path fulfilled')
  const settleCount2 = rows2.filter(r => r.kind === 'SETTLE').length
  assert(l2.outstandingKopecks === 0n && l2.status === 'SETTLED' && settled2 === accrued2 && settled2 === 2_500_000n && settleCount2 >= 1 && settleCount2 <= 2 && b2status.status === 'paid' && await designerDebtAmount(p2.id) === 0, `T06 concurrent markPaid+generic never exceeds obligation, total paid=accrued25000, debt0, status paid (outcomes=${race.map(r => r.status).join('/')}, settleRows=${settleCount2})`)
  console.log(`C2_T06_CONCURRENT_MARKPAID_GENERIC_NO_OVERPAY_PASS outcomes=${race.map(r => r.status).join('/')}`)

  // T07 repeat idempotency + changed payload + closed period preserve rows.
  const p3 = await signedConfiguredBonus('c2-t07-guards')
  const liab3 = await earnBonus(p3)
  const firstKey = key('C2-repeat'), firstInput = { amountKopecks: '1000000' }
  const first = await settlePerformerLiability(liab3.id, firstKey, firstInput, actor)
  const beforeRepeat = await root.performerLiabilityLedger.count({ where: { liabilityId: liab3.id } })
  const replay = await settlePerformerLiability(liab3.id, firstKey, firstInput, actor)
  assert(!first.replayed && replay.replayed && (await root.performerLiabilityLedger.count({ where: { liabilityId: liab3.id } })) === beforeRepeat, 'T07 same command replay returns stored result without new ledger')
  let changedErr = ''
  try { await settlePerformerLiability(liab3.id, firstKey, { amountKopecks: '1000001' }, actor) } catch (e: any) { changedErr = String(e?.message || e) }
  assert(changedErr.includes('другим содержимым') && (await root.performerLiabilityLedger.count({ where: { liabilityId: liab3.id } })) === beforeRepeat && await root.performerLiability.findUniqueOrThrow({ where: { id: liab3.id } }).then(l => l.outstandingKopecks) === 1_500_000n, 'T07 changed replay payload rejected without new ledger/outstanding change')
  const period = vladivostokBusinessPeriod(now).periodKey
  const closed = await periodCloses.close({ period, note: 'C2 T07 closed-period settlement guard' }, actor.id)
  const beforeClosed = { ledger: await root.performerLiabilityLedger.count({ where: { liabilityId: liab3.id } }), commands: await root.financialCommand.count({ where: { projectId: p3.id } }) }
  let closedErr = ''
  try { await settlePerformerLiability(liab3.id, key('C2-closed'), { amountKopecks: '500000' }, actor) } catch (e: any) { closedErr = String(e?.message || e) }
  await periodCloses.reopen(closed.period.id, { reason: 'C2 T07 reopen after guard' }, actor.id)
  const l3 = await root.performerLiability.findUniqueOrThrow({ where: { id: liab3.id } })
  assert((closedErr.includes('период') && closedErr.toLowerCase().includes('закрыт')) || closedErr.includes('CRM_PERIOD_CLOSED'), `T07 closed-period payout rejected domain/DB error (${closedErr.slice(0, 180)})`)
  assert(await root.performerLiabilityLedger.count({ where: { liabilityId: liab3.id } }) === beforeClosed.ledger && await root.financialCommand.count({ where: { projectId: p3.id } }) === beforeClosed.commands && l3.outstandingKopecks === 1_500_000n, 'T07 closed-period payout leaves ledger/command/outstanding unchanged')
  console.log('C2_T07_REPEAT_CHANGED_CLOSED_PERIOD_NO_EXTRA_ROWS_PASS')

  // T09: legacy inconsistent bonus status must not drive debt; only liability outstanding does.
  // Simulate an old row whose DesignerBonus.status was left pending even though ledger is settled.
  const p4 = await signedConfiguredBonus('c2-t09-legacy')
  const liab4 = await earnBonus(p4)
  await settlePerformerLiability(liab4.id, key('C2-t09-settle'), { amountKopecks: '2500000' }, actor)
  // Simulate a historical row written before C.2: DB guard forbids this through normal DML,
  // so a disposable-test superuser temporarily disables USER triggers only for fixture setup.
  await root.$executeRawUnsafe(`ALTER TABLE "DesignerBonus" DISABLE TRIGGER USER`)
  try { await root.$executeRawUnsafe(`UPDATE "DesignerBonus" SET "status"='pending', "paidAt"=NULL WHERE id='${p4.bonusId}'`) } finally { await root.$executeRawUnsafe(`ALTER TABLE "DesignerBonus" ENABLE TRIGGER USER`) }
  const legacyBonus = await root.designerBonus.findUniqueOrThrow({ where: { id: p4.bonusId } })
  const legacyDebt = await designerDebtAmount(p4.id)
  assert(legacyDebt === 0 && legacyBonus.status === 'pending' && await root.performerLiability.findUniqueOrThrow({ where: { id: liab4.id } }).then(l => l.status) === 'SETTLED', `T09 legacy pending DesignerBonus with SETTLED liability contributes zero debt (status=${legacyBonus.status})`)
  console.log('C2_T09_HISTORICAL_INCONSISTENT_STATUS_DOES_NOT_DISTORT_DEBT_PASS')

  console.log('FIN_C2_DB PASS')
}
main().catch(e => { console.error('FIN_C2_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
