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
  const retiringNow = Math.floor(Date.now() / 1000)
  const retiringClaims = { ...claims, jti: randomUUID(), iat: retiringNow, nbf: retiringNow, exp: retiringNow + 15 }
  const retiringBytes = Buffer.from(JSON.stringify(retiringClaims))
  const retiringPayload = retiringBytes.toString('base64url')
  const retiringMac = createHmac('sha256', key).update(retiringBytes).digest('base64url')
  await db.$queryRaw`SELECT crm_finance_guard.register_grant(${retiringPayload}, ${retiringMac})`
  await db.$executeRaw`UPDATE crm_finance_guard.auth_keyver
    SET status = 'RETIRING', retire_at = clock_timestamp() + interval '3 seconds' WHERE version = ${version}`
  assert.deepEqual((await verify(payload, mac))[0].claims, claims)
  await assert.rejects(db.$transaction(async tx => {
    await tx.$queryRaw`SELECT crm_finance_guard.authorize_grant(${retiringPayload}, ${retiringMac}, ${operation})`
    await new Promise(resolve => setTimeout(resolve, 3200))
    await tx.$executeRaw`SELECT crm_finance_guard.consume_grant(${retiringClaims.jti}::uuid)`
  }, { timeout: 10000 }), /GRANT_KEY_UNAVAILABLE/)
  await db.$executeRaw`UPDATE crm_finance_guard.auth_keyver
    SET status = 'REVOKED', revoked_at = clock_timestamp(), revoke_reason = 'test' WHERE version = ${version}`
  await assert.rejects(verify(payload, mac), /GRANT_KEY_UNAVAILABLE/)
  const nextVersion = randomUUID(), nextKey = randomBytes(32), nextNow = Math.floor(Date.now() / 1000)
  await db.$executeRaw`INSERT INTO crm_finance_guard.auth_keyver(version,material,status,valid_from,valid_until)
    VALUES(${nextVersion},${nextKey},'ACTIVE',to_timestamp(${nextNow-1}::bigint),to_timestamp(${nextNow+60}::bigint))`
  const nextClaims = { ...claims, keyVersion: nextVersion, jti: randomUUID(), iat: nextNow, nbf: nextNow, exp: nextNow + 20 }
  const nextBytes = Buffer.from(JSON.stringify(nextClaims)), nextPayload = nextBytes.toString('base64url')
  const nextMac = createHmac('sha256', nextKey).update(nextBytes).digest('base64url')
  await db.$queryRaw`SELECT crm_finance_guard.register_grant(${nextPayload}, ${nextMac})`
  let releaseKey!: () => void
  let keyLocked!: () => void
  const heldKey = new Promise<void>(resolve => { keyLocked = resolve })
  const unlockKey = new Promise<void>(resolve => { releaseKey = resolve })
  const keyHolder = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT crm_finance_guard.authorize_grant(${nextPayload}, ${nextMac}, ${operation})`
    keyLocked()
    await unlockKey
    await tx.$executeRaw`SELECT crm_finance_guard.consume_grant(${nextClaims.jti}::uuid)`
  }, { timeout: 10000 })
  await heldKey
  const revoke = db.$executeRaw`UPDATE crm_finance_guard.auth_keyver
    SET status='REVOKED',revoked_at=clock_timestamp(),revoke_reason='concurrent test' WHERE version=${nextVersion}`
  // Start the lazy Prisma query before polling its lock.
  const revocation = revoke.then(count => count)
  let keyWaitObserved = false
  for (let attempt = 0; attempt < 20 && !keyWaitObserved; attempt++) {
    const waits = await db.$queryRaw<{ blocked: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
        AND query LIKE '%UPDATE crm_finance_guard.auth_keyver%') AS blocked`
    keyWaitObserved = waits[0].blocked
    if (!keyWaitObserved) await new Promise(resolve => setTimeout(resolve, 50))
  }
  releaseKey()
  await Promise.all([keyHolder,revocation])
  assert(keyWaitObserved)
  await assert.rejects(verify(nextPayload,nextMac), /GRANT_KEY_UNAVAILABLE/)
  const roleVersion = randomUUID(), roleKey = randomBytes(32), roleNow = Math.floor(Date.now() / 1000)
  await db.$executeRaw`INSERT INTO crm_finance_guard.auth_keyver(version,material,status,valid_from,valid_until)
    VALUES(${roleVersion},${roleKey},'ACTIVE',to_timestamp(${roleNow-1}::bigint),to_timestamp(${roleNow+60}::bigint))`
  const makeRoleGrant = async () => {
    const roleClaims = { ...claims, keyVersion: roleVersion, jti: randomUUID(), iat: roleNow, nbf: roleNow, exp: roleNow + 25 }
    const bytes = Buffer.from(JSON.stringify(roleClaims)), encoded = bytes.toString('base64url')
    const signature = createHmac('sha256', roleKey).update(bytes).digest('base64url')
    await db.$queryRaw`SELECT crm_finance_guard.register_grant(${encoded},${signature})`
    return { encoded, signature, jti: roleClaims.jti }
  }
  const roleWinner = await makeRoleGrant(), roleLoser = await makeRoleGrant()
  let releaseActor!: () => void
  let actorLocked!: () => void
  const heldActor = new Promise<void>(resolve => { actorLocked = resolve })
  const unlockActor = new Promise<void>(resolve => { releaseActor = resolve })
  const actorWriter = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT crm_finance_guard.authorize_grant(${roleWinner.encoded},${roleWinner.signature},${operation})`
    actorLocked()
    await unlockActor
    await tx.$executeRaw`SELECT crm_finance_guard.consume_grant(${roleWinner.jti}::uuid)`
  }, { timeout: 10000 })
  await heldActor
  const revokeActor = db.$transaction(async tx => {
    await tx.$queryRawUnsafe("SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))")
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${actorId} FOR UPDATE`
    await tx.userRole.deleteMany({ where: { userId: actorId } })
  }, { timeout: 10000 })
  let actorWaitObserved = false
  for (let attempt = 0; attempt < 20 && !actorWaitObserved; attempt++) {
    const waits = await db.$queryRaw<{ blocked: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
        AND query LIKE '%crm-user-administration%') AS blocked`
    actorWaitObserved = waits[0].blocked
    if (!actorWaitObserved) await new Promise(resolve => setTimeout(resolve, 50))
  }
  releaseActor()
  await Promise.all([actorWriter,revokeActor])
  assert(actorWaitObserved)
  await assert.rejects(db.$queryRaw`SELECT crm_finance_guard.authorize_grant(${roleLoser.encoded},${roleLoser.signature},${operation})`, /GRANT_ACTOR_DENIED/)
  const consumedRows = await db.$queryRaw<{ jti: string; consumed: boolean }[]>`
    SELECT jti::text,consumed_at IS NOT NULL AS consumed FROM crm_finance_guard.operation_grant WHERE jti IN (${roleWinner.jti}::uuid,${roleLoser.jti}::uuid)`
  assert.equal(consumedRows.find(row => row.jti === roleWinner.jti)?.consumed, true)
  assert.equal(consumedRows.find(row => row.jti === roleLoser.jti)?.consumed, false)
  console.log('SEC01-C keyring: HMAC, lifetime, runtime denial, registration, rollback, concurrent JTI, expiry during lock, retiring and revoked key PASS')
}

main().catch(() => {
  console.error('SEC01-C keyring verification FAILED')
  process.exitCode = 1
}).finally(() => db.$disconnect())
