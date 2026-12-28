/** C6-PERF-02 PERF-17 partial: sample pg_stat_activity wait events during cold/warm N=8 real recordPayment load. */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), sampler = new PrismaClient(), RUN = process.env.C6_PERF02W_RUN || `c6perf02w-${Date.now()}`, now = new Date(), adminId = `${RUN}-admin`, N = 8
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PERF02W_ASSERT: ${m}`) }
function err(e: unknown) { return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 180) }
async function main() {
  console.log(`FIN_C6_PERF02_WAIT START ${RUN} N=${N}`)
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 PERFW', updatedAt: now } })
  await root.user.create({ data: { id: adminId, email: `${adminId}@invalid`, name: 'C6 PERFW', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: adminId, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 PERFW income', type: 'income', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 PERFW', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6PW-${RUN}`.slice(0, 120), contactId, title: 'C6 PERFW', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6PW-${id}`, name: 'C6 PERFW', contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  async function round(label: string, offset: number) {
    const stages = Array.from({ length: N }, (_, i) => `${id}-${label}-${i}`)
    for (const sid of stages) await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '10000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
    const samples = new Map<string, number>(); let totalSamples = 0, peakSessions = 0, timerBusy = false
    const timer = setInterval(async () => { if (timerBusy) return; timerBusy = true; try { const rows = await sampler.$queryRawUnsafe<Array<{ state: string | null; wait_event_type: string | null; wait_event: string | null; c: number }>>(`SELECT state, wait_event_type, wait_event, count(*)::int AS c FROM pg_stat_activity WHERE datname=current_database() AND pid <> pg_backend_pid() GROUP BY 1,2,3`); let s = 0; for (const r of rows) { const k = `${r.state || 'null'}|${r.wait_event_type || '-'}|${r.wait_event || '-'}`; samples.set(k, (samples.get(k) || 0) + r.c); s += r.c } totalSamples++; peakSessions = Math.max(peakSessions, s) } catch {} finally { timerBusy = false } }, 20)
    const t = Date.now(); const res = await Promise.allSettled(stages.map((sid, i) => projectPayments.recordPayment(sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: `${RUN}-${label}-${i}-payment-0001`, description: `C6 PERFW ${label} ${i}` }, adminId))); const ms = Date.now() - t
    await new Promise(r => setTimeout(r, 60)); clearInterval(timer)
    const ok = res.filter(r => r.status === 'fulfilled').length, errs = res.filter(r => r.status === 'rejected').map(r => err((r as PromiseRejectedResult).reason))
    console.log(`PERF02_WAIT round=${label} elapsedMs=${ms} ok=${ok} fail=${N - ok} samples=${totalSamples} peakObservedConns=${peakSessions}`)
    for (const [k, c] of [...samples].sort((a, b) => b[1] - a[1])) console.log(`PERF02_WAIT_SAMPLE round=${label} key=${k} count=${c}`)
    for (const e of errs) console.log(`PERF02_WAIT_ERROR round=${label} error=${e}`)
    return { ok, ms, errs }
  }
  const cold = await round('cold', 0), warm = await round('warm', 100)
  const cfg = await root.$queryRawUnsafe<Array<{ max_connections: string }>>(`SHOW max_connections`); console.log(`PERF02_WAIT max_connections=${cfg[0].max_connections}`)
  assert(cold.ok + warm.ok > 0, 'at least one recordPayment succeeded')
  console.log('FIN_C6_PERF02_WAIT COMPLETE')
}
main().catch(e => { console.error('FIN_C6_PERF02_WAIT FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await sampler.$disconnect() } catch {} try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
