/** C6-PERF-02 PERF-17A..F: U0/F3 advisory wait keys, blocking pids, lock xact age, pool probe, CPU/event-loop lag, command latency, cold/warm. */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), sampler = new PrismaClient(), RUN = process.env.C6_PERP17_RUN || `c6p17-${Date.now()}`, now = new Date(), adminId = `${RUN}-admin`, N = 8
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_P17_ASSERT: ${m}`) }
function err(e: unknown) { return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 180) }
function stats(xs: number[]) { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return { min: s[0], p50: s[Math.floor(s.length / 2)], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s[s.length - 1], avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length) } }
type Sample = { kind: 'F3' | 'OTHER_ADVISORY'; granted: boolean; pid: number; ageMs: number; blockers: number[] }
async function poolProbe() { const t0 = Date.now(); await Promise.all(Array.from({ length: N }, () => root.$transaction(async () => { await root.$queryRawUnsafe('SELECT 1') }))); return Date.now() - t0 }
async function main() {
  console.log(`FIN_C6_PERF17_FINAL START ${RUN} N=${N}`)
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 P17', updatedAt: now } })
  await root.user.create({ data: { id: adminId, email: `${adminId}@invalid`, name: 'C6 P17', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: adminId, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 P17 income', type: 'income', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 P17', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6P17-${RUN}`.slice(0, 120), contactId, title: 'C6 P17', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6P17-${id}`, name: 'C6 P17', contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  console.log(`PERF17F_POOL_PROBE_CONCURRENT_N${N}_EMPTY_TX_MS=${await poolProbe()}`)
  let roundNo = 0
  for (const label of ['cold', 'warm']) {
    roundNo += 10
    const stages = Array.from({ length: N }, (_, i) => `${id}-${label}-${i}`)
    for (const sid of stages) await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '10000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
    const roundStart = new Date(), samples: Sample[] = []; let timerBusy = false, total = 0
    const timer = setInterval(async () => { if (timerBusy) return; timerBusy = true; try {
      const rows = await sampler.$queryRawUnsafe<Array<{ pid: number; classid: string; objid: string; granted: boolean; blockers: number[]; age_ms: number }>>(`SELECT a.pid, l.classid::text AS classid, l.objid::text AS objid, l.granted, pg_blocking_pids(a.pid) AS blockers, COALESCE(EXTRACT(EPOCH FROM (clock_timestamp()-a.xact_start))*1000,0)::float AS age_ms FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid AND l.locktype='advisory' WHERE a.datname=current_database() AND a.pid <> pg_backend_pid()`)
      for (const r of rows) { samples.push({ kind: r.classid === '19261216' && r.objid === '45' ? 'F3' : 'OTHER_ADVISORY', granted: r.granted, pid: r.pid, blockers: r.blockers || [], ageMs: Math.round(Number(r.age_ms)) }); total++ }
    } catch {} finally { timerBusy = false } }, 25)
    const cpu0 = process.cpuUsage(); let lagMax = 0, lagSum = 0, lagN = 0, lastTick = Date.now(); const lagTimer = setInterval(() => { const t = Date.now(); const drift = Math.max(0, t - lastTick - 10); lagMax = Math.max(lagMax, drift); lagSum += drift; lagN++; lastTick = t }, 10)
    const t = Date.now(); const res = await Promise.allSettled(stages.map((sid, i) => projectPayments.recordPayment(sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: `${RUN}-${label}-${i}-perf17-0001`, description: `C6 P17 ${label} ${i}` }, adminId))); const ms = Date.now() - t
    clearInterval(lagTimer); await new Promise(r => setTimeout(r, 80)); clearInterval(timer)
    const cpu = process.cpuUsage(cpu0); const ok = res.filter(r => r.status === 'fulfilled').length; const errs = res.filter(r => r.status === 'rejected').map(r => err((r as PromiseRejectedResult).reason))
    console.log(`PERF17F_ROUND label=${label} elapsedMs=${ms} ok=${ok} fail=${N - ok} cpuUserMs=${Math.round(cpu.user / 1000)} cpuSysMs=${Math.round(cpu.system / 1000)} lagMaxMs=${Math.round(lagMax)} lagAvgMs=${(lagSum / Math.max(1, lagN)).toFixed(1)} samples=${total}`)
    for (const e of errs) console.log(`PERF17F_ERROR label=${label} error=${e}`)
    for (const kind of ['F3', 'OTHER_ADVISORY'] as const) for (const granted of [false, true]) {
      const s = samples.filter(x => x.kind === kind && x.granted === granted); const ages = s.map(x => x.ageMs)
      if (s.length) console.log(`PERF17F_ADVISORY label=${label} kind=${kind} granted=${granted} observations=${s.length} ageMs=${JSON.stringify(stats(ages))} distinctWaitPids=${new Set(s.map(x => x.pid)).size} blockers=${[...new Set(s.flatMap(x => x.blockers))].length ? [...new Set(s.map(x => x.blockers[0]).filter(Boolean))].slice(0, 10).length : 0}`)
    }
    const cmds = await root.financialCommand.findMany({ where: { projectId: id, commandType: 'CLIENT_RECEIPT', createdAt: { gte: roundStart }, completedAt: { not: null } }, select: { createdAt: true, completedAt: true } })
    const durs = cmds.map(c => c.completedAt!.getTime() - c.createdAt.getTime())
    console.log(`PERF17F_COMMAND label=${label} commands=${cmds.length} dbCreatedToCompletedMs=${JSON.stringify(stats(durs))}`)
  }
  console.log('FIN_C6_PERF17_FINAL COMPLETE')
}
main().catch(e => { console.error('FIN_C6_PERF17_FINAL FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await sampler.$disconnect() } catch {} try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
