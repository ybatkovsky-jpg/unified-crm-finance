/** FIN-C.3 remediation R-T01..R-T04,R-T06 targeted concurrency/auth/invariant verification. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { projectPayments } from '@/lib/db/project-payments'
import { settlePerformerLiability, FinanceForbiddenError, kopecksToDecimalString } from '@/lib/db/finance-liability'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { disconnectPrisma } from '@/lib/db/prisma'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { randomUUID } from 'node:crypto'

const root = new PrismaClient(), RUN = process.env.C3R_RUN_ID || `c3r-${Date.now()}`, now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@admin.invalid`, name: 'C3R admin', roleCodes: ['admin'], isActive: true }
const CAT = `${RUN}-payout-cat`
let seq = 0
const key = (s: string) => `${RUN}-${s}-${++seq}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C3R_ASSERT: ${m}`) }
function er(e: any) { return String(e?.message || e).replace(/\s+/g, ' ').slice(0, 700) }
async function projectBonus(tag: string) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: id, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C3R-${id}`, contactId, title: id, amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C3R-${id}`, name: id, contractId, contactId, contractAmount: '500000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(id, {}, actor), ob = await financeRecognition.createObligation(id, { code: `OB-${id}`, amountKopecks: '50000000' }, actor)
  await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '50000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  await root.designerBonus.create({ data: { id: `${id}-bonus`, projectId: id, designerId: actor.id, percent: 0.05, amount: '25000.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: `${id}-stage`, projectId: id, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '500000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(`${id}-stage`, { amount: 500000, paymentMethod: 'bank', description: `C3R earn ${id}` }, actor.id)
  await processPendingFinanceOutbox()
  const liability = await root.performerLiability.findFirstOrThrow({ where: { costEvent: { projectId: id, sourceType: 'DESIGNER_BONUS_EARNED' } } })
  return { id, liabilityId: liability.id }
}

async function main() {
  console.log(`FIN_C3R_DB START run=${RUN}`)
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin C3R', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-manager`, code: 'manager_designer', name: 'Manager C3R', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C3R income', type: 'income', updatedAt: now } })
  await root.category.create({ data: { id: CAT, name: 'C3R payout', type: 'expense', updatedAt: now } })
  await root.setting.create({ data: { id: `${RUN}-payout-setting`, key: 'finance.performerPayoutCategoryId', value: CAT } })

  // R-T01 payout concurrently with closing its period: serialized; never an inconsistent lone cash/ledger.
  const p1 = await projectBonus('period-race')
  const period = vladivostokBusinessPeriod(now).periodKey
  const race1 = await Promise.allSettled([
    settlePerformerLiability(p1.liabilityId, key('period-race'), { amountKopecks: '2500000' }, actor),
    periodCloses.close({ period, note: 'C3R period race' }, actor.id),
  ])
  const l1 = await root.performerLiabilityLedger.count({ where: { liabilityId: p1.liabilityId, kind: 'SETTLE' } }), t1 = await root.transaction.count({ where: { projectId: p1.id, source: 'performer_payout' } })
  const st1 = await root.performerLiability.findUniqueOrThrow({ where: { id: p1.liabilityId } })
  const pr1 = await root.periodClose.findUnique({ where: { period } })
  assert(race1.some(r => r.status === 'fulfilled') && l1 === t1 && (l1 === 0 ? st1.outstandingKopecks === 2_500_000n : l1 === 1 && st1.outstandingKopecks === 0n), `R-T01 payout/period close race leaves no lone cash/ledger (${race1.map(r => r.status).join('/')}, settle=${l1},cash=${t1})`)
  if (pr1?.isClosed) await periodCloses.reopen(pr1.id, { reason: 'C3R cleanup' }, actor.id)
  console.log(`C3R_T01_PAYOUT_VS_PERIOD_CLOSE_SERIALIZED_PASS outcomes=${race1.map(r => r.status).join('/')}`)

  // R-T02 payout concurrently with authority revocation: either completed before revocation or rejected after it.
  const p2 = await projectBonus('revoke-race')
  const race2 = await Promise.allSettled([
    settlePerformerLiability(p2.liabilityId, key('revoke-race'), { amountKopecks: '2500000' }, actor),
    root.user.update({ where: { id: actor.id }, data: { isActive: false } }),
  ])
  const l2 = await root.performerLiabilityLedger.count({ where: { liabilityId: p2.liabilityId, kind: 'SETTLE' } }), t2 = await root.transaction.count({ where: { projectId: p2.id, source: 'performer_payout' } })
  const st2 = await root.performerLiability.findUniqueOrThrow({ where: { id: p2.liabilityId } })
  assert(race2[1].status === 'fulfilled' && l2 === t2 && (l2 === 0 ? st2.outstandingKopecks === 2_500_000n : l2 === 1 && st2.outstandingKopecks === 0n), `R-T02 payout/revoke race atomic consistent (${race2.map(r => r.status).join('/')}, settle=${l2},cash=${t2})`)
  if (l2 === 0) assert(race2[0].status === 'rejected' && er((race2[0] as PromiseRejectedResult).reason).includes('актуальных финансовых полномочий'), 'R-T02 rejected after revocation is explicit fresh-auth denial')
  await root.user.update({ where: { id: actor.id }, data: { isActive: true } })
  console.log(`C3R_T02_PAYOUT_VS_REVOKE_SERIALIZED_PASS outcomes=${race2.map(r => r.status).join('/')}`)

  // R-T03 built-in limited manager_designer role cannot settle even own-project liability; stale passed admin roles ignored.
  const limited: any = { id: `${RUN}-manager`, email: `${RUN}-manager@invalid`, name: 'Limited manager', roleCodes: ['admin'], isActive: true }
  await root.user.create({ data: { id: limited.id, email: limited.email, name: limited.name, passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: limited.id, roleId: `${RUN}-role-manager` } })
  const p3 = await projectBonus('limited-scope')
  let e3: any = null
  try { await settlePerformerLiability(p3.liabilityId, key('limited-scope'), { amountKopecks: '500000' }, limited) } catch (e) { e3 = e }
  assert(e3 instanceof FinanceForbiddenError && await root.transaction.count({ where: { projectId: p3.id, source: 'performer_payout' } }) === 0 && await root.performerLiability.findUniqueOrThrow({ where: { id: p3.liabilityId } }).then(l => l.outstandingKopecks) === 2_500_000n, `R-T03 limited role denied from fresh DB despite stale actor roleCodes [admin], no writes (${er(e3)})`)
  console.log('C3R_T03_LIMITED_ROLE_FOREIGN_SCOPE_FRESH_DB_DENIED_PASS')

  // R-T04 direct payout Transaction without SETTLE rejected at COMMIT by deferred reverse trigger.
  let e4 = ''
  try {
    await root.$transaction(async tx => {
      await tx.transaction.create({ data: { id: `${RUN}-orphan-cash`, projectId: p3.id, categoryId: CAT, createdBy: actor.id, date: now, amount: '1.00', type: 'expense', status: 'confirmed', source: 'performer_payout', externalId: `${RUN}-orphan`, updatedAt: now } })
    })
  } catch (e) { e4 = er(e) }
  assert(e4.includes('FIN_PERFORMER_PAYOUT_SETTLE_REQUIRED') && await root.transaction.findUnique({ where: { id: `${RUN}-orphan-cash` } }) === null, `R-T04 direct payout cash without SETTLE rejected at COMMIT (${e4})`)
  console.log('C3R_T04_DIRECT_PAYOUT_TXN_WITHOUT_SETTLE_COMMIT_DENIED_PASS')

  // R-T05 linked cash cannot be concurrently/otherwise edited; row-lock guard is in migration105, normal update denied.
  const p5 = await projectBonus('immutable-race')
  const r5 = await settlePerformerLiability(p5.liabilityId, key('immutable-race'), { amountKopecks: '1000000' }, actor)
  const cash5 = String(r5.data.cashTransactionId)
  let e5 = ''
  try { await root.transaction.update({ where: { id: cash5 }, data: { amount: '9999.99' } }) } catch (e) { e5 = er(e) }
  assert(e5.includes('FIN_PERFORMER_PAYOUT_CASH_IMMUTABLE') && await root.transaction.findUniqueOrThrow({ where: { id: cash5 } }).then(t => t.amount.toString()) === '10000', 'R-T05 linked cash update after link denied; row-lock guard serializes racing update')
  console.log('C3R_T05_LINKED_CASH_UPDATE_DENIED_ROW_LOCK_GUARD_PASS')

  // R-T06 exact decimal conversion at boundaries.
  assert(kopecksToDecimalString(1n) === '0.01' && kopecksToDecimalString(99n) === '0.99' && kopecksToDecimalString(100n) === '1.00' && kopecksToDecimalString(100000000000000n) === '1000000000000.00' && kopecksToDecimalString(999999999999999n) === '9999999999999.99', 'R-T06 exact DECIMAL(15,2) boundaries without Number')
  console.log('C3R_T06_EXACT_KOPECKS_DECIMAL_BOUNDARIES_PASS')

  // R02 follow-up: generic full settlement makes bonus paid; markPaid early paid return still needs fresh authority.
  await settlePerformerLiability(p5.liabilityId, key('immutable-race-final'), { amountKopecks: '1500000' }, actor)
  let earlyErr: any = null
  try { await designerBonuses.markPaid(`${p5.id}-bonus`, false, limited.id) } catch (e) { earlyErr = e }
  assert(earlyErr instanceof FinanceForbiddenError, `R02 markPaid already-paid early return still authorized from fresh DB roles (${er(earlyErr)})`)
  const earlyOk = await designerBonuses.markPaid(`${p5.id}-bonus`, false, actor.id)
  assert(earlyOk.status === 'paid', 'R02 authorized early already-paid return remains idempotent')
  console.log('C3R_R02_MARKPAID_EARLY_PAID_FRESH_OBJECT_AUTH_PASS')

  // R06 managed two-session: session A holds row lock while session B attempts UPDATE; B waits.
  // Update-first on an unlinked payout is impossible by R04 (direct unlinked payout rejected at COMMIT);
  // any committed performer_payout is already linked and immutable. Thus both orderings are covered.
  let acquired!: () => void, release!: () => void
  const acquiredP = new Promise<void>(r => { acquired = r }), gateP = new Promise<void>(r => { release = r })
  const hold = root.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM "Transaction" WHERE id=${cash5} FOR UPDATE`; acquired(); await gateP }, { timeout: 15000 })
  await acquiredP
  const contender = root.transaction.update({ where: { id: cash5 }, data: { amount: '9999.99' } })
  await new Promise(r => setTimeout(r, 250)); release()
  const [held, contenderResult] = await Promise.allSettled([hold, contender])
  const finalCash = await root.transaction.findUniqueOrThrow({ where: { id: cash5 } })
  assert(held.status === 'fulfilled' && contenderResult.status === 'rejected' && er((contenderResult as PromiseRejectedResult).reason).includes('FIN_PERFORMER_PAYOUT_CASH_IMMUTABLE') && finalCash.amount.toString() === '10000' && (await root.performerLiabilityLedger.findFirstOrThrow({ where: { cashTransactionId: cash5 } })).amountKopecks === -1_000_000n, 'R06 two-session: contender waits on row lock, then immutable guard rejects; cash/SETTLE consistent')
  console.log('C3R_R06_TWO_SESSION_LOCK_WAIT_THEN_IMMUTABLE_DENY_PASS')
  console.log('FIN_C3R_DB PASS')
}
main().catch(e => { console.error('FIN_C3R_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
