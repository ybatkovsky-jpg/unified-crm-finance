/** C6-PERF-02 controlled diagnostic (no product change): U0 advisory lock wait alone consumes Prisma 5s interactive transaction budget. */
import { PrismaClient } from '@prisma/client'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_PERF02_RUN || `c6perf02-${Date.now()}`, now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PERF02_ASSERT: ${m}`) }
function err(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function holder(seconds: number) {
  return root.$transaction(async tx => {
    await tx.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`)
    await tx.$queryRawUnsafe(`SELECT 1 FROM pg_sleep($1)`, seconds)
    return 'holder-released'
  }, { timeout: 15000 })
}
async function main() {
  console.log(`FIN_C6_PERF02_DIAG START ${RUN}`)
  const actorId = `${RUN}-admin`
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 PERF admin', updatedAt: now } })
  await root.user.create({ data: { id: actorId, email: `${actorId}@invalid`, name: 'C6 PERF admin', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: actorId, roleId: `${RUN}-role` } })
  // Control: 3s U0 hold, waiter default interactive tx budget should succeed (~3s).
  const hc = holder(3); await new Promise(r => setTimeout(r, 250))
  const c0 = Date.now(); await root.$transaction(async tx => { const a = await lockFreshActorForUpdate(tx, actorId); assert(!!a, 'control waiter got fresh actor') }); const cMs = Date.now() - c0; await hc
  assert(cMs >= 2000 && cMs < 5000, `control wait ~3s completes inside 5s budget (${cMs}ms)`)
  console.log(`C6_PERF02_CONTROL_U0_WAIT_3S_FRESH_ACTOR_TX_OK_MS=${cMs}`)
  // Experimental: 5.5s U0 hold; waiter default interactive tx timeout (5000ms) is exhausted by lock wait alone.
  const he = holder(5.5); await new Promise(r => setTimeout(r, 250))
  const e0 = Date.now(); let failure = ''
  try { await root.$transaction(async tx => { await lockFreshActorForUpdate(tx, actorId) }) } catch (e) { failure = err(e) } const eMs = Date.now() - e0; await he
  assert(/Transaction already closed|P2028|expired/i.test(failure), `5.5s U0 wait alone yields P2028/default tx timeout (${failure.slice(0, 260)})`)
  assert(eMs < 6500, `waiter failure occurs near 5s budget plus client overhead (${eMs}ms)`)
  console.log(`C6_PERF02_EXPERIMENT_U0_WAIT_5_5S_ALONE_EXHAUSTS_5S_TX_TIMEOUT_MS=${eMs}`)
  console.log('C6_PERF02_U0_LOCK_WAIT_CAN_CONSUME_DEFAULT_INTERACTIVE_TRANSACTION_BUDGET_PASS')
  console.log('FIN_C6_PERF02_DIAG PASS')
}
main().catch(e => { console.error('FIN_C6_PERF02_DIAG FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
