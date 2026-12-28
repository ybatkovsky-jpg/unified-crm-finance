/**
 * FIN-D.3B-01 filled upgrade check: a REVENUE-only settlement executed on schema 144
 * (with pre-145 JSON payloads that have no costCorrectionIds) must migrate to 145 intact
 * and replay with the same ids and no new financial rows.
 *
 * Usage:
 *   DATABASE_URL=<db at 144> D3B_UPGRADE_STATE=<state.json> npx tsx scripts/fin-d3b-upgrade-db-verify.ts seed
 *   npx prisma migrate deploy
 *   DATABASE_URL=<db at 145> D3B_UPGRADE_STATE=<state.json> npx tsx scripts/fin-d3b-upgrade-db-verify.ts verify
 */
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'
import { claimSettlementExecution } from '@/lib/db/claim-settlement-execution'
import { disconnectPrisma } from '@/lib/db/prisma'
import type { SessionUser } from '@/lib/auth/session'
import {
  canonicalClaimExecutionOperation, claimExecutionOperationHash, CLAIM_EXECUTION_COMMAND_PREFIX,
  type ClaimExecutionOperation,
} from '@/lib/finance/claim-execution-grant-contract'
import { createD3AEnv, executeClaim, makeClaimSettlement, makeProjectFixture, financeCounts } from './d3a-verify-helpers'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test DB required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const statePath = process.env.D3B_UPGRADE_STATE
assert(statePath, 'D3B_UPGRADE_STATE is required')
const mode = process.argv[2]

async function appliedMigrations() {
  const [row] = await db.$queryRaw<Array<{ n: string }>>`
    SELECT count(*)::text AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`
  return Number(row?.n ?? 0)
}

type UpgradeState = {
  claimId: string; settlementId: string; projectId: string; key: string; businessDate: string; requestHash: string
  actorId: string; email: string; name: string; sessionDigest: string
  keyVersion: string; keyMaterialHex: string
  effectIds: string[]; revenueCorrectionIds: string[]
}

async function seed() {
  assert.equal(await appliedMigrations(), 144, 'seed expects the database at migration 144')
  const env = await createD3AEnv(db)
  const project = await makeProjectFixture(db, env)
  const claim = await makeClaimSettlement(db, env, project, { lines: [
    { kind: 'REVENUE_CORRECTION', amountKopecks: 1_000_000n, binding: { originalRevenueRecognitionId: project.originalRevenueId } },
  ] })
  const key = `d3b-upgrade-${randomBytes(8).toString('hex')}`
  const executed = await executeClaim(env, claim, { key, businessDate: project.businessDate })
  assert.equal(executed.data.settlement.status, 'EXECUTED')
  assert.equal(executed.data.effects.length, 1)
  const commandKey = `${CLAIM_EXECUTION_COMMAND_PREFIX}${claim.settlementId}:${key}`

  // Pre-145 code wrote no costCorrectionIds. Simulate those historical payloads while the
  // schema is still 144 (append-only triggers are bypassed only inside this test transaction).
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'")
    await tx.$executeRaw`UPDATE "FinancialCommand" SET "resultJson" = "resultJson" - 'costCorrectionIds' WHERE "idempotencyKey"=${commandKey}`
    await tx.$executeRaw`UPDATE "ClaimEvent" SET payload = payload - 'costCorrectionIds' WHERE "claimId"=${claim.claimId} AND "eventType"='SETTLEMENT_EXECUTED'`
    await tx.$executeRaw`UPDATE "FinanceOutbox" SET payload = payload - 'costCorrectionIds' WHERE "dedupeKey"=${`claim-settlement-executed:${claim.settlementId}`}`
  })
  const storedCommand = await db.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: commandKey } })
  assert.equal(Object.hasOwn(storedCommand.resultJson as object, 'costCorrectionIds'), false, 'historical payload has no costCorrectionIds')
  const actor = env.users.accountant
  const state: UpgradeState = {
    claimId: claim.claimId, settlementId: claim.settlementId, projectId: project.project.id, key,
    businessDate: project.businessDate, requestHash: claim.settlement.requestHash,
    actorId: actor.id, email: actor.email, name: actor.name, sessionDigest: env.sessions.accountant.digest,
    keyVersion: env.keyVersion, keyMaterialHex: env.keyMaterial.toString('hex'),
    effectIds: executed.data.effects.map(effect => effect.id),
    revenueCorrectionIds: executed.data.effects
      .map(effect => effect.revenueRecognitionId)
      .filter((id): id is string => typeof id === 'string'),
  }
  writeFileSync(statePath!, JSON.stringify(state, null, 2) + '\n', 'utf8')
  console.log(`FIN_D3B_UPGRADE_SEED_PASS: historical REVENUE settlement at migration 144; settlement=${claim.settlementId}`)
}

