/** SEC01-B initial verification on a fresh isolated database. No application cutover. */
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { SignJWT } from 'jose'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createTrustedSessionAuthority } from '@/server/finance-auth-broker/session-authority'
import { issueReceiptGrant } from '@/server/finance-auth-broker/issue-grant'
import { canonicalReceiptOperation, type ReceiptOperation } from '@/lib/finance/receipt-grant-contract'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const root = new PrismaClient({ datasourceUrl: database.toString() })
const role = 'crm_broker_verify_' + randomBytes(6).toString('hex')
const password = randomBytes(32).toString('hex')
const trustedSessionKey = randomBytes(32)
const financeKey = randomBytes(32)
const issuer = 'crm-broker-test', audience = 'crm-broker-users'
const now = new Date(), epoch = Math.floor(now.getTime() / 1000)
const clock = () => now.getTime()
const userId = randomUUID(), sessionId = randomUUID(), projectId = randomUUID()
let broker: PrismaClient | null = null
let roleCreated = false

async function token(key: Uint8Array, sub: string, jti: string) {
  return new SignJWT({ roleCodes: ['admin'] }).setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub).setJti(jti).setIssuer(issuer).setAudience(audience)
    .setIssuedAt(epoch).setExpirationTime(epoch + 60).sign(key)
}

