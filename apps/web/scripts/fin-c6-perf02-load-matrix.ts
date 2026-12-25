/** C6-PERF-02 PERF-14..18/20: recordPayment concurrency matrix N=1..50, 3 runs each, same vs different projects, all failures preserved, N8 failed-key retry. */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_PERF02M_RUN || `c6perf02m-${Date.now()}`, now = new Date(), adminId = `${RUN}-admin`
const NS = (process.env.C6_PERF02M_NS || '1,2,4,5,6,7,8,10,20,50').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0)
function err(e: unknown) { return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 220) }
function stats(xs: number[]) { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; return { min: s[0], p50: q(0.5), p95: q(0.95), max: s[s.length - 1], avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length) } }
async function makeStage(tag: string, projectId: string, contactId: string, contractId: string, contractAmount: string) {
  const sid = `${tag}-stage`
  await root.projectPayment.create({ data: { id: sid, projectId, paymentType: 'other', plannedPercent: 0, plannedAmount: contractAmount, receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return sid
}
async function makeProject(tag: string) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C6 PERFM ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6PM-${tag}-${RUN}`.slice(0, 120), contactId, title: 'C6 PERFM', amount: '10000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6PM-${tag}-${RUN}`.slice(0, 120), name: `C6 PERFM ${tag}`, contractId, contactId, contractAmount: '10000.00', managerId: adminId, updatedAt: now } })
  return { id, contactId, contractId }
}
let runSeq = 0
async function runProfile(N: number, repeat: number, crossProject: boolean) {
  const tag = `p${N}-r${repeat}-${crossProject ? 'cross' : 'same'}`, jobs: Array<{ sid: string; key: string; idx: number; projectId: string }> = []
  if (!crossProject) {
    const p = await makeProject(tag)
    for (let i = 0; i < N; i++) jobs.push({ sid: await makeStage(`${p.id}-s${i}`, p.id, p.contactId, p.contractId, '10000.00'), key: `${tag}-pay-${i}-${RUN}`.slice(0, 128), idx: i, projectId: p.id })
  } else {
    for (let i = 0; i < N; i++) { const p = await makeProject(`${tag}-${i}`); jobs.push({ sid: await makeStage(`${p.id}-s0`, p.id, p.contactId, p.contractId, '10000.00'), key: `${tag}-pay-${i}-${RUN}`.slice(0, 128), idx: i, projectId: p.id }) }
  }
  const t0 = Date.now(); const results = await Promise.allSettled(jobs.map(j => (async () => { const s = Date.now(); try { await projectPayments.recordPayment(j.sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: j.key, description: `C6 PERFM ${tag}` }, adminId); return Date.now() - s } catch (er) { const e: any = er; e.__latency = Date.now() - s; throw e } })()))
  const total = Date.now() - t0, okLat: number[] = [], failLat: number[] = [], failed: Array<{ job: typeof jobs[number]; reason: string; latency: number }> = []
  let ok = 0
  results.forEach((r, i) => { if (r.status === 'fulfilled') { ok++; okLat.push(r.value) } else { const e: any = r.reason; const latency = typeof e.__latency === 'number' ? e.__latency : 0; failLat.push(latency); failed.push({ job: jobs[i], reason: err(e), latency }) } })
  const totalFailed = failed.length
  console.log(`PERF02_MATRIX profile=${crossProject ? 'CROSS' : 'SAME'} N=${N} run=${repeat} ok=${ok} fail=${totalFailed} totalMs=${total} okLat=${JSON.stringify(stats(okLat))} failLat=${JSON.stringify(stats(failLat))}`)
  for (const f of failed) console.log(`PERF02_FAILED_RUN profile=${crossProject ? 'CROSS' : 'SAME'} N=${N} run=${repeat} idx=${f.job.idx} latencyMs=${f.latency} error=${f.reason}`)
  return { N, repeat, crossProject, ok, fail: totalFailed, total, okLat, failLat, failed, jobs, tag }
}
async function main() {
  console.log(`FIN_C6_PERF02_MATRIX START ${RUN} NS=${NS.join(',')}`)
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 PERFM admin', updatedAt: now } })
  await root.user.create({ data: { id: adminId, email: `${adminId}@invalid`, name: 'C6 PERFM admin', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: adminId, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 PERFM income', type: 'income', isActive: true, updatedAt: now } })
  const summaries: any[] = []; let retryCandidate: any = null
  for (const cross of [false, true]) for (const N of cross ? [4, 8] : NS) for (let r = 1; r <= 3; r++) { const s = await runProfile(N, r, cross); summaries.push({ ...s, failed: undefined, jobs: undefined }); if (!cross && N === 8 && r === 1) retryCandidate = s }
  // PERF-18: retry the failed N=8 commands from original run with the original idempotency keys.
  if (retryCandidate && retryCandidate.failed.length) console.log(`PERF02_N8_RETRY_START failed=${retryCandidate.failed.length}`)
  for (const f of retryCandidate?.failed ?? []) {
    const s = Date.now(); let error = ''
    try { await projectPayments.recordPayment(f.job.sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: f.job.key, description: `C6 PERFM ${retryCandidate.tag}` }, adminId) } catch (e) { error = err(e) }
    const st = await root.projectPayment.findUniqueOrThrow({ where: { id: f.job.sid }, select: { receivedAmount: true } })
    console.log(`PERF02_N8_RETRY idx=${f.job.idx} sameKey=true latencyMs=${Date.now() - s} ok=${!error} received=${Number(st.receivedAmount)} error=${error}`)
  }
  console.log(`PERF02_MATRIX_SUMMARY profiles=${summaries.length} failedRuns=${summaries.filter(s => s.fail > 0).length}`)
  console.log('FIN_C6_PERF02_MATRIX COMPLETE')
}
main().catch(e => { console.error('FIN_C6_PERF02_MATRIX FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
