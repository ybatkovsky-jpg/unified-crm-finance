/** C6-PERF-02: unkeyed timeout rolls back, keyed timeout recovers once, replay adds no rows. */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C6_PERF02R_RUN || `c6perf02r-${Date.now()}`, now = new Date()
const adminId = `${RUN}-admin`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PERF02R_ASSERT: ${m}`) }
function err(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function holder(kind: 'u0' | 'f3', seconds: number) { return root.$transaction(async tx => { await tx.$queryRawUnsafe(kind === 'u0' ? `SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))` : `SELECT 1 FROM pg_advisory_xact_lock(19261216,45)`); await tx.$queryRawUnsafe(`SELECT 1 FROM pg_sleep($1)`, seconds); return true }, { timeout: 15000 }) }
async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '')
  assert(['127.0.0.1', 'localhost'].includes(url.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(url.pathname)
    && !url.search && !url.hash && await root.project.count() === 0, 'requires empty local test database')
  console.log(`FIN_C6_PERF02_RECORD START ${RUN}`)
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C6 PERFR admin', updatedAt: now } })
  await root.user.create({ data: { id: adminId, email: `${adminId}@invalid`, name: 'C6 PERFR admin', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: adminId, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 PERFR income', type: 'income', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 PERFR', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6PR-${RUN}`.slice(0, 120), contactId, title: 'C6 PERFR', amount: '200000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6PR-${id}`, name: 'C6 PERFR', contractId, contactId, contractAmount: '200000.00', managerId: adminId, updatedAt: now } })
  async function stage(tag: string) { const sid = `${id}-${tag}`; await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } }); return sid }
  async function counts() { return { tx: await root.transaction.count({ where: { projectId: id } }), cmd: await root.financialCommand.count({ where: { projectId: id } }), income: await root.transaction.count({ where: { projectId: id, type: 'income' } }) } }
  for (const [kind, sid] of [['u0', await stage('u0')], ['f3', await stage('f3')]] as const) {
    const key = `${RUN}-${kind}-payment-0001`, amount = 1000
    const h = holder(kind, 6.5); await new Promise(r => setTimeout(r, 250))
    const start = Date.now(); let failure = ''
    try { await projectPayments.recordPayment(sid, { amount, paymentMethod: 'bank', description: `C6 PERFR ${kind} timed out` }, adminId) } catch (e) { failure = err(e) }
    const ms = Date.now() - start; await h
    assert(/Transaction already closed|P2028|expired/i.test(failure), `${kind} contention: recordPayment fails P2028 during lock wait (${failure.slice(0, 220)})`)
    const c0 = await counts(); assert(c0.tx === (kind === 'f3' ? 1 : 0) && c0.cmd === (kind === 'f3' ? 1 : 0), `${kind} failed attempt rolled back without partial rows (${JSON.stringify(c0)})`)
    const second = holder(kind, 6.5); await new Promise(r => setTimeout(r, 250))
    const keyedStart = Date.now()
    let firstRetry = ''
    try { await projectPayments.recordPayment(sid, { amount, paymentMethod: 'bank', idempotencyKey: key, description: `C6 PERFR ${kind} timed out` }, adminId) } catch (e) { firstRetry = err(e) }
    const keyedMs = Date.now() - keyedStart
    await second
    assert(!firstRetry && keyedMs >= 5000, `${kind} keyed request under contention (${keyedMs}ms): ${firstRetry.slice(0, 200)}`)
    console.log(`C6_PERF02_${kind}_KEYED_CONTENTION_MS=${keyedMs}`)
    const c1 = await counts(); assert(c1.tx === (kind === 'f3' ? 2 : 1) && c1.cmd === (kind === 'f3' ? 2 : 1), `${kind} retry creates exactly one new tx/command`)
    const replay = await projectPayments.recordPayment(sid, { amount, paymentMethod: 'bank', idempotencyKey: key, description: `C6 PERFR ${kind} timed out` }, adminId); const c2 = await counts()
    assert(c2.tx === c1.tx && c2.cmd === c1.cmd, `${kind} same-key replay after success adds no rows`)
    const st = await root.projectPayment.findUniqueOrThrow({ where: { id: sid }, select: { receivedAmount: true, status: true } })
    assert(Number(st.receivedAmount) === amount && st.status === 'partial', `${kind} final stage received1000 partial (${st.receivedAmount}/${st.status})`)
    console.log(`C6_PERF02_RECORD_${kind.toUpperCase()}_P2028_AFTER_${ms}MS_ROLLBACK_NO_PARTIAL_SAME_KEY_RETRY_ONCE_PASS`)
  }
  console.log('C6_PERF02_RECORDPAYMENT_U0_F3_P2028_ROLLBACK_RETRY_DIAGNOSTIC_PASS')
  console.log('FIN_C6_PERF02_RECORD PASS')
}
main().catch(e => { console.error('FIN_C6_PERF02_RECORD FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
