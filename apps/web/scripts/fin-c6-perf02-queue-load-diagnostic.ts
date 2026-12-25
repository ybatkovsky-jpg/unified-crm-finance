/** C6-PERF-02 load diagnostic (tests-only, no product change): N fresh-actor writers queued behind U0 holder; measure budget/P2028. */
import { PrismaClient } from '@prisma/client'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_PERF02Q_RUN || `c6perf02q-${Date.now()}`, now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PERF02Q_ASSERT: ${m}`) }
function err(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function holder(seconds: number) { return root.$transaction(async tx => { await tx.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`); await tx.$queryRawUnsafe(`SELECT 1 FROM pg_sleep($1)`, seconds); return true }, { timeout: 15000 }) }
async function waiter(actorId: string) { const t = Date.now(); try { await root.$transaction(async tx => { const a = await lockFreshActorForUpdate(tx, actorId); if (!a) throw new Error('no fresh actor') }); return { ok: true, ms: Date.now() - t, err: '' } } catch (e) { return { ok: false, ms: Date.now() - t, err: err(e) } } }
function stats(xs: number[]) { const s = [...xs].sort((a, b) => a - b); return { min: s[0], median: s[Math.floor(s.length / 2)], max: s[s.length - 1] } }
async function main() {
  console.log(`FIN_C6_PERF02_QUEUE START ${RUN}`)
  const actorId = `${RUN}-admin`
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 PERFQ admin', updatedAt: now } })
  await root.user.create({ data: { id: actorId, email: `${actorId}@invalid`, name: 'C6 PERFQ admin', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: actorId, roleId: `${RUN}-role` } })
  const N = 8
  // Queue inside budget: U0 holder 4.2s; 8 independent waiters should all succeed after holder releases, before/around 5s.
  let h = holder(4.2); await new Promise(r => setTimeout(r, 250)); const inside = await Promise.all(Array.from({ length: N }, () => waiter(actorId))); await h
  assert(inside.every(r => r.ok), `8 waiters inside budget: all ok (${inside.map(r => r.ok + ':' + r.err.slice(0, 50)).join(' | ')})`)
  const si = stats(inside.map(r => r.ms)); assert(si.min >= 3000 && si.max < 5000, `inside-budget waiters durations ${JSON.stringify(si)}`)
  console.log(`C6_PERF02_QUEUE${N}_HOLD4200MS_ALL_OK lat=${JSON.stringify(si)}`)
  // Queue beyond budget: U0 holder 5.4s; 8 waiters exhaust default 5s interactive timeout while waiting.
  h = holder(5.4); await new Promise(r => setTimeout(r, 250)); const outside = await Promise.all(Array.from({ length: N }, () => waiter(actorId))); await h
  assert(outside.every(r => !r.ok && /Transaction already closed|P2028|expired/i.test(r.err)), `8 waiters beyond budget: all P2028/timeout (${outside.map(r => r.err.slice(0, 60)).join(' | ')})`)
  const so = stats(outside.map(r => r.ms)); assert(so.min >= 4500 && so.max < 6500, `outside-budget waiters durations ${JSON.stringify(so)}`)
  console.log(`C6_PERF02_QUEUE${N}_HOLD5400MS_ALL_P2028_TIMEOUT lat=${JSON.stringify(so)}`)
  console.log('C6_PERF02_QUEUE_LOAD_U0_LOCK_WAIT_DIAGNOSTIC_PASS')
  console.log('FIN_C6_PERF02_QUEUE PASS')
}
main().catch(e => { console.error('FIN_C6_PERF02_QUEUE FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
