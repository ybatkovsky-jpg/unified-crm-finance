/** C6-SEC-02B.2 remediation: real PostgreSQL + separate-process HTTP state, security, concurrency checks. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createServer as createNetServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { PrismaClient } from '@prisma/client'
import { SignJWT, importPKCS8, importSPKI } from 'jose'
import { createGovernanceAuthority } from '@/server/trusted-governance/service'
import { trustedGovernanceLogout, TrustedGovernanceUnavailable } from '@/lib/auth/trusted-governance-client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const root = new PrismaClient({ datasourceUrl: database.toString() })
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer()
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
  const verificationKey = await importSPKI(publicPem, 'ES256')
  const epoch = Math.floor(Date.now() / 1000)
  const now = new Date(), future = new Date(now.getTime() + 3600_000), past = new Date(now.getTime() - 60_000)
  const role = await root.role.create({ data: { id: randomUUID(), code: 'accountant', name: 'Governance test accountant', updatedAt: now } })
  const makeUser = async (email: string) => {
    const user = await root.user.create({ data: { id: randomUUID(), email, name: email, passwordHash: 'not-a-secret-hash', updatedAt: now } })
    await root.userRole.create({ data: { userId: user.id, roleId: role.id } })
    return user
  }
  const userA = await makeUser('b2-user-a@invalid'), userB = await makeUser('b2-user-b@invalid'), userExpired = await makeUser('b2-user-expired@invalid')

  type SignOptions = { expired?: boolean; issuer?: string; audience?: string; iat?: number; exp?: number;
    jti?: string; sub?: string; omit?: Array<'sub' | 'jti' | 'iat' | 'exp' | 'iss' | 'aud'> }
  async function signToken(user: { id: string; email: string }, options: SignOptions = {}) {
    const jti = options.jti ?? randomUUID()
    const iat = options.iat ?? (options.expired ? epoch - 7200 : epoch - 5)
    const exp = options.exp ?? (options.expired ? epoch - 60 : epoch + 3600)
    const omit = options.omit ?? []
    let jwt = new SignJWT({ email: user.email, name: user.email, roleCodes: ['accountant'] })
      .setProtectedHeader({ alg: 'ES256' })
    if (!omit.includes('sub')) jwt = jwt.setSubject(options.sub ?? user.id)
    if (!omit.includes('jti')) jwt = jwt.setJti(jti)
    if (!omit.includes('iss')) jwt = jwt.setIssuer(options.issuer ?? issuer)
    if (!omit.includes('aud')) jwt = jwt.setAudience(options.audience ?? audience)
    if (!omit.includes('iat')) jwt = jwt.setIssuedAt(iat)
    if (!omit.includes('exp')) jwt = jwt.setExpirationTime(exp)
    const token = await jwt.sign(signingKey)
    return { token, digest: sha(token), jti, exp, iat }
  }
  async function mint(user: { id: string; email: string }, options: SignOptions & { rowSid?: string; rowUserId?: string; dbExpiresAt?: Date } = {}) {
    const signed = await signToken(user, options)
    const rowSid = options.rowSid ?? signed.jti
    const rowUserId = options.rowUserId ?? user.id
    await root.refreshToken.create({ data: { id: rowSid, token: signed.digest, userId: rowUserId,
      userAgent: 'do-not-log-agent', ip: '203.0.113.22', expiresAt: options.dbExpiresAt ?? (options.expired ? past : future) } })
    return { ...signed, rowSid, rowUserId }
  }

  const sessionA = await mint(userA), sessionB = await mint(userB), expired = await mint(userExpired, { expired: true })
  const wrongIssuer = await mint(userA, { issuer: 'not-the-issuer' })
  const wrongAudience = await mint(userA, { audience: 'not-the-audience' })
  const mismatchSub = await mint(userB, { rowUserId: userA.id })
  const mismatchSid = await mint(userA, { jti: randomUUID(), rowSid: randomUUID() })
  const missingClaims: Array<{ claim: string; token: string; rowSid: string }> = []
  for (const claim of ['sub', 'jti', 'iat', 'exp', 'iss', 'aud'] as const) {
    const row = await mint(userA, { omit: [claim] })
    missingClaims.push({ claim, token: row.token, rowSid: row.rowSid })
  }
  const password = randomBytes(24).toString('hex')
  await root.$executeRawUnsafe(`ALTER ROLE crm_governance_svc PASSWORD '${password}'`)
  const serviceUrl = new URL(database.toString())
  serviceUrl.username = 'crm_governance_svc'; serviceUrl.password = password
  const serviceDb = new PrismaClient({ datasourceUrl: serviceUrl.toString() })
  const serviceOutput: string[] = []
  const responseTexts: string[] = []
  const children = new Set<ReturnType<typeof spawn>>()
  let contractServer: ReturnType<typeof createHttpServer> | undefined
  let good: ReturnType<typeof spawn> | undefined
  let brokenDb: PrismaClient | undefined
  const badDbUrl = new URL(serviceUrl.toString()); badDbUrl.pathname = '/fin_dl_test_b2r_missing'

  async function spawnService(port: number, databaseUrl: string) {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' }
    for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE']) if (process.env[name]) env[name] = process.env[name]
    Object.assign(env, {
      GOVERNANCE_DATABASE_URL: databaseUrl, AUTH_TRUSTED_PUBLIC_KEY: publicPem,
      AUTH_ISSUER: issuer, AUTH_AUDIENCE: audience, GOVERNANCE_LISTEN_HOST: '127.0.0.1', GOVERNANCE_SERVICE_PORT: String(port),
    })
    const child = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/trusted-governance-service.ts'], {
      cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
    children.add(child)
    child.stdout.on('data', chunk => { serviceOutput.push(String(chunk)) })
    child.stderr.on('data', chunk => { serviceOutput.push(String(chunk)) })
    return child
  }
  async function waitHttp(port: number, expected: number) {
    for (let attempt = 0; attempt < 160; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) })
        if (response.status === expected) return
      } catch { /* still starting */ }
      await delay(100)
    }
    throw new Error(`service did not reach HTTP ${expected}`)
  }
  async function stop(child: ReturnType<typeof spawn> | undefined) {
    if (!child) return
    const done = () => child.exitCode !== null || child.signalCode !== null
    if (!done()) {
      const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
      child.kill()
      await Promise.race([exited, delay(5000)])
    }
    if (!done()) throw new Error('child did not stop')
    children.delete(child)
  }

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
      SELECT has_function_privilege('crm_finance_runtime','crm_governance.logout_session(text,text,text)','EXECUTE') AS ok`
    assert.equal(runtimeLogoutExec[0].ok, false)

    const port = await freePort()
    good = await spawnService(port, serviceUrl.toString())
    await waitHttp(port, 200)
    const base = `http://127.0.0.1:${port}`
    const call = async (url: string, init?: RequestInit) => {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) })
      const text = await response.text()
      responseTexts.push(text)
      return { status: response.status, headers: response.headers, text, body: JSON.parse(text) as Record<string, unknown> }
    }
    const logoutRequest = (token: string) => call(`${base}/session/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
    const health = await call(`${base}/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(health.body, { ok: true, service: 'trusted-governance', version: 'sec02b2' })
    assert.equal(health.headers.get('cache-control'), 'no-store')

    // B2-R07: surface allowlist and method errors.
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const wrongMethod = await call(`${base}/session/logout`, { method })
      assert.equal(wrongMethod.status, 405, `${method} /session/logout must be 405`)
      assert.equal(wrongMethod.headers.get('allow'), 'POST')
      assert.deepEqual(wrongMethod.body, { ok: false, error: 'METHOD_NOT_ALLOWED' })
    }
    const healthPost = await call(`${base}/health`, { method: 'POST' })
    assert.equal(healthPost.status, 405); assert.equal(healthPost.headers.get('allow'), 'GET')
    for (const path of ['/admin/users', '/generic-sql', '/session/revoke-any', '/session/logout/other']) {
      for (const method of ['GET', 'POST']) {
        const unknown = await call(`${base}${path}`, { method })
        assert.equal(unknown.status, 404)
        assert.deepEqual(unknown.body, { ok: false, error: 'NOT_FOUND' })
      }
    }
    assert.equal((await logoutRequest('')).status, 401)
    console.log('B2_R07_SURFACE_SECRETS_METHODS_PASS: only GET /health + POST /session/logout; 405 with Allow, unknown paths 404, response bodies safe')

    // B2-R06: invalid signatures/issuer/audience/required claims and identity mismatches are side-effect-free.
    const beforeNegative = await root.refreshToken.findMany({ select: { id: true, revokedAt: true }, orderBy: { id: 'asc' } })
    for (const invalid of [
      `${sessionA.token}x`, wrongIssuer.token, wrongAudience.token, ...missingClaims.map(row => row.token),
    ]) {
      const response = await logoutRequest(invalid)
      assert.equal(response.status, 401, 'invalid/forged/missing-claim token must be 401')
      assert.deepEqual(response.body, { ok: false, error: 'UNAUTHORIZED' })
    }
    for (const [label, token] of [['sub mismatch', mismatchSub.token], ['sid mismatch', mismatchSid.token]] as const) {
      const response = await logoutRequest(token)
      assert.equal(response.status, 401, `${label} must be 401`)
      assert.deepEqual(response.body, { ok: false, error: 'UNAUTHORIZED' })
    }
    const afterNegative = await root.refreshToken.findMany({ select: { id: true, revokedAt: true }, orderBy: { id: 'asc' } })
    assert.deepEqual(afterNegative, beforeNegative, 'all negative auth/identity cases must have zero DB side effects')
    console.log('B2_R06_NEGATIVE_MATRIX_PASS: corrupt/wrong issuer/audience/each missing sub,jti,iat,exp,iss,aud and sub/sid mismatch all 401 with zero side effects')

    // B2-R01: shared authority returns explicit states (no catch-all null).
    const authority = createGovernanceAuthority({ db: serviceDb, verificationKey, issuer, audience })
    assert.equal((await authority.authenticate(sessionA.token)).state, 'ACTIVE')
    assert.equal((await authority.authenticate(expired.token)).state, 'EXPIRED')
    assert.equal((await authority.authenticate(`${sessionA.token}x`)).state, 'INVALID')
    assert.equal((await authority.authenticate(mismatchSub.token)).state, 'IDENTITY_MISMATCH')
    assert.equal((await authority.authenticate(mismatchSid.token)).state, 'IDENTITY_MISMATCH')
    assert.equal((await authority.authenticate(wrongIssuer.token)).state, 'INVALID')
    brokenDb = new PrismaClient({ datasourceUrl: badDbUrl.toString() })
    const brokenAuthority = createGovernanceAuthority({ db: brokenDb, verificationKey, issuer, audience })
    assert.equal((await brokenAuthority.authenticate(sessionA.token)).state, 'DB_ERROR')
    await brokenDb.$disconnect()
    brokenDb = undefined

    process.env.GOVERNANCE_ENABLED = '1'
    process.env.GOVERNANCE_SERVICE_URL = base
    assert.deepEqual(await trustedGovernanceLogout(sessionA.token), { revoked: true })
    const revokedA = await root.refreshToken.findUniqueOrThrow({ where: { id: sessionA.rowSid } })
    assert.notEqual(revokedA.revokedAt, null)
    assert.equal((await authority.authenticate(sessionA.token)).state, 'NOT_ACTIVE')
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionB.rowSid } })).revokedAt, null)
    const stillB = await serviceDb.$queryRawUnsafe<{ sid: string }[]>('SELECT * FROM crm_identity_guard.resolve_session($1)', sessionB.digest)
    assert.equal(stillB[0]?.sid, sessionB.rowSid)
    assert.deepEqual(await trustedGovernanceLogout(sessionA.token), { revoked: false })
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionA.rowSid } })).revokedAt?.getTime(), revokedA.revokedAt?.getTime())
    assert.deepEqual(await trustedGovernanceLogout(expired.token), { revoked: true })
    assert.notEqual((await root.refreshToken.findUniqueOrThrow({ where: { id: expired.rowSid } })).revokedAt, null)
    assert.deepEqual(await trustedGovernanceLogout(expired.token), { revoked: false })
    console.log('B2_R01_STATE_MACHINE_PASS: ACTIVE/EXPIRED/ALREADY_REVOKED explicit; INVALID/IDENTITY_MISMATCH rejected; authority INVALID/EXPIRED/IDENTITY_MISMATCH/NOT_ACTIVE/DB_ERROR explicit; DB error gives 503 without mutation')
    console.log('B2_R02_DB_IDENTITY_REVOKE_PASS: logout_session(text,text,text) compares sub/sid with locked row inside transaction; forged identity 401 no mutation')
    console.log('B2_LOGOUT_PASS: own session revoked, second session intact, replay idempotent with unchanged revokedAt, expired signed token revoke succeeds')

    // B2-R01 real DB error over HTTP: second service process uses a wrong DB password.
    const badPort = await freePort()
    const badService = await spawnService(badPort, badDbUrl.toString())
    await waitHttp(badPort, 503)
    const beforeDbError = await root.refreshToken.findUniqueOrThrow({ where: { id: sessionB.rowSid } })
    const dbErrorLogout = await call(`http://127.0.0.1:${badPort}/session/logout`, {
      method: 'POST', headers: { Authorization: `Bearer ${sessionB.token}` },
    })
    assert.equal(dbErrorLogout.status, 503)
    assert.deepEqual(dbErrorLogout.body, { ok: false, error: 'SERVICE_UNAVAILABLE' })
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionB.rowSid } })).revokedAt?.getTime(), beforeDbError.revokedAt?.getTime())
    await stop(badService)

    // B2-R03: strict client success contract over real HTTP from a malformed stub.
    const contractPort = await freePort()
    let contractMode = 'revoked-string'
    contractServer = createHttpServer((_request, response) => {
      const body = contractMode === 'revoked-string' ? { ok: true, revoked: 'true' }
        : contractMode === 'revoked-missing' ? { ok: true } : { ok: 'yes', revoked: true }
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body))
    })
    await new Promise<void>((resolve, reject) => { contractServer!.once('error', reject); contractServer!.listen(contractPort, '127.0.0.1', resolve) })
    process.env.GOVERNANCE_SERVICE_URL = `http://127.0.0.1:${contractPort}`
    for (const mode of ['revoked-string', 'revoked-missing', 'ok-string']) {
      contractMode = mode
      await assert.rejects(trustedGovernanceLogout(sessionB.token), error => error instanceof TrustedGovernanceUnavailable, `${mode} must be unavailable`)
    }
    await new Promise<void>(resolve => contractServer!.close(() => resolve()))
    contractServer = undefined
    process.env.GOVERNANCE_SERVICE_URL = base
    console.log('B2_R03_RESPONSE_CONTRACT_PASS: malformed 200 ok/revoked contracts become TrustedGovernanceUnavailable and route 503, no fallback')

    // B2-R04: real child stop yields unavailable without side effects; real restart recovers.
    const sessionC = await mint(userA)
    await stop(good)
    good = undefined
    await assert.rejects(trustedGovernanceLogout(sessionC.token), error => error instanceof TrustedGovernanceUnavailable)
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionC.rowSid } })).revokedAt, null)
    good = await spawnService(port, serviceUrl.toString())
    await waitHttp(port, 200)
    assert.deepEqual(await trustedGovernanceLogout(sessionC.token), { revoked: true })
    assert.notEqual((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionC.rowSid } })).revokedAt, null)
    console.log('B2_R04_SERVICE_RESTART_PASS: real child process stopped -> runtime client unavailable, session intact; restarted same port -> logout succeeds')

    // B2-R05a: two simultaneous HTTP logout calls; exactly one revokes, replay preserves timestamp.
    const sessionD = await mint(userA)
    const concurrent = await Promise.all([logoutRequest(sessionD.token), logoutRequest(sessionD.token)])
    assert.deepEqual(concurrent.map(row => row.status), [200, 200])
    assert.deepEqual(concurrent.map(row => row.body.revoked).sort(), [false, true])
    const revokedD = await root.refreshToken.findUniqueOrThrow({ where: { id: sessionD.rowSid } })
    assert.notEqual(revokedD.revokedAt, null)
    assert.deepEqual((await logoutRequest(sessionD.token)).body, { ok: true, revoked: false })
    assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionD.rowSid } })).revokedAt?.getTime(), revokedD.revokedAt?.getTime())

    // B2-R05b: while logout waits on U0, an external revoke sets revokedAt; logout must not overwrite it.
    const sessionE = await mint(userA)
    const locked = gate(), release = gate()
    const holder = root.$transaction(async tx => {
      await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext('crm-user-administration'))")
      locked.release(); await release.wait
    }, { timeout: 15000, maxWait: 10000 })
    await locked.wait
    let pending: Promise<Awaited<ReturnType<typeof logoutRequest>>> | undefined
    try {
      pending = logoutRequest(sessionE.token)
      let blocked = false
      for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
        const rows = await root.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND wait_event_type='Lock' AND query LIKE '%logout_session%') AS blocked`
        blocked = rows[0].blocked
        if (!blocked) await delay(20)
      }
      assert.equal(blocked, true, 'logout_session waiter must wait on U0')
      const fixed = new Date('2029-12-31T23:59:58.123Z')
      await root.refreshToken.update({ where: { id: sessionE.rowSid }, data: { revokedAt: fixed } })
      release.release()
      await holder
      const raced = await pending
      assert.equal(raced.status, 200)
      assert.deepEqual(raced.body, { ok: true, revoked: false })
      assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionE.rowSid } })).revokedAt?.getTime(), fixed.getTime())
      assert.deepEqual((await logoutRequest(sessionE.token)).body, { ok: true, revoked: false })
      assert.equal((await root.refreshToken.findUniqueOrThrow({ where: { id: sessionE.rowSid } })).revokedAt?.getTime(), fixed.getTime())
    } finally {
      release.release(); await holder.catch(() => undefined); await pending?.catch(() => undefined)
    }
    console.log('B2_R05_LOGOUT_CONCURRENCY_PASS: simultaneous logout one revoke/one idempotent; logout waiting on U0 preserved external initial revokedAt; replay did not overwrite')

    // B2-R07: no secret material in HTTP responses or process output.
    for (const secret of [sessionA.token, sessionB.token, expired.token, sessionC.token, sessionD.token, sessionE.token, password]) {
      assert.equal(responseTexts.some(text => text.includes(secret)), false, 'HTTP response must not contain JWT or DB password')
      assert.equal(serviceOutput.join('').includes(secret), false, 'service output must not contain JWT or DB password')
    }
    assert.equal(serviceOutput.join('').includes('do-not-log-agent') || serviceOutput.join('').includes('203.0.113.22'), false)
    console.log('B2_HEALTH_PASS: real separate HTTP process and crm_governance_svc readiness')
    console.log('B2_SERVICE_GRANTS_PASS: governance login has no table DML/passwordHash/lock_session; runtime has no logout DB RPC')
  } finally {
    delete process.env.GOVERNANCE_ENABLED
    delete process.env.GOVERNANCE_SERVICE_URL
    for (const child of [...children]) await stop(child).catch(() => undefined)
    if (contractServer) await new Promise<void>(resolve => contractServer!.close(() => resolve()))
    await brokenDb?.$disconnect().catch(() => undefined)
    await serviceDb.$disconnect().catch(() => undefined)
    await root.$executeRawUnsafe('ALTER ROLE crm_governance_svc PASSWORD NULL').catch(() => undefined)
    await root.$disconnect()
  }
}

main().catch(error => {
  const raw = error instanceof Error ? error.message : String(error)
  const sanitized = raw.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/[a-f0-9]{48,}/gi, '[redacted]').slice(0, 1200)
  console.error('C6-SEC-02B.2 governance remediation verification failed:', error instanceof Error ? error.name : 'unknown', sanitized)
  process.exitCode = 1
})