async function verify() {
  const applied = await appliedMigrations()
  assert.equal(applied, 145, 'verify expects the database migrated to 145')
  const state = JSON.parse(readFileSync(statePath!, 'utf8')) as UpgradeState
  const commandKey = `${CLAIM_EXECUTION_COMMAND_PREFIX}${state.settlementId}:${state.key}`
  const command = await db.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: commandKey } })
  assert.equal(command.status, 'POSTED')
  assert.equal(Object.hasOwn(command.resultJson as object, 'costCorrectionIds'), false, 'migration 145 preserved the old resultJson')
  const actor: SessionUser = { id: state.actorId, email: state.email, name: state.name, roleCodes: ['accountant'], isActive: true }

  const operation: ClaimExecutionOperation = {
    endpoint: 'claim-settlement.execute', projectId: state.projectId, commandKey,
    details: {
      claimId: state.claimId, settlementId: state.settlementId, expectedVersion: 2,
      businessDate: state.businessDate, snapshotHash: state.requestHash,
    },
  }
  const now = Math.floor(Date.now() / 1000)
  const payload = {
    iss: 'crm-auth-broker', aud: 'claim_settlement_execute_rpc', jti: randomUUID(), sub: state.actorId,
    sidHash: state.sessionDigest, operationHash: claimExecutionOperationHash(operation),
    iat: now, nbf: now, exp: now + 25, keyVersion: state.keyVersion,
  }
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
  const grant = {
    payload: bytes.toString('base64url'),
    mac: createHmac('sha256', Buffer.from(state.keyMaterialHex, 'hex')).update(bytes).digest('base64url'),
  }
  await db.$queryRawUnsafe('SELECT crm_finance_guard.register_claim_execution_grant($1::text, $2::text)', grant.payload, grant.mac)
  const before = await financeCounts(db)
  const replay = await claimSettlementExecution.execute(
    state.claimId, state.settlementId, state.key,
    { expectedVersion: 2, businessDate: state.businessDate }, actor,
    { grantSource: async () => grant },
  )
  assert.equal(replay.replayed, true)
  assert.deepEqual(replay.data.effects.map(effect => effect.id), state.effectIds)
  assert.deepEqual(replay.data.effects.map(effect => effect.revenueRecognitionId), state.revenueCorrectionIds)
  const after = await financeCounts(db)
  for (const field of Object.keys(before)) {
    if (field === 'consumed_grants') continue
    assert.equal(after[field], before[field], `legacy replay after upgrade must not change ${field}`)
  }
  const replayedCommand = await db.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: commandKey } })
  assert.equal(Object.hasOwn(replayedCommand.resultJson as object, 'costCorrectionIds'), false, 'replay does not rewrite historical rows')
  console.log(`FIN_D3B_UPGRADE_VERIFY_PASS: historical rows intact; REVENUE-only replay through 145 returns the same ids`)
}

async function main() {
  if (mode === 'seed') await seed()
  else if (mode === 'verify') await verify()
  else throw new Error('mode must be seed or verify')
}

main().catch(error => {
  console.error('FIN_D3B_UPGRADE_FAIL:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}).finally(async () => { await db.$disconnect(); await disconnectPrisma() })
