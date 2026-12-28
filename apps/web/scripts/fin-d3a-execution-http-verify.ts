/**
 * FIN-D.3A actual HTTP verification: real broker (signed claim-execution grants),
 * real Next production server, cookies/session/RBAC, replay and failure paths.
 *
 * FIN-D.3A-REMEDIATION-02 (D3A-R04): the Next server connects as a login role that is a
 * member of the restricted crm_finance_runtime role; broker and issuer keep their own
 * restricted login roles. Login remains delegated to the trusted broker.
 * Requires an isolated DB and an existing .next production build.
 */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { PrismaClient } from '@prisma/client'
import { generateKeyPair, exportPKCS8, exportSPKI } from 'jose'
import { hashPassword } from '@/lib/auth/password'
import { makeClaimSettlement, makeProjectFixture } from './d3a-verify-helpers'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { disconnectPrisma } from '@/lib/db/prisma'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const root = new PrismaClient({ datasourceUrl: database.toString() })
const issuer = 'crm-d3a-http-issuer'
const audience = 'crm-d3a-http-users'
const clients: PrismaClient[] = []
const roles: string[] = []
let broker: ChildProcess | undefined
let nextServer: ChildProcess | undefined
let brokerLog = ''
let nextLog = ''

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const marker = (name: string, detail = '') => console.log(`${name}_PASS${detail ? ': ' + detail : ''}`)

async function freePort() {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') { server.close(); reject(new Error('NO_FREE_PORT')); return }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

async function loginRole(group: string) {
  const role = `crm_d3a_http_${randomBytes(5).toString('hex')}`
  const password = randomBytes(24).toString('hex')
  await root.$executeRawUnsafe(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD '${password}'`)
  roles.push(role)
  await root.$executeRawUnsafe(`GRANT ${group} TO "${role}"`)
  const url = new URL(database); url.username = role; url.password = password
  const client = new PrismaClient({ datasourceUrl: url.toString() })
  clients.push(client)
  return { url: url.toString(), client }
}

async function spawnBroker(env: NodeJS.ProcessEnv, cwd: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/trusted-auth-service.ts'], {
    cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', chunk => { brokerLog = (brokerLog + String(chunk)).slice(-20000) })
  child.stderr?.on('data', chunk => { brokerLog = (brokerLog + String(chunk)).slice(-20000) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('BROKER_START_TIMEOUT: ' + brokerLog.slice(-500))), 20000)
    child.once('exit', code => { clearTimeout(timer); reject(new Error('BROKER_EXIT ' + code + ': ' + brokerLog.slice(-500))) })
    const check = () => {
      const match = brokerLog.match(/Trusted auth service ready (\d+)/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    }
    child.stdout?.on('data', check)
  })
  return { child, port }
}

async function spawnNext(port: number, env: NodeJS.ProcessEnv, cwd: string) {
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', chunk => { nextLog = (nextLog + String(chunk)).slice(-20000) })
  child.stderr?.on('data', chunk => { nextLog = (nextLog + String(chunk)).slice(-20000) })
  return child
}

async function waitNext(port: number) {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/login`, { redirect: 'manual', signal: AbortSignal.timeout(1500) })
      if (response.status < 500) return
    } catch { /* still starting */ }
    await sleep(300)
  }
  throw new Error('NEXT_START_TIMEOUT: ' + nextLog.slice(-1000))
}

async function stop(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null) return
  child.kill()
  await Promise.race([new Promise<void>(resolve => child.once('exit', () => resolve())), sleep(3000)])
  if (child.exitCode === null) {
    const { spawnSync } = await import('node:child_process')
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  }
}