async function main() {
  assert.equal(await root.project.count(), 0, 'fresh test database required')
  const trustedToken = await token(trustedSessionKey, userId, sessionId)
  await root.user.create({ data: { id: userId, name: 'Broker accountant', email: 'broker-test@invalid', passwordHash: 'not-login', updatedAt: now } })
  const userRole = await root.role.create({ data: { id: randomUUID(), code: 'accountant', name: 'Accountant', updatedAt: now } })
  await root.userRole.create({ data: { userId, roleId: userRole.id } })
  await root.refreshToken.create({ data: {
    id: sessionId, userId, token: createHash('sha256').update(trustedToken).digest('hex'),
    expiresAt: new Date((epoch + 60) * 1000),
  } })
  await root.project.create({ data: { id: projectId, name: 'Broker fixture', externalNumber: projectId, managerId: userId, updatedAt: now } })

  // Temporary broker login inherits only registration and authority-table reads.
  await root.$executeRawUnsafe(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD '${password}'`)
  roleCreated = true
  await root.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${role}"`)
  await root.$executeRawUnsafe(`GRANT SELECT ON "RefreshToken", "User", "UserRole", "Role", "Project" TO "${role}"`)
  await root.$executeRawUnsafe(`GRANT crm_finance_auth_broker TO "${role}"`)
  await root.$executeRaw`INSERT INTO crm_finance_guard.auth_keyver
    (version, material, status, valid_from, valid_until)
    VALUES ('test-v1', ${financeKey}, 'ACTIVE', to_timestamp(${epoch - 1}::bigint), to_timestamp(${epoch + 60}::bigint))`
  const brokerUrl = new URL(database)
  brokerUrl.username = role; brokerUrl.password = password
  broker = new PrismaClient({ datasourceUrl: brokerUrl.toString() })
  const authority = createTrustedSessionAuthority({
    db: broker, sessionVerificationKey: trustedSessionKey, issuer, audience, clock,
    activeSigningKey: async () => ({ version: 'test-v1', material: financeKey, status: 'ACTIVE', validFrom: epoch - 1, validUntil: epoch + 60 }),
  })
  const operation: ReceiptOperation = {
    endpoint: 'project-payment.record', projectId, commandKey: 'test-receipt',
    details: { stageId: 'stage-fixture', amountKopecks: '12345', paymentMethod: 'bank', transactionDate: null, description: null },
  }
  const actor = await authority.authenticateSession(trustedToken)
  assert.deepEqual(actor?.roleCodes, ['accountant'], 'database role, not the JWT role claim')
  const grant = await issueReceiptGrant(authority, trustedToken, operation, clock)
  const bytes = Buffer.from(grant.payload, 'base64url'), payload = JSON.parse(bytes.toString())
  assert.equal(payload.sub, userId)
  assert.equal(payload.exp, epoch + 30)
  assert.equal(grant.mac, createHmac('sha256', financeKey).update(bytes).digest('base64url'))
  const workerEnvironment: NodeJS.ProcessEnv = { NODE_ENV: 'test' }
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE']) {
    if (process.env[name]) workerEnvironment[name] = process.env[name]
  }
  Object.assign(workerEnvironment, {
    FIN_BROKER_TEST: '1', FIN_BROKER_DATABASE_URL: brokerUrl.toString(),
    FIN_BROKER_HMAC_KEY: financeKey.toString('hex'), FIN_BROKER_SESSION_KEY: trustedSessionKey.toString('hex'),
    FIN_BROKER_KEY_VERSION: 'test-v1', FIN_BROKER_KEY_VALID_FROM: String(epoch - 1), FIN_BROKER_KEY_VALID_UNTIL: String(epoch + 60),
  })
  const executeWorker = (sessionToken: string) => spawnSync(process.execPath, [
    join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/fin-sec01-broker-worker.ts',
  ], {
    env: workerEnvironment, input: JSON.stringify({ sessionToken, operation }),
    encoding: 'utf8', timeout: 15000, windowsHide: true,
  })
  const workerResult = executeWorker(trustedToken)
  assert.equal(workerResult.status, 0)
  const workerGrant = JSON.parse(workerResult.stdout)
  const workerBytes = Buffer.from(workerGrant.payload, 'base64url')
  assert.equal(JSON.parse(workerBytes.toString()).sub, userId)
  assert.equal(workerGrant.mac, createHmac('sha256', financeKey).update(workerBytes).digest('base64url'))
  const workerJti = JSON.parse(workerBytes.toString()).jti
  const registered = await root.$queryRaw<{ count: bigint }[]>`SELECT count(*) FROM crm_finance_guard.operation_grant WHERE jti = ${workerJti}::uuid`
  assert.equal(registered[0].count, 1n, 'registration committed before worker returned')
  await assert.rejects(broker.$queryRawUnsafe('SELECT material FROM crm_finance_guard.auth_keyver'))
  await assert.rejects(broker.$queryRawUnsafe('SELECT * FROM crm_finance_guard.operation_grant'))
  await assert.rejects(broker.$queryRaw`SELECT crm_finance_guard.verify_payload(${workerGrant.payload}, ${workerGrant.mac})`)
  const authorize = () => root.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_payment_receipt_guard')
    return tx.$queryRaw<{ claims: { sub: string } }[]>
      `SELECT crm_finance_guard.authorize_grant(${workerGrant.payload}, ${workerGrant.mac}, ${canonicalReceiptOperation(operation)}) AS claims`
  })
  assert.equal((await authorize())[0].claims.sub, userId)
  await assert.rejects(issueReceiptGrant(authority, await token(randomBytes(32), userId, sessionId), operation, clock), /GRANT_FORBIDDEN/)
  await assert.rejects(issueReceiptGrant(authority, await token(trustedSessionKey, userId, randomUUID()), operation, clock), /GRANT_FORBIDDEN/)
  await assert.rejects(issueReceiptGrant(authority, trustedToken, { ...operation, projectId: randomUUID() }, clock), /GRANT_FORBIDDEN/)
  await assert.rejects(broker.refreshToken.update({ where: { id: sessionId }, data: { revokedAt: now } }))
  await assert.rejects(broker.userRole.deleteMany({ where: { userId } }))
  await root.userRole.deleteMany({ where: { userId } })
  await assert.rejects(authorize(), /GRANT_ACTOR_DENIED/)
  await root.userRole.create({ data: { userId, roleId: userRole.id } })
  await root.refreshToken.update({ where: { id: sessionId }, data: { revokedAt: now } })
  await assert.rejects(authorize(), /GRANT_SESSION_DENIED/)
  await assert.rejects(issueReceiptGrant(authority, trustedToken, operation, clock), /GRANT_FORBIDDEN/)
  const revokedWorker = executeWorker(trustedToken)
  assert.equal(revokedWorker.status, 1)
  assert.deepEqual(JSON.parse(revokedWorker.stdout), { error: 'GRANT_DENIED' })
  console.log('SEC01-B/C separate broker registers grant; guard fresh role and session denial PASS')
  console.log('SEC01-B broker grant: real read-only session verification, role from DB, forgery, missing session, scope and revocation PASS')
}

main().catch(error => {
  // Never emit tokens, keys, connection strings or provider error messages.
  const reason = error instanceof Error ? error.message.match(/GRANT_[A-Z_]+|permission denied for (?:table|schema|function) [A-Za-z_]+|could not serialize access/)?.[0] : undefined
  console.error('SEC01-B broker verification failed:', error instanceof Error ? error.name : 'unknown', reason ?? '')
  process.exitCode = 1
}).finally(async () => {
  await broker?.$disconnect()
  if (roleCreated) {
    await root.$executeRawUnsafe(`DROP OWNED BY "${role}"`)
    await root.$executeRawUnsafe(`DROP ROLE "${role}"`)
  }
  await root.$disconnect()
})
