/** C6-SEC-02B.2 real PostgreSQL + separate-process HTTP governance logout verification. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { PrismaClient } from '@prisma/client'
import { SignJWT, importPKCS8 } from 'jose'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const root = new PrismaClient({ datasourceUrl: database.toString() })
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (!address || typeof address === 'string') return reject(new Error('PORT'))
      const port = address.port
      probe.close(error => error ? reject(error) : resolve(port))
    })
  })
}

async function main() {
  const cutover = await root.$queryRaw<{ active: boolean }[]>`SELECT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover) AS active`
  if (!cutover[0].active) await root.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')
  assert.equal(await root.role.count(), 0, 'fresh test database expected')
  const issuer = 'crm-governance-test', audience = 'crm-governance-users'
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const signingKey = await importPKCS8(privatePem, 'ES256')
  const epoch = Math.floor(Date.now() / 1000)
  const now = new Date(), future = new Date(now.getTime() + 3600_000), past = new Date(now.getTime() - 60_000)
  const role = await root.role.create({ data: { id: randomUUID(), code: 'accountant', name: 'Governance test accountant', updatedAt: now } })
  const makeUser = async (email: string) => {
    const user = await root.user.create({ data: { id: randomUUID(), email, name: email, passwordHash: 'not-a-secret-hash', updatedAt: now } })
    await root.userRole.create({ data: { userId: user.id, roleId: role.id } })
    return user
  }
  const userA = await makeUser('b2-user-a@invalid'), userB = await makeUser('b2-user-b@invalid'), userExpired = await makeUser('b2-user-expired@invalid')
  async function mint(user: { id: string; email: string }, options: { expired?: boolean; issuer?: string } = {}) {
    const iat = options.expired ? epoch - 7200 : epoch - 5
    const exp = options.expired ? epoch - 60 : epoch + 3600
    const sid = randomUUID()
    const token = await new SignJWT({ email: user.email, name: user.email, roleCodes: ['accountant'] })
      .setProtectedHeader({ alg: 'ES256' }).setSubject(user.id).setJti(sid)
      .setIssuer(options.issuer ?? issuer).setAudience(audience).setIssuedAt(iat).setExpirationTime(exp).sign(signingKey)
    const digest = sha(token)
    await root.refreshToken.create({ data: { id: sid, token: digest, userId: user.id,
      userAgent: 'do-not-log-agent', ip: '203.0.113.22', expiresAt: options.expired ? past : future } })
    return { token, digest, sid, userId: user.id }
  }
  const sessionA = await mint(userA), sessionB = await mint(userB), expired = await mint(userExpired, { expired: true })
  const wrongIssuer = await mint(userA, { issuer: 'not-the-issuer' })
  const password = randomBytes(24).toString('hex')
  await root.$executeRawUnsafe(`ALTER ROLE crm_governance_svc PASSWORD '${password}'`)
  const serviceUrl = new URL(database.toString())
  serviceUrl.username = 'crm_governance_svc'; serviceUrl.password = password
  const serviceDb = new PrismaClient({ datasourceUrl: serviceUrl.toString() })
  const port = await freePort()
  const childEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test' }
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE']) if (process.env[name]) childEnv[name] = process.env[name]
  Object.assign(childEnv, {
    GOVERNANCE_DATABASE_URL: serviceUrl.toString(), AUTH_TRUSTED_PUBLIC_KEY: publicPem,
    AUTH_ISSUER: issuer, AUTH_AUDIENCE: audience, GOVERNANCE_LISTEN_HOST: '127.0.0.1', GOVERNANCE_SERVICE_PORT: String(port),
  })
  let child: ReturnType<typeof spawn> | undefined
  let output = ''
  try {
    const roleState = await root.$queryRaw<{ login: boolean; super: boolean; member: boolean }[]>`
      SELECT rolcanlogin AS login, rolsuper AS super, pg_has_role('crm_finance_runtime',rolname,'MEMBER') AS member
      FROM pg_roles WHERE rolname='crm_governance_svc'`
    assert.deepEqual(roleState[0], { login: true, super: false, member: false })
    const svcMemberships = await root.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM pg_auth_members am JOIN pg_roles r ON r.oid=am.member WHERE r.rolname='crm_governance_svc'`
    assert.equal(svcMemberships[0].count, 0n)
    await assert.rejects(serviceDb.$queryRawUnsafe('SELECT 1 FROM public."RefreshToken" LIMIT 1'), /permission denied/)
    await assert.rejects(serviceDb.$queryRawUnsafe('SELECT "passwordHash" FROM public."User" LIMIT 1'), /permission denied/)
    await assert.rejects(serviceDb.$queryRawUnsafe('SELECT * FROM crm_identity_guard.lock_session($1)', sessionB.digest), /permission denied/)
    const runtimeLogoutExec = await root.$queryRaw<{ ok: boolean }[]>`
      SELECT has_function_privilege('crm_finance_runtime','crm_governance.logout_session(text)','EXECUTE') AS ok`
    assert.equal(runtimeLogoutExec[0].ok, false)

    const spawned = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/trusted-governance-service.ts'], {
      cwd: process.cwd(), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
    child = spawned
    spawned.stdout.on('data', chunk => { output += String(chunk) })
    spawned.stderr.on('data', chunk => { output += String(chunk) })
    let healthy = false
    for (let attempt = 0; attempt < 150 && !healthy; attempt++) {
      if (spawned.exitCode !== null) throw new Error('governance child exited before readiness')
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) })
        if (response.status === 200) { healthy = true; break }
      } catch { /* service is still starting */ }
      await delay(100)
    }
    assert.equal(healthy, true, 'separate trusted governance process became ready')
    const call = async (path: string, init?: RequestInit) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { ...init, signal: AbortSignal.timeout(5000) })
      return { status: response.status, headers: response.headers, body: await response.json() as Record<string, unknown> }
    }
    const health = await call('/health')
    assert.equal(health.status, 200)
    assert.deepEqual(health.body, { ok: true, service: 'trusted-governance', version: 'sec02b2' })
    assert.equal(health.headers.get('cache-control'), 'no-store')
    assert.equal((await call('/session/logout', { method: 'POST' })).status, 401)
    assert.equal((await call('/session/logout', { method: 'POST', headers: { Authorization: `Bearer ${sessionA.token}x` } })).status, 401)
    assert.equal((await call('/session/logout', { method: 'POST', headers: { Authorization: `Bearer ${wrongIssuer.token}` } })).status, 401)
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: wrongIssuer.sid } })).revokedAt, null)

    process.env.GOVERNANCE_ENABLED = '1'
    process.env.GOVERNANCE_SERVICE_URL = `http://127.0.0.1:${port}`
    const { trustedGovernanceLogout } = await import('@/lib/auth/trusted-governance-client')
    assert.deepEqual(await trustedGovernanceLogout(sessionA.token), { revoked: true })
    const revokedA = await root.refreshToken.findUniqueOrThrow({ where: { id: sessionA.sid } })
    assert.notEqual(revokedA.revokedAt, null)
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionB.sid } })).revokedAt, null)
    const stillB = await serviceDb.$queryRawUnsafe<{ sid: string }[]>('SELECT * FROM crm_identity_guard.resolve_session($1)', sessionB.digest)
    assert.equal(stillB[0]?.sid, sessionB.sid)
    const replay = await trustedGovernanceLogout(sessionA.token)
    assert.deepEqual(replay, { revoked: false })
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionA.sid } })).revokedAt?.getTime(), revokedA.revokedAt?.getTime())
    assert.deepEqual(await trustedGovernanceLogout(expired.token), { revoked: true })
    assert.notEqual((await root.refreshToken.findUniqueOrThrow({ where: { id: expired.sid } })).revokedAt, null)
    assert.equal(output.includes(sessionA.token) || output.includes(sessionB.token) || output.includes(password), false, 'service output must not contain JWT or DB password')
    console.log('B2_HEALTH_PASS: real separate HTTP process and crm_governance_svc readiness')
    console.log('B2_LOGOUT_PASS: own session revoked, second session intact, replay idempotent with unchanged revokedAt, expired signed token revoke succeeds, invalid/wrong-issuer rejected')
    console.log('B2_SERVICE_GRANTS_PASS: governance login has no table DML/passwordHash/lock_session; runtime has no logout DB RPC')
  } finally {
    delete process.env.GOVERNANCE_ENABLED
    delete process.env.GOVERNANCE_SERVICE_URL
    if (child) {
      child.kill()
      await Promise.race([new Promise(resolve => child!.once('exit', resolve)), delay(3000)])
    }
    await serviceDb.$disconnect().catch(() => undefined)
    await root.$executeRawUnsafe('ALTER ROLE crm_governance_svc PASSWORD NULL').catch(() => undefined)
    await root.$disconnect()
  }
}

main().catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('C6-SEC-02B.2 governance service verification failed:', error instanceof Error ? error.name : 'unknown', message.slice(0, 1400))
  process.exitCode = 1
})
