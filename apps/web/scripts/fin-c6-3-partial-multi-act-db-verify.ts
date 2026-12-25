/** C6.3 LC-06 partial performance proportional revenue/cost + LC-07 multiple acts without double recognition. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { getReconciliation } from '@/lib/db/finance-reconciliation'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_PARTIAL_RUN || `c6partial-${Date.now()}`, now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'C6 partial', roleCodes: ['admin'], isActive: true }
let seq = 0; const key = (tag: string) => `${RUN}-${tag}-${++seq}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PARTIAL_ASSERT: ${m}`) }
function one(r: any, code: string) { const f = r.findings.filter((x: any) => x.code === code); assert(f.length === 1, `${code} count${f.length}`); return f[0] }
async function main() {
  console.log(`FIN_C6_3_PARTIAL START ${RUN}`)
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 partial admin', updatedAt: now } })
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 partial income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C6 partial expense', type: 'expense', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 partial client', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6P-${RUN}`.slice(0, 120), contactId, title: 'C6 partial', amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6P-${id}`, name: 'C6 partial multi-act', contractId, contactId, contractAmount: '500000.00', managerId: actor.id, updatedAt: now } })
  const acts: Array<{ amount: bigint; cost: bigint; expectedRev: bigint; expectedCost: bigint }> = [
    { amount: 15_000_000n, cost: 6_000_000n, expectedRev: 15_000_000n, expectedCost: 6_000_000n },
    { amount: 25_000_000n, cost: 10_000_000n, expectedRev: 40_000_000n, expectedCost: 16_000_000n },
    { amount: 10_000_000n, cost: 4_000_000n, expectedRev: 50_000_000n, expectedCost: 20_000_000n },
  ]
  const createdActs: string[] = []
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i]
    const act = await acceptanceActs.createAdditional(id, `C6P-ACT-${i}-${RUN}`.slice(0, 120), {}, actor)
    createdActs.push(act.data.id)
    const ob = await financeRecognition.createObligation(id, { code: `C6P-OB-${i}-${RUN}`.slice(0, 100), amountKopecks: a.amount.toString() }, actor)
    const alloc = await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: a.amount.toString() }, actor)
    // cost allocated to this act before signing: 40% of its obligation, WIP then released on sign
    await financeCost.recordCost(id, key(`cost-${i}`), { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-cost-${i}`, amountKopecks: a.cost.toString() }, actor)
    const wip = await getProjectFinancialResult(id); assert(wip?.recognizedCostKopecks === (a.expectedCost - a.cost).toString() && wip.wipKopecks === a.cost.toString(), `LC-06 act${i} before sign: previous COGS retained, new cost${a.cost} in WIP`)
    await acceptanceActs.sign(act.data.id, {}, actor)
    const fin = await getProjectFinancialResult(id)
    assert(fin?.recognizedRevenueKopecks === a.expectedRev.toString() && fin.recognizedCostKopecks === a.expectedCost.toString() && fin.grossProfitKopecks === (a.expectedRev - a.expectedCost).toString() && fin.wipKopecks === '0', `LC-06 act${i} after sign expected rev${a.expectedRev}/cost${a.expectedCost}/gross${a.expectedRev - a.expectedCost}/WIP0 got ${JSON.stringify(fin)}`)
    const rec = await getReconciliation({ projectId: id }), inv2 = one(rec, 'INV-02')
    assert(inv2.status === 'PASS' && inv2.expectedKopecks === (a.expectedRev - a.expectedCost).toString() && inv2.actualKopecks === inv2.expectedKopecks, `LC-06 act${i} INV-02 PASS gross${a.expectedRev - a.expectedCost}`)
    assert(one(rec, 'INV-03').status === 'PASS' && one(rec, 'INV-04').status === 'PASS', `LC-06 act${i} INV-03/04 PASS with no cash`)
    const revCount = await root.revenueRecognition.count({ where: { projectId: id, entryType: 'ORIGINAL' } })
    const costOrig = await root.costEvent.count({ where: { projectId: id, entryType: 'ORIGINAL' } })
    assert(revCount === i + 1 && costOrig === i + 1, `LC-07 act${i}: exactly one revenue and one cost event per act (${revCount}/${costOrig})`)
    console.log(`C6_LC_06_PARTIAL_ACT${i + 1}_REVENUE${a.expectedRev}_COST${a.expectedCost}_PROPORTIONAL_PASS`)
  }
  // LC-07: repeat sign of first act is rejected and adds no revenue/cost/outbox/command.
  const before = { rev: await root.revenueRecognition.count({ where: { projectId: id } }), costs: await root.costEvent.count({ where: { projectId: id } }), cmd: await root.financialCommand.count({ where: { projectId: id } }), outbox: await root.financeOutbox.count({ where: { payload: { path: ['projectId'], equals: id } } }) }
  let err = ''; try { await acceptanceActs.sign(createdActs[0], {}, actor) } catch (e) { err = e instanceof Error ? e.message : String(e) }
  assert(err.length > 0, 'LC-07 repeat sign of first act rejected')
  const after = { rev: await root.revenueRecognition.count({ where: { projectId: id } }), costs: await root.costEvent.count({ where: { projectId: id } }), cmd: await root.financialCommand.count({ where: { projectId: id } }), outbox: await root.financeOutbox.count({ where: { payload: { path: ['projectId'], equals: id } } }) }
  assert(JSON.stringify(before) === JSON.stringify(after), 'LC-07 repeat sign adds no revenue/cost/command/outbox')
  const final = await getProjectFinancialResult(id); assert(final?.recognizedRevenueKopecks === '50000000' && final.recognizedCostKopecks === '20000000' && final.grossProfitKopecks === '30000000' && final.wipKopecks === '0', 'LC-07 final three acts revenue500000/cost200000/gross300000/WIP0')
  console.log('C6_LC_07_MULTIPLE_ACTS_NO_DOUBLE_REVENUE_OR_COGS_REPEAT_SIGN_REJECTED_SNAPSHOT_UNCHANGED_PASS')
  console.log('FIN_C6_3_PARTIAL PASS')
}
main().catch(e => { console.error('FIN_C6_3_PARTIAL FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
