/** FIN-C.3 linked performer payout cash verification on disposable real PostgreSQL. */
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { projectPayments } from '@/lib/db/project-payments'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { settlePerformerLiability, FinanceForbiddenError } from '@/lib/db/finance-liability'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { periodCloses } from '@/lib/db/period-closes'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.C3_RUN_ID || `c3-${Date.now()}`
const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'C3 verify', roleCodes: ['admin'], isActive: true }
const PAYOUT_CAT = `${RUN}-payout-cat`
let seq = 0
const key = (tag: string) => `${RUN}-${tag}-${String(++seq).padStart(4, '0')}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C3_ASSERT: ${m}`) }
function er(e: any) { return String(e?.message || e).replace(/\s+/g, ' ').slice(0, 700) }
async function bonusProject(tag: string) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C3 ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C3-${id}`, contactId, title: `C3 ${tag}`, amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C3-${id}`, name: `C3 ${tag}`, contractId, contactId, contractAmount: '500000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(id, {}, actor)
  const ob = await financeRecognition.createObligation(id, { code: `OB-${tag}-${RUN}`, amountKopecks: '50000000' }, actor)
  const al = await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '50000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  const bonusId = `${id}-bonus`, stage = `${id}-stage`
  await root.designerBonus.create({ data: { id: bonusId, projectId: id, designerId: actor.id, percent: 0.05, amount: '25000.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: stage, projectId: id, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '500000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stage, { amount: 500000, paymentMethod: 'bank', description: `C3 earn ${id}` }, actor.id)
  await processPendingFinanceOutbox()
  const liability = await root.performerLiability.findFirstOrThrow({ where: { costEvent: { projectId: id, sourceType: 'DESIGNER_BONUS_EARNED' } } })
  assert(liability.status === 'OPEN' && liability.outstandingKopecks === 2_500_000n, `${tag} fixture earned OPEN25k`)
  return { id, actId: act.data.id, allocationId: al.id, bonusId, liability }
}
async function counts(projectId: string, liabilityId: string) {
  return {
    tx: await root.transaction.count({ where: { projectId, source: 'performer_payout' } }),
    ledger: await root.performerLiabilityLedger.count({ where: { liabilityId } }),
    commands: await root.financialCommand.count({ where: { projectId } }),
    costs: await root.costEvent.count({ where: { projectId } }),
  }
}

async function main() {
  console.log(`FIN_C3_DB START run=${RUN}`)
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin C3', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C3 income', type: 'income', updatedAt: now } })
  await root.category.create({ data: { id: PAYOUT_CAT, name: 'C3 performer payout', type: 'expense', updatedAt: now } })
  await root.setting.create({ data: { id: `${RUN}-payout-setting`, key: 'finance.performerPayoutCategoryId', value: PAYOUT_CAT } })

  // T01/T02/T13: accrual25k, first generic part10k, final markPaid15k. Two cash rows, one accrued cost.
  const p1 = await bonusProject('control')
  const finBefore = await getProjectFinancialResult(p1.id)
  const first = await settlePerformerLiability(p1.liability.id, key('C3-first'), { amountKopecks: '1000000', payoutEventId: 'bank-payout-1' }, actor)
  assert(!first.replayed && first.data.outstandingKopecks === '1500000' && typeof first.data.cashTransactionId === 'string', 'T01 first payout returns cash link and leaves15k')
  const led1 = await root.performerLiabilityLedger.findFirstOrThrow({ where: { liabilityId: p1.liability.id, kind: 'SETTLE' } })
  const tx1 = await root.transaction.findUniqueOrThrow({ where: { id: led1.cashTransactionId! } })
  assert(tx1.id === first.data.cashTransactionId && tx1.type === 'expense' && tx1.status === 'confirmed' && tx1.source === 'performer_payout' && tx1.projectId === p1.id && tx1.categoryId === PAYOUT_CAT && tx1.amount.toString() === '10000' && tx1.externalId === led1.commandKey && tx1.invoiceId === null, 'T01 one confirmed expense Transaction matches SETTLE link/command/project/category/amount')
  console.log('C3_T01_PARTIAL_PAYOUT_CREATES_ONE_LINKED_CASH_LEDGER_COMMAND_PASS')

  const paid = await designerBonuses.markPaid(p1.bonusId, false, actor.id)
  assert(paid.status === 'paid' && !!paid.paidAt, 'T02 final markPaid pays remaining and sets bonus paid')
  const rows2 = await root.performerLiabilityLedger.findMany({ where: { liabilityId: p1.liability.id, kind: 'SETTLE' }, orderBy: { createdAt: 'asc' } })
  assert(rows2.length === 2 && rows2.every(r => !!r.cashTransactionId) && new Set(rows2.map(r => r.cashTransactionId)).size === 2, 'T02 exactly two distinct cash links for two payouts')
  const txs2 = await root.transaction.findMany({ where: { projectId: p1.id, source: 'performer_payout' } })
  assert(txs2.length === 2 && txs2.map(t => Number(t.amount)).sort((a, b) => a - b).join(',') === '10000,15000' && txs2.reduce((s, t) => s + Math.round(Number(t.amount) * 100), 0) === 2_500_000, 'T02 cash rows10k+15k total25k')
  const liab1 = await root.performerLiability.findUniqueOrThrow({ where: { id: p1.liability.id } })
  assert(liab1.status === 'SETTLED' && liab1.outstandingKopecks === 0n, 'T02 liability fully settled debt0')
  const c1 = await counts(p1.id, p1.liability.id)
  assert(c1.tx === 2 && c1.costs === 1, 'T13 cash report has two payout rows total25k while only one accrual CostEvent exists')
  const finAfter = await getProjectFinancialResult(p1.id)
  assert(JSON.stringify(finAfter) === JSON.stringify(finBefore) && finAfter?.recognizedCostKopecks === '2500000' && finAfter.grossProfitKopecks === '47500000' && finAfter.wipKopecks === '0', 'T13 accrued profit/COGS/WIP unchanged by two cash payouts; cost25k not double')
  console.log('C3_T02_FINAL_MARKPAID_SECOND_CASH_LINK_PAID_DEBT_ZERO_PASS')
  console.log('C3_T13_CASH_REPORT_TWO_PAYOUTS_ONE_ACCRUAL_PROFIT_UNCHANGED_PASS')

  // T03 same-key replay same tx, changed payload conflict.
  const p3 = await bonusProject('replay')
  const k3 = key('C3-replay'), in3 = { amountKopecks: '1000000' }
  const a3 = await settlePerformerLiability(p3.liability.id, k3, in3, actor)
  const c3before = await counts(p3.id, p3.liability.id)
  const b3 = await settlePerformerLiability(p3.liability.id, k3, in3, actor)
  assert(a3.data.cashTransactionId === b3.data.cashTransactionId && b3.replayed && JSON.stringify(await counts(p3.id, p3.liability.id)) === JSON.stringify(c3before), 'T03 same-key replay returns same cashTransactionId with no new rows')
  let e3 = ''
  try { await settlePerformerLiability(p3.liability.id, k3, { amountKopecks: '1000001' }, actor) } catch (e) { e3 = er(e) }
  assert(e3.includes('другим содержимым') && JSON.stringify(await counts(p3.id, p3.liability.id)) === JSON.stringify(c3before), 'T03 changed payload conflict no new rows')
  console.log('C3_T03_REPLAY_SAME_CASH_CHANGED_PAYLOAD_CONFLICT_PASS')

  // T04 missing category and closed period rollback.
  const p4 = await bonusProject('rollback')
  await root.setting.update({ where: { key: 'finance.performerPayoutCategoryId' }, data: { value: `${RUN}-missing-cat` } })
  const c4 = await counts(p4.id, p4.liability.id)
  let e4 = ''
  try { await settlePerformerLiability(p4.liability.id, key('C3-no-category'), { amountKopecks: '500000' }, actor) } catch (e) { e4 = er(e) }
  assert(e4.includes('категория расходов') && JSON.stringify(await counts(p4.id, p4.liability.id)) === JSON.stringify(c4) && await root.performerLiability.findUniqueOrThrow({ where: { id: p4.liability.id } }).then(l => l.outstandingKopecks) === 2_500_000n, 'T04 missing payout category domain error full rollback')
  await root.setting.update({ where: { key: 'finance.performerPayoutCategoryId' }, data: { value: PAYOUT_CAT } })
  const period = vladivostokBusinessPeriod(now).periodKey
  const closed = await periodCloses.close({ period, note: 'C3 T04 closed-period payout guard' }, actor.id)
  let e4b = ''
  try { await settlePerformerLiability(p4.liability.id, key('C3-closed'), { amountKopecks: '500000' }, actor) } catch (e) { e4b = er(e) }
  await periodCloses.reopen(closed.period.id, { reason: 'C3 T04 reopen' }, actor.id)
  assert((((e4b.includes('период') && e4b.toLowerCase().includes('закрыт')) || e4b.includes('CRM_PERIOD_CLOSED')) && JSON.stringify(await counts(p4.id, p4.liability.id)) === JSON.stringify(c4) && (await root.performerLiability.findUniqueOrThrow({ where: { id: p4.liability.id } })).outstandingKopecks === 2_500_000n), 'T04 closed period sign rolls back all payout rows')
  console.log('C3_T04_MISSING_CATEGORY_CLOSED_PERIOD_FULL_ROLLBACK_PASS')

  // T12 replay after authorization revocation is denied before stored result, then restored replay works.
  const p12 = await bonusProject('revoked')
  const k12 = key('C3-revoked')
  const ok12 = await settlePerformerLiability(p12.liability.id, k12, { amountKopecks: '500000' }, actor)
  const c12 = await counts(p12.id, p12.liability.id)
  await root.user.update({ where: { id: actor.id }, data: { isActive: false } })
  let e12 = ''
  try { await settlePerformerLiability(p12.liability.id, k12, { amountKopecks: '500000' }, actor) } catch (e) { e12 = er(e) }
  assert(e12.includes('актуальных финансовых полномочий') && JSON.stringify(await counts(p12.id, p12.liability.id)) === JSON.stringify(c12), 'T12 revoked actor replay rejected no changes')
  await root.user.update({ where: { id: actor.id }, data: { isActive: true } })
  const re12 = await settlePerformerLiability(p12.liability.id, k12, { amountKopecks: '500000' }, actor)
  assert(re12.replayed && re12.data.cashTransactionId === ok12.data.cashTransactionId, 'T12 after restoring authority original replay returns same result')
  console.log('C3_T12_REPLAY_AFTER_REVOKED_AUTH_DENIED_RESTORED_REPLAY_SAME_PASS')

  // T06 concurrent generic full + markPaid: exactly one SETTLE one cash row.
  const p6 = await bonusProject('race')
  const race = await Promise.allSettled([
    settlePerformerLiability(p6.liability.id, key('C3-race'), { amountKopecks: '2500000' }, actor),
    designerBonuses.markPaid(p6.bonusId, false, actor.id),
  ])
  const r6 = await root.performerLiabilityLedger.findMany({ where: { liabilityId: p6.liability.id, kind: 'SETTLE' } })
  const c6 = await counts(p6.id, p6.liability.id)
  const l6 = await root.performerLiability.findUniqueOrThrow({ where: { id: p6.liability.id } })
  assert(race.some(r => r.status === 'fulfilled') && r6.length === 1 && c6.tx === 1 && c6.ledger === 2 && l6.outstandingKopecks === 0n && l6.status === 'SETTLED' && await root.designerBonus.findUniqueOrThrow({ where: { id: p6.bonusId } }).then(b => b.status) === 'paid', `T06 concurrent generic+markPaid one settlement one linked cash, no overpay (${race.map(r => r.status).join('/')})`)
  console.log('C3_T06_CONCURRENT_PAYOUTS_SINGLE_CASH_AND_LEDGER_PASS')

  // T09 linked transaction normal update/delete rejected at DB.
  const tx1id = led1.cashTransactionId!
  let upd9 = '', del9 = ''
  try { await root.$executeRawUnsafe(`UPDATE "Transaction" SET amount=1 WHERE id='${tx1id}'`) } catch (e) { upd9 = er(e) }
  try { await root.$executeRawUnsafe(`DELETE FROM "Transaction" WHERE id='${tx1id}'`) } catch (e) { del9 = er(e) }
  assert(upd9.includes('FIN_PERFORMER_PAYOUT_CASH_IMMUTABLE') && del9.includes('FIN_PERFORMER_PAYOUT_CASH_IMMUTABLE') && (await root.transaction.findUnique({ where: { id: tx1id } }))?.amount.toString() === '10000', 'T09 linked payout Transaction UPDATE/DELETE denied immutable')
  console.log('C3_T09_LINKED_CASH_TRANSACTION_UPDATE_DELETE_DENIED_PASS')

  // T05 direct duplicate cash link and unlinked new SETTLE rejected; fresh auth denies inactive covered T12.
  let duplink = ''
  try { await root.$executeRawUnsafe(`INSERT INTO "PerformerLiabilityLedger" (id,"liabilityId","costEventId",kind,"amountKopecks","payoutEventId","cashTransactionId",sequence,"commandKey","businessDate","periodKey","idempotencyKey") VALUES ('${RUN}-dup-led','${p6.liability.id}','${r6[0].costEventId}','SETTLE',-1,'dup','${tx1id}',99,'${r6[0].commandKey}',CURRENT_DATE,'${period}','${RUN}-dup-led-idem')`) } catch (e) { duplink = er(e) }
  let nulllink = ''
  try { await root.$executeRawUnsafe(`INSERT INTO "PerformerLiabilityLedger" (id,"liabilityId","costEventId",kind,"amountKopecks",sequence,"commandKey","businessDate","periodKey","idempotencyKey") VALUES ('${RUN}-null-led','${p6.liability.id}','${r6[0].costEventId}','SETTLE',-1,98,'${r6[0].commandKey}',CURRENT_DATE,'${period}','${RUN}-null-led-idem')`) } catch (e) { nulllink = er(e) }
  assert((duplink.includes('unique') || duplink.includes('FIN_PERFORMER_PAYOUT')) && nulllink.includes('FIN_PERFORMER_SETTLE_CASH_REQUIRED'), `T05 one cash cannot link twice and new SETTLE null denied (${duplink} ; ${nulllink})`)
  console.log('C3_T05_CASH_LINK_UNIQUE_AND_NEW_NULL_SETTLE_DENIED_PASS')

  // T10 artificial failure after cash creation rolls back Transaction/ledger/command/outstanding.
  const p10 = await bonusProject('after-cash-fail')
  const c10 = await counts(p10.id, p10.liability.id)
  const fn = `_c3_fail_${String(process.pid)}`
  await root.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'INJECT_C3_AFTER_CASH'; END $$`)
  await root.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON "PerformerLiabilityLedger" FOR EACH ROW WHEN (NEW.kind='SETTLE' AND NEW."liabilityId"='${p10.liability.id}') EXECUTE FUNCTION public.${fn}()`)
  let e10 = ''
  try { await settlePerformerLiability(p10.liability.id, key('C3-after-cash'), { amountKopecks: '1000000' }, actor) } catch (e) { e10 = er(e) }
  await root.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON "PerformerLiabilityLedger"`)
  await root.$executeRawUnsafe(`DROP FUNCTION IF EXISTS public.${fn}()`)
  assert(e10.includes('INJECT_C3_AFTER_CASH') && JSON.stringify(await counts(p10.id, p10.liability.id)) === JSON.stringify(c10) && await root.performerLiability.findUniqueOrThrow({ where: { id: p10.liability.id } }).then(l => l.outstandingKopecks) === 2_500_000n, 'T10 failure after Transaction creation fully rolls back cash/ledger/command/outstanding')
  console.log('C3_T10_FAILURE_AFTER_CASH_CREATION_FULL_ROLLBACK_PASS')

  // T08: direct DB forged SETTLE cash links with mismatched amount/project/period must fail.
  const badCases = [
    { label: 'amount', txProject: p4.id, txAmount: '100.00', ledgerMicros: -2_500_000n, date: now, token: 'FIN_PERFORMER_PAYOUT_CASH_AMOUNT' },
    { label: 'project', txProject: p1.id, txAmount: '25000.00', ledgerMicros: -2_500_000n, date: now, token: 'FIN_PERFORMER_PAYOUT_CASH_PROJECT' },
    { label: 'period', txProject: p4.id, txAmount: '25000.00', ledgerMicros: -2_500_000n, date: new Date(now.getTime() - 31 * 86400000), token: 'FIN_PERFORMER_PAYOUT_CASH_PERIOD' },
  ]
  const period4 = vladivostokBusinessPeriod(now)
  for (const bad of badCases) {
    const commandKey = `${RUN}-bad-${bad.label}-${randomUUID()}`, txId = randomUUID(), ledgerId = randomUUID()
    let badErr = ''
    try {
      await root.$transaction(async tx => {
        await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'PERFORMER_SETTLEMENT', actorId: actor.id, scopeKind: 'PROJECT', scopeId: p4.id, projectId: p4.id, requestHash: `bad-${bad.label}` } })
        await tx.transaction.create({ data: { id: txId, projectId: bad.txProject, categoryId: PAYOUT_CAT, createdBy: actor.id, date: bad.date, amount: bad.txAmount, type: 'expense', status: 'confirmed', source: 'performer_payout', externalId: commandKey, updatedAt: now } })
        await tx.$executeRawUnsafe(`INSERT INTO "PerformerLiabilityLedger" (id,"liabilityId","costEventId",kind,"amountKopecks","cashTransactionId",sequence,"commandKey","businessDate","periodKey","idempotencyKey") VALUES ('${ledgerId}','${p4.liability.id}','${p4.liability.costEventId}','SETTLE',${bad.ledgerMicros},'${txId}',777,'${commandKey}','${period4.businessDate.toISOString().slice(0, 10)}','${period4.periodKey}','${ledgerId}')`)
      })
    } catch (e) { badErr = er(e) }
    assert(badErr.includes(bad.token) && await root.performerLiabilityLedger.findUnique({ where: { id: ledgerId } }) === null, `T08 forged ${bad.label} mismatch rejected by DB invariant ${bad.token} (${badErr})`)
  }
  console.log('C3_T08_DB_REJECTS_CASH_LEDGER_AMOUNT_PROJECT_PERIOD_MISMATCH_PASS')

  console.log('FIN_C3_DB CORE PASS (T01-T10,T12-T13; T11 upgrade103-104 separate)')
}
main().catch(e => { console.error('FIN_C3_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
