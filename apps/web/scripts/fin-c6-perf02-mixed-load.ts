/** C6-PERF-02 PERF-19 mixed load: concurrent receipt payments, approved client refunds, act signs releasing WIP→COGS. */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { financeCredits } from '@/lib/db/finance-credits'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_PERF02X_RUN || `c6perf02x-${Date.now()}`, now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const actor: any = { id: adminId, email: `${adminId}@invalid`, name: 'C6 PERFX admin', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PERF02X_ASSERT: ${m}`) }
function err(e: unknown) { return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 220) }
let seq = 0; const key = (tag: string) => `${RUN}-${tag}-${++seq}`
async function main() {
  console.log(`FIN_C6_PERF02_MIXED START ${RUN}`)
  for (const [id, code] of [[adminId, 'admin'], [dirId, 'director']] as const) { await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C6 PERFX ${code}`, updatedAt: now } }); await root.user.create({ data: { id, email: `${id}@invalid`, name: `C6 PERFX ${code}`, passwordHash: 'not-login', updatedAt: now } }); await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${code}` } }) }
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 PERFX income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C6 PERFX expense', type: 'expense', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 PERFX', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6PX-${RUN}`.slice(0, 120), contactId, title: 'C6 PERFX', amount: '1000000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6PX-${id}`, name: 'C6 PERFX', contractId, contactId, contractAmount: '1000000.00', managerId: adminId, updatedAt: now } })
  const receiptStages: string[] = [], refundStages: string[] = [], acts: Array<{ sid: string; actId: string }> = [], refunds: Array<{ sid: string; approvalId: string; amountKopecks: number; description: string }> = []
  for (let i = 0; i < 4; i++) { const sid = `${id}-receipt-${i}`; await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } }); receiptStages.push(sid) }
  for (let i = 0; i < 4; i++) { const sid = `${id}-refund-${i}`; await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } }); await projectPayments.recordPayment(sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: key(`refund-prepay-${i}`), description: 'C6 PERFX refund prepay' }, adminId); refundStages.push(sid) }
  for (let i = 0; i < 4; i++) { const act = await acceptanceActs.createAdditional(id, `C6PX-ACT-${i}-${RUN}`.slice(0, 120), {}, actor); const ob = await financeRecognition.createObligation(id, { code: `C6PX-OB-${i}-${RUN}`.slice(0, 100), amountKopecks: '1000000' }, actor); const alloc = await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '1000000' }, actor); await financeCost.recordCost(id, key(`wip-${i}`), { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-wip-${i}`, amountKopecks: '400000' }, actor); acts.push({ sid: `${id}-sign-${i}`, actId: act.data.id }) }
  for (let i = 0; i < 4; i++) { const desc = `C6 PERFX refund ${i}`; const req = await requestClientRefundApproval({ projectId: id, amount: 1000, creditRefund: 0, directRefunds: [{ stageId: refundStages[i], amountKopecks: 100000 }], description: desc }, adminId); await decideFinancialApproval(req.id, 'approved', dirId); refunds.push({ sid: refundStages[i], approvalId: req.id, amountKopecks: 100000, description: desc }) }
  const jobs: Array<{ kind: string; run: () => Promise<any> }> = [
    ...receiptStages.map((sid, i) => ({ kind: 'receipt', run: () => projectPayments.recordPayment(sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: key(`mix-receipt-${i}`), description: 'C6 PERFX receipt' }, adminId) })),
    ...acts.map((a, i) => ({ kind: 'sign', run: () => acceptanceActs.sign(a.actId, {}, actor) })),
    ...refunds.map((r, i) => ({ kind: 'refund', run: () => financeCredits.refundClientAdvance({ amount: 1000, directRefunds: [{ stageId: r.sid, amountKopecks: r.amountKopecks }], idempotencyKey: key(`mix-refund-${i}`), approvalId: r.approvalId, description: r.description }, adminId) })),
  ]
  const only = process.env.C6_PERF02X_ONLY, selected = only ? jobs.filter(j => j.kind === only) : jobs
  console.log(`PERF02_MIXED_JOBS receipts=${receiptStages.length} refunds=${refunds.length} sign_with_WIP=${acts.length} total=${jobs.length} only=${only || 'all'} selected=${selected.length}`)
  const t = Date.now(); const res = await Promise.allSettled(selected.map(j => { const s = Date.now(); return j.run().then(v => ({ v, s })).catch(e => { const er: any = e; er.__latency = Date.now() - s; throw er }) })); const ms = Date.now() - t
  const outcome: Record<string, { ok: number; fail: number }> = {}
  res.forEach((r, i) => { const k = selected[i].kind; outcome[k] ??= { ok: 0, fail: 0 }; if (r.status === 'fulfilled') outcome[k].ok++; else { outcome[k].fail++; console.log(`PERF02_MIXED_FAIL kind=${k} error=${err((r as PromiseRejectedResult).reason)}`) } })
  const rev = await root.revenueRecognition.aggregate({ where: { projectId: id, entryType: 'ORIGINAL' }, _sum: { amountKopecks: true } })
  const cogs = await root.costRecognition.groupBy({ by: ['location'], where: { projectId: id }, _sum: { amountKopecks: true } })
  const tx = await root.transaction.count({ where: { projectId: id, type: 'income', status: 'confirmed', deletedAt: null } })
  const refundDocs = await root.financeCashDocument.count({ where: { projectId: id, kind: 'CLIENT_REFUND' } })
  assert(rev._sum.amountKopecks !== undefined, 'aggregate revenue query works')
  console.log(`PERF02_MIXED_RESULT elapsedMs=${ms} outcome=${JSON.stringify(outcome)} incomeTx=${tx} refundDocs=${refundDocs} revenue=${String(rev._sum.amountKopecks ?? 0n)} costByLocation=${JSON.stringify(cogs.map(c => ({ l: c.location, s: String(c._sum.amountKopecks ?? 0n) })))}`)
  console.log('FIN_C6_PERF02_MIXED COMPLETE')
}
main().catch(e => { console.error('FIN_C6_PERF02_MIXED FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
