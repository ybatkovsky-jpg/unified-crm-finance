/** FIN-A LOCK-05/06: real concurrent settlements on one liability must serialize without double/overpay. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { settlePerformerLiability } from '@/lib/db/finance-liability'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(); const RUN = process.env.LOCK_RUN_ID || `lock-${Date.now()}`; const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'LOCK matrix', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(m) }
async function main() {
  const p = `${RUN}-project`, ctc = `${RUN}-contact`, cid = `${p}-contract`, cat = `${RUN}-income-cat`
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.contact.create({ data: { id: ctc, type: 'company', companyName: 'LOCK customer', updatedAt: now } })
  await root.category.create({ data: { id: cat, name: 'LOCK income', type: 'income', updatedAt: now } })
  await root.contract.create({ data: { id: cid, number: `NUM-${RUN}`, contactId: ctc, title: 'LOCK matrix', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'LOCK matrix', contractId: cid, contactId: ctc, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-LOCK', amountKopecks: '10000000' }, actor)
  const al = await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  const cost = await financeCost.recordCost(p, `${RUN}-labor-cost-key-0001`, { allocationId: al.id, costClass: 'DIRECT_LABOR', sourceType: 'DIRECT_LABOR_TIME', sourceId: `${RUN}-labor`, amountKopecks: '10000' }, actor)
  const ev = cost.data.event, liabilityId = `${RUN}-liability`
  await root.$transaction(async tx => {
    await tx.performerLiability.create({ data: { id: liabilityId, costEventId: ev.id, performerId: actor.id, amountKopecks: 10000n, outstandingKopecks: 10000n, status: 'OPEN' } })
    await tx.performerLiabilityLedger.create({ data: { id: `${liabilityId}-accrue`, liabilityId, costEventId: ev.id, kind: 'ACCRUE', amountKopecks: 10000n, payoutEventId: null, sequence: 0, commandKey: ev.commandKey, businessDate: new Date(ev.businessDate), periodKey: ev.periodKey, idempotencyKey: `${liabilityId}:accrue` } })
  })
  // LOCK-05 same external key and payload concurrently.
  const k5 = `${RUN}-settle5-000001`
  const r5 = await Promise.allSettled([
    settlePerformerLiability(liabilityId, k5, { amountKopecks: '4000' }, actor),
    settlePerformerLiability(liabilityId, k5, { amountKopecks: '4000' }, actor),
  ])
  if (r5.some(r => r.status === 'rejected')) console.error('LOCK05_REJECTED', r5.filter(r => r.status === 'rejected').map((r: any) => r.reason?.message))
  const l5 = await root.performerLiability.findUniqueOrThrow({ where: { id: liabilityId }, include: { ledgerRows: true } })
  assert(r5.every(r => r.status === 'fulfilled') && l5.outstandingKopecks === 6000n && l5.status === 'PARTIAL', 'LOCK-05 both calls fulfill with single 4000 settlement outstanding6000')
  assert(l5.ledgerRows.filter(r => r.kind === 'SETTLE').length === 1, 'LOCK-05 exactly one SETTLE ledger row')
  // LOCK-06 different keys concurrently each requests the full outstanding remainder.
  const k6a = `${RUN}-settle6a-00001`, k6b = `${RUN}-settle6b-00001`
  const r6 = await Promise.allSettled([
    settlePerformerLiability(liabilityId, k6a, { amountKopecks: '6000' }, actor),
    settlePerformerLiability(liabilityId, k6b, { amountKopecks: '6000' }, actor),
  ])
  const fulfilled6 = r6.filter(r => r.status === 'fulfilled').length, rejected6 = r6.length - fulfilled6
  const l6 = await root.performerLiability.findUniqueOrThrow({ where: { id: liabilityId }, include: { ledgerRows: { orderBy: { sequence: 'asc' } } } })
  const inProgress = await root.financialCommand.count({ where: { status: 'IN_PROGRESS' } })
  console.log(JSON.stringify({ run: RUN, lock05Fulfilled: r5.filter(r => r.status === 'fulfilled').length, lock05Outstanding: l5.outstandingKopecks.toString(), lock05LedgerKinds: l5.ledgerRows.map(r => r.kind), lock06Fulfilled: fulfilled6, lock06Rejected: rejected6, lock06Outstanding: l6.outstandingKopecks.toString(), lock06Status: l6.status, lock06LedgerAmounts: l6.ledgerRows.map(r => r.amountKopecks.toString()), inProgress }))
  assert(fulfilled6 === 1 && rejected6 === 1 && l6.outstandingKopecks === 0n && l6.status === 'SETTLED', 'LOCK-06 exactly one full settlement wins, other rejected')
  assert(l6.ledgerRows.length === 3 && l6.ledgerRows.reduce((s, r) => s + r.amountKopecks, 0n) === 0n, 'LOCK-06 ledger ACCRUE+10000, SETTLE−4000, SETTLE−6000 sum0')
  assert(inProgress === 0, 'no IN_PROGRESS FinancialCommand')
  console.log('FIN_A_LOCK_MATRIX_05_06 PASS')
}
main().catch(e => { console.error('FIN_A_LOCK_MATRIX_05_06 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