async function main() {
  assert.equal(await root.claimCase.count(), 0, 'fresh isolated DB required for HTTP verification')
  const cwd = process.cwd()
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true })
  const publicPem = await exportSPKI(publicKey)
  const privatePem = await exportPKCS8(privateKey)
  const keyMaterial = randomBytes(32)
  const keyVersion = `d3a-http-${randomUUID().slice(0, 8)}`
  const nowSec = Math.floor(Date.now() / 1000)
  await root.$executeRawUnsafe(`UPDATE crm_finance_guard.auth_keyver SET status='RETIRING', retire_at=COALESCE(retire_at, now()) WHERE status='ACTIVE'`)
  await root.$executeRawUnsafe(`INSERT INTO crm_finance_guard.auth_keyver (version, material, status, valid_from, valid_until)
    VALUES ('${keyVersion}', decode('${keyMaterial.toString('hex')}','hex'), 'ACTIVE', to_timestamp(${nowSec - 60}), to_timestamp(${nowSec + 3600}))`)

  // Restricted runtime cannot sign in or resolve sessions before the receipt cutover grants
  // the identity-guard EXECUTE privileges; the production cutover state is reproduced here.
  const cutover = await root.$queryRaw<Array<{ active: boolean }>>`
    SELECT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover) AS active`
  if (!cutover[0].active) await root.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')

  const runtimeRole = await loginRole('crm_finance_runtime')
  const runtimeIdentity = await runtimeRole.client.$queryRawUnsafe<Array<{ u: string; s: boolean }>>(
    'SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS s')
  assert.equal(runtimeIdentity[0]?.s, false, 'HTTP app role must be NOSUPERUSER')
  assert(runtimeIdentity[0]?.u.startsWith('crm_d3a_http_'), 'HTTP app role must be the runtime login')
  marker('D3A_HTTP_RUNTIME_ROLE', `app=${runtimeIdentity[0]?.u}, group=crm_finance_runtime`)

  const issuerRole = await loginRole('crm_trusted_session_issuer')
  const brokerRole = await loginRole('crm_finance_auth_broker')
  const brokerEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    AUTH_ISSUER_DATABASE_URL: issuerRole.url,
    AUTH_BROKER_DATABASE_URL: brokerRole.url,
    AUTH_TRUSTED_PRIVATE_KEY: privatePem,
    AUTH_TRUSTED_PUBLIC_KEY: publicPem,
    AUTH_ISSUER: issuer,
    AUTH_AUDIENCE: audience,
    AUTH_BROKER_PORT: '0',
    FIN_BROKER_HMAC_KEY: keyMaterial.toString('hex'),
    FIN_BROKER_KEY_VERSION: keyVersion,
    FIN_BROKER_KEY_VALID_FROM: String(nowSec - 60),
    FIN_BROKER_KEY_VALID_UNTIL: String(nowSec + 3600),
  }
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE']) if (process.env[name]) brokerEnv[name] = process.env[name]
  const brokerStarted = await spawnBroker(brokerEnv, cwd)
  broker = brokerStarted.child
  const brokerUrl = `http://127.0.0.1:${brokerStarted.port}`

  const port = await freePort()
  const nextEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'production', DATABASE_URL: runtimeRole.url, AUTH_SECRET: randomBytes(32).toString('hex'),
    SESSION_COOKIE_SECURE: 'false', AUTH_TRUSTED_PUBLIC_KEY: publicPem, AUTH_BROKER_URL: brokerUrl,
    AUTH_ISSUER: issuer, AUTH_AUDIENCE: audience, NEXT_TELEMETRY_DISABLED: '1',
    APP_URL: `http://127.0.0.1:${port}`,
    // REL-03-FIX-01: this harness exercises claims settlement execution; the
    // server it spawns must explicitly enable the pilot scope module.
    CRM_PILOT_CLAIMS_ENABLED: process.env.CRM_PILOT_CLAIMS_ENABLED ?? '1',
  }
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE']) if (process.env[name]) nextEnv[name] = process.env[name]
  if (process.env.NEXT_DIST_DIR) nextEnv.NEXT_DIST_DIR = process.env.NEXT_DIST_DIR
  nextServer = await spawnNext(port, nextEnv, cwd)
  await waitNext(port)
  const base = new URL(`http://127.0.0.1:${port}`)

  async function request(path: string, method: string, cookie: string | null, body?: unknown, key?: string) {
    const response = await fetch(new URL(path, base), {
      method, redirect: 'manual', signal: AbortSignal.timeout(20000),
  headers: {
  ...(cookie ? { Cookie: cookie } : {}),
  Origin: base.origin,
  ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    let payload: any = null
    try { payload = text ? JSON.parse(text) : null } catch { payload = { raw: text.slice(0, 500) } }
    return { status: response.status, data: payload, headers: response.headers }
  }

  const roleCache = new Map<string, string>()
  async function roleId(code: string) {
    const cached = roleCache.get(code); if (cached) return cached
    const role = await root.role.upsert({ where: { code }, update: {}, create: { id: randomUUID(), code, name: code, updatedAt: new Date() } })
    roleCache.set(code, role.id); return role.id
  }
  const password = randomBytes(24).toString('hex')
  const passwordHash = await hashPassword(password)
  const users: Record<string, { id: string; email: string; cookie: string }> = {}
  for (const [name, roleCode] of [['manager', 'manager_designer'], ['director', 'director'], ['accountant', 'accountant'], ['accountant2', 'accountant'], ['admin', 'admin']] as const) {
    const id = randomUUID(); const email = `d3a-http-${randomUUID().slice(0, 8)}-${name}@invalid`
    await root.user.create({ data: { id, email, name, passwordHash, updatedAt: new Date() } })
    await root.userRole.create({ data: { userId: id, roleId: await roleId(roleCode) } })
    const login = await request('/api/auth/login', 'POST', null, { email, password })
    assert.equal(login.status, 200, `login ${name}: ${JSON.stringify(login.data)}`)
    const cookie = login.headers.get('set-cookie')?.match(/pro_session=[^;]+/)?.[0]
    assert(cookie, `cookie for ${name}`)
    users[name] = { id, email, cookie }
  }
  const envFixture = { run: randomUUID().slice(0, 8), userIds: { manager: users.manager.id, director: users.director.id, accountant: users.accountant.id } }
  const fixture = async (opts: { lines?: any[] } = {}) => {
    const project = await makeProjectFixture(root, envFixture)
    const claim = await makeClaimSettlement(root, envFixture, project, { lines: opts.lines })
    return { ...project, claimId: claim.claimId, settlementId: claim.settlementId, lineSpecs: claim.lineSpecs }
  }

  // D3A-HTTP-01: authentication/RBAC/validation.
  {
    const fx = await fixture()
    const endpoint = `/api/claims/${fx.claimId}/settlements/${fx.settlementId}/execute`
    const key = `d3a-http-rbac-${randomUUID().slice(0, 12)}`
    assert.equal((await request(endpoint, 'POST', null, { expectedVersion: 2 }, key)).status, 401)
    assert.equal((await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 })).status, 400)
    assert.equal((await request(endpoint, 'POST', users.admin.cookie, { expectedVersion: 2 }, key)).status, 403)
    assert.equal((await request(endpoint, 'POST', users.director.cookie, { expectedVersion: 2 }, key)).status, 403)
    assert.equal((await root.claimFinancialEffect.count({ where: { settlementId: fx.settlementId } })), 0)
    marker('D3A_HTTP_AUTH_RBAC')
  }

  // D3A-HTTP-02: real execute through broker grant, lost response/replay, changed payload/actor.
  {
    const fx = await fixture()
    const endpoint = `/api/claims/${fx.claimId}/settlements/${fx.settlementId}/execute`
    const key = `d3a-http-exec-${randomUUID().slice(0, 12)}`
    const executed = await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 }, key)
    assert.equal(executed.status, 201, JSON.stringify(executed.data))
    assert.equal(executed.data.replayed, false)
    assert.equal(executed.data.data.settlement.status, 'EXECUTED')
    assert.equal(executed.data.data.effects.length, 1)
    const effectId = executed.data.data.effects[0].id
    const replay = await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 }, key)
    assert.equal(replay.status, 200, JSON.stringify(replay.data))
    assert.equal(replay.data.replayed, true)
    assert.equal(replay.data.data.effects[0].id, effectId)
    assert.equal((await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 3 }, key)).status, 409)
    assert.equal((await request(endpoint, 'POST', users.accountant2.cookie, { expectedVersion: 2 }, key)).status, 409)
    const stored = await root.claimSettlement.findUniqueOrThrow({ where: { id: fx.settlementId } })
    assert.equal(stored.status, 'EXECUTED')
    marker('D3A_HTTP_EXECUTE_REPLAY')
  }

  // D3A-HTTP-03: unsupported effect is rejected before any write.
  {
    const fx = await fixture({ lines: [{ kind: 'ADDITIONAL_MATERIAL', amountKopecks: 1_000_000n, binding: { sourceMode: 'CLAIM_COST' } }] })
    const endpoint = `/api/claims/${fx.claimId}/settlements/${fx.settlementId}/execute`
    const response = await request(endpoint, 'POST', users.accountant2.cookie, { expectedVersion: 2 }, `d3a-http-unsupported-${randomUUID().slice(0, 12)}`)
    assert.equal(response.status, 409, JSON.stringify(response.data))
    assert.equal(await root.claimFinancialEffect.count({ where: { settlementId: fx.settlementId } }), 0)
    assert.equal(await root.claimSettlement.findUniqueOrThrow({ where: { id: fx.settlementId } }).then(row => row.status), 'APPROVED')
    marker('D3A_HTTP_UNSUPPORTED')
  }

  // D3A-HTTP-04: closed period rejected; reopen then the same key succeeds exactly once.
  {
    const fx = await fixture()
    const endpoint = `/api/claims/${fx.claimId}/settlements/${fx.settlementId}/execute`
    const key = `d3a-http-period-${randomUUID().slice(0, 12)}`
    const periodKey = fx.periodKey
    await root.$executeRawUnsafe(`INSERT INTO "PeriodClose" (id, period, "isClosed", "isReopened", "closedBy", "closedAt", "createdAt", "updatedAt")
      VALUES ('${randomUUID()}', '${periodKey}', true, false, '${users.director.id}', now(), now(), now())`)
    const closed = await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 }, key)
    assert.equal(closed.status, 409, JSON.stringify(closed.data))
    assert.equal((await root.claimSettlement.findUniqueOrThrow({ where: { id: fx.settlementId } })).status, 'APPROVED')
    await root.$executeRawUnsafe(`UPDATE "PeriodClose" SET "isClosed"=false, "isReopened"=true, "reopenedBy"='${users.director.id}', "reopenedAt"=now(), reason='D3A HTTP reopen', "updatedAt"=now() WHERE period='${periodKey}' AND "isClosed"`)
    const executed = await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 }, key)
    assert.equal(executed.status, 201, JSON.stringify(executed.data))
    const replay = await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 }, key)
    assert.equal(replay.status, 200); assert.equal(replay.data.replayed, true)
    marker('D3A_HTTP_CLOSED_PERIOD')
  }

  // D3A-HTTP-05: revoked session loses access even for a fresh execution attempt.
  {
    const fx = await fixture()
    const endpoint = `/api/claims/${fx.claimId}/settlements/${fx.settlementId}/execute`
    await root.refreshToken.updateMany({ where: { userId: users.accountant2.id, revokedAt: null }, data: { revokedAt: new Date() } })
    const revoked = await request(endpoint, 'POST', users.accountant2.cookie, { expectedVersion: 2 }, `d3a-http-revoked-${randomUUID().slice(0, 12)}`)
    assert.equal(revoked.status, 401, JSON.stringify(revoked.data))
    assert.equal(await root.claimFinancialEffect.count({ where: { settlementId: fx.settlementId } }), 0)
    marker('D3A_HTTP_SESSION_REVOKED')
  }

  // D3B: existing FIN-C supplier evidence and mixed corrections through actual restricted Next.
  {
    const project = await makeProjectFixture(root, envFixture)
    await root.category.create({ data: { id: randomUUID(), name: 'D3B HTTP expense', type: 'expense', isActive: true, updatedAt: new Date() } })
    const supplier = await root.counterparty.create({ data: { id: randomUUID(), name: 'D3B HTTP supplier', type: 'supplier', updatedAt: new Date() } })
    const description = 'Возмещение поставщика'
    const approval = await requestSupplierAdvanceApproval({ projectId: project.project.id, counterpartyId: supplier.id, amount: 60000, description }, users.admin.id)
    await decideFinancialApproval(approval.id, 'approved', users.director.id)
    const advance = await financeSupplierCredits.createAdvance({ projectId: project.project.id, counterpartyId: supplier.id, amount: 60000,
      idempotencyKey: `d3b-http-advance-${randomUUID()}`, approvalId: approval.id, description }, users.admin.id)
    const refund = await financeSupplierCredits.refundSupplierCredit(advance.creditId, { amount: 30000, idempotencyKey: `d3b-http-refund-${randomUUID()}`, date: project.businessDate, description }, users.admin.id)
    const claim = await makeClaimSettlement(root, envFixture, project, { lines: [
      { kind: 'REVENUE_CORRECTION', amountKopecks: 5_000_000n, binding: { originalRevenueRecognitionId: project.originalRevenueId } },
      { kind: 'COST_CORRECTION', amountKopecks: 3_000_000n, binding: { originalCostRecognitionId: project.originalCostRecognitionId, compensationCashDocumentId: refund.cashDocumentId } },
    ] })
    const endpoint = `/api/claims/${claim.claimId}/settlements/${claim.settlementId}/execute`
    const key = `d3b-http-mixed-${randomUUID()}`
    assert.equal((await request(endpoint, 'POST', users.director.cookie, { expectedVersion: 2 }, key)).status, 403)
    const executed = await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 }, key)
    assert.equal(executed.status, 201, JSON.stringify(executed.data))
    assert.deepEqual(new Set(executed.data.data.effects.map((effect: { kind: string }) => effect.kind)), new Set(['REVENUE_CORRECTION', 'COST_CORRECTION']))
    const replay = await request(endpoint, 'POST', users.accountant.cookie, { expectedVersion: 2 }, key)
    assert.equal(replay.status, 200); assert.equal(replay.data.replayed, true)
    assert.deepEqual(replay.data.data.effects.map((effect: { id: string }) => effect.id), executed.data.data.effects.map((effect: { id: string }) => effect.id))
    marker('D3B_HTTP_COST_MIXED_REPLAY')
  }

  console.log('FIN_D3A_HTTP_ALL_PASS')
}

main().catch(error => {
  console.error('FIN_D3A_HTTP_FAIL:', error instanceof Error ? error.message : error)
  console.error('broker log tail:', brokerLog.slice(-1500))
  console.error('next log tail:', nextLog.slice(-1500))
  process.exitCode = 1
}).finally(async () => {
  await stop(nextServer).catch(() => undefined)
  await stop(broker).catch(() => undefined)
  for (const client of clients) await client.$disconnect().catch(() => undefined)
  for (const role of roles) {
    await root.$executeRawUnsafe(`DROP ROLE IF EXISTS "${role}"`).catch(() => undefined)
  }
  await root.$disconnect()
  await disconnectPrisma()
})
