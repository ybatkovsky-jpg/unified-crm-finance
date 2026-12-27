/** SEC01-C private key verifier smoke test; disposable PostgreSQL only. */
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const key = randomBytes(32)
const version = randomUUID()

async function main() {
  const now = Math.floor(Date.now() / 1000)
  const actorId = randomUUID()
  await db.user.create({ data: {
    id: actorId, name: 'Keyring test', email: 'keyring-test@invalid', passwordHash: 'no-login', updatedAt: new Date(),
  } })
  const role = await db.role.create({ data: { id: randomUUID(), code: 'accountant', name: 'Accountant', updatedAt: new Date() } })
  await db.userRole.create({ data: { userId: actorId, roleId: role.id } })
  await db.refreshToken.create({ data: {
    id: randomUUID(), userId: actorId, token: 'a'.repeat(64), expiresAt: new Date((now + 90) * 1000),
  } })
  await db.$executeRaw`INSERT INTO crm_finance_guard.auth_keyver
    (version, material, status, valid_from, valid_until)
    VALUES (${version}, ${key}, 'ACTIVE', to_timestamp(${now - 60}::bigint), to_timestamp(${now + 120}::bigint))`
  const operation = '{"commandKey":"test","details":{"amountKopecks":"100","stageId":"stage","paymentMethod":null,"transactionDate":null,"description":null,"idempotencyKeyProvided":true},"endpoint":"project-payment.record","projectId":"project"}'
  const claims = {
    iss: 'crm-auth-broker', aud: 'finance_receipt_rpc', jti: randomUUID(), sub: actorId,
    sidHash: 'a'.repeat(64), operationHash: createHash('sha256').update(operation).digest('hex'), iat: now, nbf: now, exp: now + 30,
    keyVersion: version,
  }
  const bytes = Buffer.from(JSON.stringify(claims))
  const payload = bytes.toString('base64url')
  const mac = createHmac('sha256', key).update(bytes).digest('base64url')
  const verify = (p: string, m: string) => db.$queryRaw<{ claims: typeof claims }[]>
    `SELECT crm_finance_guard.verify_payload(${p}, ${m}) AS claims`
  assert.deepEqual((await verify(payload, mac))[0].claims, claims)
  await assert.rejects(verify(payload, randomBytes(32).toString('base64url')), /GRANT_INVALID/)
  const invalid = Buffer.from(JSON.stringify({ ...claims, exp: now + 31 }))
  await assert.rejects(verify(invalid.toString('base64url'),
    createHmac('sha256', key).update(invalid).digest('base64url')), /GRANT_EXPIRED/)
  await assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
    await tx.$queryRaw`SELECT crm_finance_guard.verify_payload(${payload}, ${mac})`
  }), /permission denied/)
  await assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
    await tx.$queryRawUnsafe('SELECT material FROM crm_finance_guard.auth_keyver')
  }), /permission denied/)
  await assert.rejects(db.$queryRaw`SELECT crm_finance_guard.lock_grant(${payload}, ${mac}, ${operation})`, /GRANT_UNREGISTERED/)
  await db.$queryRaw`SELECT crm_finance_guard.register_grant(${payload}, ${mac})`
  await assert.rejects(db.$executeRaw`SELECT crm_finance_guard.consume_grant(${claims.jti}::uuid)`, /GRANT_CONSUME_DENIED/)
  await assert.rejects(db.$queryRaw`SELECT crm_finance_guard.lock_grant(${payload}, ${mac}, 'changed')`, /GRANT_OPERATION_MISMATCH/)
  await assert.rejects(db.$transaction(async tx => {
    await tx.$queryRaw`SELECT crm_finance_guard.lock_grant(${payload}, ${mac}, ${operation})`
    await tx.$executeRaw`SELECT crm_finance_guard.consume_grant(${claims.jti}::uuid)`
  }), /GRANT_CONSUME_DENIED/)
  const consume = (rollback = false) => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT crm_finance_guard.authorize_grant(${payload}, ${mac}, ${operation})`
    await tx.$executeRaw`SELECT crm_finance_guard.consume_grant(${claims.jti}::uuid)`
    if (rollback) throw new Error('test rollback')
  })
  await assert.rejects(consume(true), /test rollback/)
  const races = await Promise.allSettled([consume(), consume()])
  assert.equal(races.filter(result => result.status === 'fulfilled').length, 1)
  const rejected = races.find(result => result.status === 'rejected')
  assert.match(String(rejected?.reason), /GRANT_ALREADY_CONSUMED/)
  // Hold a JTI lock until an otherwise valid grant expires. The second
  // transaction must recheck wall clock after waiting, not transaction start.
  const shortNow = Math.floor(Date.now() / 1000)
  const shortClaims = { ...claims, jti: randomUUID(), iat: shortNow, nbf: shortNow, exp: shortNow + 3 }
  const shortBytes = Buffer.from(JSON.stringify(shortClaims))
  const shortPayload = shortBytes.toString('base64url')
  const shortMac = createHmac('sha256', key).update(shortBytes).digest('base64url')
  await db.$queryRaw`SELECT crm_finance_guard.register_grant(${shortPayload}, ${shortMac})`
  let release!: () => void
  let locked!: () => void
  const held = new Promise<void>(resolve => { locked = resolve })
  const unlock = new Promise<void>(resolve => { release = resolve })
  const holder = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT jti FROM crm_finance_guard.operation_grant WHERE jti = ${shortClaims.jti}::uuid FOR UPDATE`
    locked()
    await unlock
  }, { timeout: 10000 })
  await held
  const waiter = assert.rejects(db.$queryRaw`SELECT crm_finance_guard.lock_grant(${shortPayload}, ${shortMac}, ${operation})`, /GRANT_EXPIRED/)
  // Observe the competing transaction blocked before the expiry passes.
  let blocked = false
  for (let attempt = 0; attempt < 10 && !blocked; attempt++) {
    const waits = await db.$queryRaw<{ blocked: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock'
          AND query LIKE '%crm_finance_guard.lock_grant%') AS blocked`
    blocked = waits[0].blocked
    if (!blocked) await new Promise(resolve => setTimeout(resolve, 50))
  }
  await new Promise(resolve => setTimeout(resolve, 3300))
  release()
  await Promise.all([holder, waiter])
  assert.equal(blocked, true, 'the second request waited for a live JTI')
  await db.$executeRaw`UPDATE crm_finance_guard.auth_keyver
    SET status = 'RETIRING', retire_at = clock_timestamp() + interval '10 seconds' WHERE version = ${version}`
  assert.deepEqual((await verify(payload, mac))[0].claims, claims)
  await db.$executeRaw`UPDATE crm_finance_guard.auth_keyver
    SET status = 'REVOKED', revoked_at = clock_timestamp(), revoke_reason = 'test' WHERE version = ${version}`
  await assert.rejects(verify(payload, mac), /GRANT_KEY_UNAVAILABLE/)
  console.log('SEC01-C keyring: HMAC, lifetime, runtime denial, registration, rollback, concurrent JTI, expiry during lock, retiring and revoked key PASS')
}

main().catch(() => {
  console.error('SEC01-C keyring verification FAILED')
  process.exitCode = 1
}).finally(() => db.$disconnect())
