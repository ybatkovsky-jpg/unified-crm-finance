/** C6-PERF-02 normal concurrent baseline: N=8 real recordPayment on distinct stages (no artificial holder). */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_PERF02C_RUN || `c6perf02c-${Date.now()}`, now = new Date(), adminId = `${RUN}-admin`, N = Math.max(1, Number(process.env.C6_PERF02C_N || 8))
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PERF02C_ASSERT: ${m}`) }
function err(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function main() {
  console.log(`FIN_C6_PERF02_CONCURRENT START ${RUN} N=${N}`)
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 PERFC admin', updatedAt: now } })
  await root.user.create({ data: { id: adminId, email: `${adminId}@invalid`, name: 'C6 PERFC admin', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: adminId, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 PERFC income', type: 'income', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 PERFC', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6PC-${RUN}`.slice(0, 120), contactId, title: 'C6 PERFC', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6PC-${id}`, name: 'C6 PERFC', contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  const stages = Array.from({ length: N }, (_, i) => `${id}-s${i}`)
  for (const sid of stages) await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '10000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  const start = Date.now()
  const results = await Promise.allSettled(stages.map((sid, i) => projectPayments.recordPayment(sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: `${RUN}-batch-${i}-payment-0001`, description: `C6 PERFC concurrent ${i}` }, adminId)))
  const ms = Date.now() - start
  const ok = results.filter(r => r.status === 'fulfilled').length, failed = results.filter(r => r.status === 'rejected')
  assert(ok === N, `N=${N} concurrent recordPayment all succeed (ok=${ok}, errors=${failed.map(r => err((r as PromiseRejectedResult).reason).slice(0, 120)).join(' | ')})`)
  const tx = await root.transaction.count({ where: { projectId: id, type: 'income', status: 'confirmed', deletedAt: null } })
  const cmd = await root.financialCommand.count({ where: { projectId: id, commandType: 'CLIENT_RECEIPT', status: 'POSTED' } })
  const st = await root.projectPayment.findMany({ where: { projectId: id }, select: { receivedAmount: true, status: true } })
  assert(tx === N && cmd === N && st.length === N && st.every(s => Number(s.receivedAmount) === 1000 && s.status === 'partial'), `exactly N tx/command and each stage received1000 partial (tx=${tx}, cmd=${cmd})`)
  console.log(`C6_PERF02_CONCURRENT_RECORDPAYMENT_N${N}_ALL_SUCCESS_MS=${ms}`)
  console.log('C6_PERF02_NORMAL_CONCURRENT_BASELINE_PASS')
  console.log('FIN_C6_PERF02_CONCURRENT PASS')
}
main().catch(e => { console.error('FIN_C6_PERF02_CONCURRENT FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
