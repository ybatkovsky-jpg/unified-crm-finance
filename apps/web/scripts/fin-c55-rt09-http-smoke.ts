/** FIN-C.5.5.2 R04A — controlled concurrency of real user-management role revocation vs supplier advance. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c55rt09-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55_RT09_ASSERT: ${m}`) }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
type HttpResult = { status: number; json: any; text: string }
function cookieOf(r: Response) { const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} (${r.status})`); return cookieOf(r) }
async function call(path: string, body: unknown, cookie: string, method = 'POST'): Promise<HttpResult> { const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }); const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 300) } }

async function advisoryWaiters(): Promise<number> {
  const rows = await root.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
    WHERE l.locktype='advisory' AND NOT l.granted AND a.datname=current_database()`
  return rows[0]?.n ?? 0
}
async function waitFor(check: () => Promise<boolean>, timeoutMs: number, label: string) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) { if (await check()) return; await sleep(40) }
  throw new Error(`C55_RT09_TIMEOUT: ${label}`)
}

type Approver = { id: string; cookie: string }

async function main() {
  console.log(`FIN_C55_RT09_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const adminCookie = await login('admin@local', 'admin123')
  const directorRole = await root.role.findUniqueOrThrow({ where: { code: 'director' } })
  async function mkDirector(tag: string): Promise<Approver> {
    const id = `${RUN}-${tag}`, email = `${id}@local`.toLowerCase(), pass = `Temp-rt09-${tag}-123!`
    await root.user.create({ data: { id, email, name: `C55 RT09 ${tag}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: directorRole.id } })
    return { id, cookie: await login(email, pass) }
  }
  // A spare active director stays untouched so removing another director is allowed by user-management policy.
  const spare = await mkDirector('spare')
  assert(!!spare.id, 'spare director created')
  const supplierId = `${RUN}-supplier`
  await root.counterparty.create({ data: { id: supplierId, name: 'C55 RT09 supplier', type: 'supplier', updatedAt: now } })
  const projectId = `${RUN}-project`
  await root.project.create({ data: { id: projectId, externalNumber: `C55RT09-${RUN}`, name: 'C55 RT09 project', managerId: admin.id, updatedAt: now } })
  let seq = 0
  const nextKey = (tag: string) => { seq++; return `${RUN}-${tag}-${seq}-key` }
  async function newApproval(amount: number, description: string, approver: Approver) {
    const req = await call('/api/approvals', { type: 'supplier_advance', projectId, counterpartyId: supplierId, amount, description, comment: 'C55 RT09 request' }, adminCookie)
    assert(req.status === 201 && req.json?.data?.id, `approval request 201 (${req.status} ${req.text})`)
    const dec = await call(`/api/approvals/${req.json.data.id}/decide`, { decision: 'approved', comment: 'C55 RT09 approve' }, approver.cookie)
    assert(dec.status === 200 && dec.json?.data?.status === 'approved', `approval decide 200 (${dec.status} ${dec.text})`)
    return String(req.json.data.id)
  }
  const advanceCall = (approvalId: string, amount: number, description: string) => call('/api/finance-supplier-advances', { projectId, counterpartyId: supplierId, amount, idempotencyKey: nextKey('adv'), approvalId, description }, adminCookie)
  const txCount = () => root.transaction.count({ where: { projectId, source: 'supplier_advance' } })
  const revokeByUserApi = (approver: Approver) => call(`/api/users/${approver.id}`, { roleCodes: ['accountant'] }, adminCookie, 'PATCH')

  // A shared U0 gate lets the test choose which operation is first in the FIFO queue.
  async function openGate() {
    const gate = new PrismaClient()
    let acquiredResolve!: () => void
    const acquired = new Promise<void>(r => { acquiredResolve = r })
    let release!: () => void
    const held = new Promise<void>(r => { release = r })
    const gateTx = gate.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
      acquiredResolve()
      await held
    }, { timeout: 30000, maxWait: 10000 })
    gateTx.catch(() => undefined)
    await Promise.race([acquired, sleep(5000).then(() => { throw new Error('C55_RT09_TIMEOUT: U0 gate not acquired') })])
    await waitFor(async () => (await advisoryWaiters()) === 0, 3000, 'no waiters before first request')
    return {
      release, gateTx, gate,
    }
  }
  async function gatedPair(first: () => Promise<HttpResult>, second: () => Promise<HttpResult>): Promise<[HttpResult, HttpResult]> {
    const g = await openGate()
    let p1: Promise<HttpResult> | null = null, p2: Promise<HttpResult> | null = null
    try {
      p1 = first()
      await waitFor(async () => (await advisoryWaiters()) === 1, 8000, 'first request queued at U0')
      p2 = second()
      await waitFor(async () => (await advisoryWaiters()) === 2, 8000, 'second request queued behind first at U0')
      g.release()
      return await Promise.all([p1, p2])
    } finally {
      g.release()
      await Promise.allSettled([p1, p2])
      await g.gateTx.catch(() => undefined)
      await g.gate.$disconnect().catch(() => undefined)
    }
  }

  // RT09A — real PATCH /api/users/[id] role revocation is first in FIFO U0; advance is second.
  const dA = await mkDirector('directorA')
  const apA = await newApproval(3000, 'C55 RT09A advance', dA)
  const beforeA = await txCount()
  const [revA, advA] = await gatedPair(
    () => revokeByUserApi(dA),
    () => advanceCall(apA, 3000, 'C55 RT09A advance'),
  )
  assert(revA.status === 200, `RT09A revocation first 200 (${revA.status} ${revA.text})`)
  assert(advA.status === 409, `RT09A advance denied after revocation (${advA.status} ${advA.text})`)
  const apAAfter = await root.approvalRequest.findUniqueOrThrow({ where: { id: apA } })
  assert(apAAfter.status === 'approved' && apAAfter.consumedAt === null && await txCount() === beforeA, 'RT09A approval not consumed and no rows')
  console.log('C55_RT09A_REVOCATION_FIRST_ADVANCE_DENIED_APPROVAL_UNCONSUMED_PASS')

  // RT09B — real advance is first in FIFO U0; real revocation PATCH is second.
  const dB = await mkDirector('directorB')
  const apB = await newApproval(3100, 'C55 RT09B advance', dB)
  const beforeB = await txCount()
  const [advB, revB] = await gatedPair(
    () => advanceCall(apB, 3100, 'C55 RT09B advance'),
    () => revokeByUserApi(dB),
  )
  assert(advB.status === 201, `RT09B advance first 201 (${advB.status} ${advB.text})`)
  assert(revB.status === 200, `RT09B revocation second 200 (${revB.status} ${revB.text})`)
  const apBAfter = await root.approvalRequest.findUniqueOrThrow({ where: { id: apB } })
  const stillDirector = await root.userRole.count({ where: { userId: dB.id, roleId: directorRole.id } })
  assert(apBAfter.status === 'consumed' && apBAfter.consumedBy === admin.id && await txCount() === beforeB + 1, 'RT09B advance atomically posted before revocation')
  assert(stillDirector === 0, 'RT09B director role revoked after advance')
  console.log('C55_RT09B_ADVANCE_FIRST_THEN_ROLE_REVOKED_ATOMIC_PASS')

  // RT09C — direct DML role revocation without any artificial ApprovalRequest lock.
  // C1: advance is already in-flight (blocked at U0 gate); direct DML deletes the director role and commits;
  // releasing U0 lets the advance continue, and fresh decider-authority checks must deny it.
  const dC1 = await mkDirector('directorC1')
  const apC1 = await newApproval(3200, 'C55 RT09C direct dml in-flight', dC1)
  const beforeC1 = await txCount()
  const gC1 = await openGate()
  let advC1: Promise<HttpResult> | null = null
  try {
    advC1 = advanceCall(apC1, 3200, 'C55 RT09C direct dml in-flight')
    await waitFor(async () => (await advisoryWaiters()) === 1, 8000, 'RT09C advance queued at U0')
    const del = await root.$executeRawUnsafe(`DELETE FROM "UserRole" WHERE "userId"=$1 AND "roleId"=$2`, dC1.id, directorRole.id)
    assert(del === 1, 'RT09C direct DML deleted director role while advance was in flight')
    gC1.release()
    const res = await advC1
    assert(res.status === 409, `RT09C advance denied after direct DML revocation committed in flight (${res.status} ${res.text})`)
  } finally {
    gC1.release(); await Promise.allSettled([advC1]); await gC1.gateTx.catch(() => undefined); await gC1.gate.$disconnect().catch(() => undefined)
  }
  const apC1After = await root.approvalRequest.findUniqueOrThrow({ where: { id: apC1 } })
  assert(apC1After.status === 'approved' && apC1After.consumedAt === null && await txCount() === beforeC1, 'RT09C direct-DML-revoked decider leaves approval unconsumed/no rows')
  console.log('C55_RT09C_DIRECT_DML_ROLE_REVOCATION_WHILE_IN_FLIGHT_DENIED_NO_APPROVAL_LOCK_PASS')

  // C2: advance commits first, then direct DML removes the role — the posted advance stays valid; no retroactive rollback.
  const dC2 = await mkDirector('directorC2')
  const apC2 = await newApproval(3300, 'C55 RT09C advance first then dml', dC2)
  const beforeC2 = await txCount()
  const advC2 = await advanceCall(apC2, 3300, 'C55 RT09C advance first then dml')
  assert(advC2.status === 201, `RT09C advance first 201 (${advC2.status} ${advC2.text})`)
  await root.$executeRawUnsafe(`DELETE FROM "UserRole" WHERE "userId"=$1 AND "roleId"=$2`, dC2.id, directorRole.id)
  assert(await txCount() === beforeC2 + 1 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: apC2 } })).status === 'consumed', 'RT09C posted advance remains valid after later direct DML revocation')
  console.log('C55_RT09C_ADVANCE_FIRST_THEN_DIRECT_DML_ROLE_REVOKE_PASS')

  // C3: uncontrolled direct-DML race (no test gate, no ApprovalRequest lock). Each outcome must be internally consistent.
  let won = 0, denied = 0
  for (let i = 0; i < 4; i++) {
    const amount = 3400 + i
    const dRace = await mkDirector(`directorRace${i}`)
    const ap = await newApproval(amount, `C55 RT09C race ${i}`, dRace)
    const before = await txCount()
    const [advRes] = await Promise.all([
      advanceCall(ap, amount, `C55 RT09C race ${i}`),
      root.$executeRawUnsafe(`DELETE FROM "UserRole" WHERE "userId"=$1 AND "roleId"=$2`, dRace.id, directorRole.id),
    ])
    const row = await root.approvalRequest.findUniqueOrThrow({ where: { id: ap } })
    if (advRes.status === 201) {
      assert(row.status === 'consumed' && await txCount() === before + 1, `RT09C race ${i}: success is consistent (consumed, one row)`)
      won++
    } else {
      assert(advRes.status === 409 && row.consumedAt === null && await txCount() === before, `RT09C race ${i}: denial is consistent (unconsumed, no rows)`)
      denied++
    }
  }
  console.log(`C55_RT09C_UNCONTROLLED_DIRECT_DML_CONCURRENCY_CONSISTENT_PASS won=${won} denied=${denied} total=4`)

  console.log('FIN_C55_RT09_HTTP PASS')
}
main().catch(e => { console.error('FIN_C55_RT09_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
