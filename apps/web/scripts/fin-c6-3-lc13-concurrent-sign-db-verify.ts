/** C6.3 LC-13 BLOCKER-01: two independent concurrent acceptanceActs.sign transactions on one act. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { getReconciliation } from '@/lib/db/finance-reconciliation'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_LC13_RUN || `c6lc13-${Date.now()}`, now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'C6 LC13 admin', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_LC13_ASSERT: ${m}`) }
function one(r: any, code: string) { const f = r.findings.filter((x: any) => x.code === code); assert(f.length === 1, `${code} count${f.length}`); return f[0] }
async function main() {
  console.log(`FIN_C6_3_LC13_START ${RUN}`)
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 LC13', updatedAt: now } })
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 LC13 income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C6 LC13 expense', type: 'expense', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 LC13 client', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6LC13-${RUN}`.slice(0, 120), contactId, title: 'C6 LC13', amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6LC13-${id}`, name: 'C6 LC13 concurrent sign', contractId, contactId, contractAmount: '500000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.createAdditional(id, `C6LC13-ACT-${RUN}`.slice(0, 120), {}, actor)
  const ob = await financeRecognition.createObligation(id, { code: `C6LC13-OB-${RUN}`.slice(0, 100), amountKopecks: '50000000' }, actor)
  const alloc = await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '50000000' }, actor)
  await financeCost.recordCost(id, `${RUN}-materials-0001`, { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-materials`, amountKopecks: '18000000' }, actor)
  const before = await getProjectFinancialResult(id); assert(before?.recognizedRevenueKopecks === '0' && before.recognizedCostKopecks === '0' && before.wipKopecks === '18000000', 'LC-13 before concurrent sign: revenue0/COGS0/WIP180000')
  // Start two independent sign() transactions; both use the same act id and actor. No sequential await between starts.
  const p1 = acceptanceActs.sign(act.data.id, {}, actor), p2 = acceptanceActs.sign(act.data.id, {}, actor)
  const settled = await Promise.allSettled([p1, p2])
  const fulfilled = settled.filter(s => s.status === 'fulfilled'), rejected = settled.filter(s => s.status === 'rejected')
  assert(fulfilled.length === 1 && rejected.length === 1, `LC-13 exactly one sign succeeds and one rejects (${settled.map(s => s.status).join(',')})`)
  const err = (rejected[0] as PromiseRejectedResult).reason; const errMsg = err instanceof Error ? err.message : String(err)
  console.log(`LC13_WINNER_REJECTION ${errMsg.slice(0, 300)}`)
  const actRow = await root.acceptanceAct.findUniqueOrThrow({ where: { id: act.data.id }, select: { status: true, signedAt: true } })
  const revenues = await root.revenueRecognition.findMany({ where: { projectId: id, entryType: 'ORIGINAL' } })
  const costs = await root.costEvent.findMany({ where: { projectId: id, entryType: 'ORIGINAL' } })
  const rec = await root.costRecognition.findMany({ where: { projectId: id } })
  const commands = await root.financialCommand.findMany({ where: { projectId: id }, select: { commandType: true, status: true } })
  const outbox = await root.financeOutbox.count({ where: { payload: { path: ['projectId'], equals: id } } })
  assert(actRow.status === 'signed' && !!actRow.signedAt, 'LC-13 act signed once')
  assert(revenues.length === 1 && revenues[0].amountKopecks === 50_000_000n, 'LC-13 exactly one ORIGINAL revenue500000')
  assert(costs.length === 1 && costs[0].amountKopecks === 18_000_000n, 'LC-13 exactly one ORIGINAL cost event180000')
  const matRec = rec.filter(x => x.costEventId === costs[0].id)
  const recSum = (loc: string) => matRec.filter(x => x.location === loc).reduce((s, x) => s + x.amountKopecks, 0n)
  assert(recSum('COGS') === 18_000_000n && recSum('WIP') === 0n, `LC-13 material net COGS180000/WIP0 exactly once across recognition rows (COGS=${recSum('COGS')}, WIP=${recSum('WIP')})`)
  assert(commands.filter(c => c.commandType === 'RELEASE_WIP' && c.status === 'POSTED').length === 1, 'LC-13 exactly one POSTED RELEASE_WIP command')
  assert(outbox === 0, 'LC-13 no duplicate outbox from signing (no bonus configured)')
  const fin = await getProjectFinancialResult(id); assert(fin?.recognizedRevenueKopecks === '50000000' && fin.recognizedCostKopecks === '18000000' && fin.grossProfitKopecks === '32000000' && fin.wipKopecks === '0', 'LC-13 final revenue500000/COGS180000/gross320000/WIP0')
  const r = await getReconciliation({ projectId: id }); assert(one(r, 'INV-02').status === 'PASS' && one(r, 'INV-02').expectedKopecks === '32000000' && one(r, 'INV-03').status === 'PASS' && one(r, 'INV-04').status === 'PASS', 'LC-13 reconciliation INV-02/03/04 PASS after race')
  console.log('C6_LC_13_CONCURRENT_TWO_TRANSACTION_SIGN_ONE_WINNER_SINGLE_REVENUE_COGS_COMMAND_NO_DOUBLE_ACCRUAL_PASS')
  console.log('FIN_C6_3_LC13 PASS')
}
main().catch(e => { console.error('FIN_C6_3_LC13 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
