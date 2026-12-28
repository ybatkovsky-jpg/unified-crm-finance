/**
 * FIN-D.3A real concurrency/lock verification (D3A-T04/T12/T13, LOCK-01..07, AUTH-09).
 * Uses real PostgreSQL transactions; each concurrent scenario is repeated 3 times.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { claimSettlementExecution } from '@/lib/db/claim-settlement-execution'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { claimSettlements } from '@/lib/db/claim-settlements'
import { claims } from '@/lib/db/claims'
import { disconnectPrisma } from '@/lib/db/prisma'
import { parseFinanceIdempotencyKey } from '@/lib/finance/recognition-input'
import { claimExecutionOperationHash, CLAIM_EXECUTION_COMMAND_PREFIX, type ClaimExecutionOperation } from '@/lib/finance/claim-execution-grant-contract'
import {
  claimExecutionState, createD3AEnv, executeClaim, expectReject,
  makeClaimSettlement, makeFixture, makeProjectFixture, sessionUser, vladivostokDate,
} from './d3a-verify-helpers'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const marker = (name: string, detail = '') => console.log(`${name}_PASS${detail ? ': ' + detail : ''}`)
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function errorText(reason: unknown) {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}`
  return String(reason)
}
function assertNoDeadlockOrTimeout(text: string) {
  assert(!/40P01|P2028|deadlock|Transaction already closed|timed out|timeout/i.test(text), `unexpected deadlock/timeout: ${text}`)
}
function rejectPattern(text: string) {
  assert(/ConflictError|PostingForbidden|ValidationError|CLAIM_|GRANT_|permission denied|D3A_|Недостаточно полномочий|изменилось|уже исполняется|урегулирование|целостност|поддерживает|истек/i.test(text), `unexpected rejection: ${text}`)
}

async function main() {
  const env = await createD3AEnv(db)

  // ---------- D3A-T04: two concurrent executors (different keys) ----------
  {
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      const [a, b] = await Promise.allSettled([
        executeClaim(env, fx, { key: `d3a-t04-a-${iteration}-${randomUUID().slice(0, 12)}`, actorName: 'accountant' }),
        executeClaim(env, fx, { key: `d3a-t04-b-${iteration}-${randomUUID().slice(0, 12)}`, actorName: 'accountant2' }),
      ])
      const fulfilled = [a, b].filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof executeClaim>>> => r.status === 'fulfilled')
      const rejected = [a, b].filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      assert.equal(fulfilled.length, 1, `iteration ${iteration}: exactly one executor must win`)
      assert.equal(rejected.length, 1, `iteration ${iteration}: exactly one executor must lose`)
      const failure = errorText(rejected[0].reason)
      assertNoDeadlockOrTimeout(failure)
      rejectPattern(failure)
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      assert.equal(state.settlement.status, 'EXECUTED')
      assert.equal(state.claim.settlementStatus, 'SETTLED')
      assert.equal(state.effects.length, 1)
      assert.equal(state.authority.length, 1)
      assert.equal(state.command.filter(c => c.commandType === 'CLAIM_SETTLEMENT_EXECUTE' && c.scopeId === fx.settlementId).length, 1)
    }
    marker('D3A_T04_CONCURRENT_EXECUTORS')
  }

  // ---------- D3A-T12: concurrent correction exhaustion against one ORIGINAL ----------
  {
    for (let iteration = 1; iteration <= 3; iteration++) {
      const project = await makeProjectFixture(db, env)
      const first = await makeClaimSettlement(db, env, project, { lines: [
        { kind: 'REVENUE_CORRECTION', amountKopecks: 30_000_000n, binding: { originalRevenueRecognitionId: project.originalRevenueId } },
      ] })
      const second = await makeClaimSettlement(db, env, project, { lines: [
        { kind: 'REVENUE_CORRECTION', amountKopecks: 30_000_000n, binding: { originalRevenueRecognitionId: project.originalRevenueId } },
      ] })
      const [a, b] = await Promise.allSettled([
        executeClaim(env, { claimId: first.claimId, settlementId: first.settlementId }, { key: `d3a-t12-a-${iteration}-${randomUUID().slice(0, 12)}` }),
        executeClaim(env, { claimId: second.claimId, settlementId: second.settlementId }, { key: `d3a-t12-b-${iteration}-${randomUUID().slice(0, 12)}`, actorName: 'accountant2' }),
      ])
      const fulfilled = [a, b].filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof executeClaim>>> => r.status === 'fulfilled')
      const rejected = [a, b].filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      assert.equal(fulfilled.length, 1, `iteration ${iteration}: only one 30M correction may pass against a 50M original`)
      assert.equal(rejected.length, 1)
      const failure = errorText(rejected[0].reason)
      assertNoDeadlockOrTimeout(failure)
      rejectPattern(failure)
      const corrections = await db.revenueRecognition.findMany({ where: { correctionOfId: project.originalRevenueId, entryType: 'CORRECTION' } })
      const corrected = corrections.reduce((sum, row) => sum + -row.amountKopecks, 0n)
      assert(corrected <= project.revenueKopecks, `over-correction: ${corrected} > ${project.revenueKopecks}`)
      assert.equal(corrections.length, 1)
      const [s1, s2] = await Promise.all([
        db.claimSettlement.findUniqueOrThrow({ where: { id: first.settlementId } }),
        db.claimSettlement.findUniqueOrThrow({ where: { id: second.settlementId } }),
      ])
      assert.deepEqual([s1.status, s2.status].sort(), ['APPROVED', 'EXECUTED'])
    }
    marker('D3A_T12_ORIGINAL_LIMIT_RACE')
  }

  // ---------- D3A-T13 / LOCK-01: execute vs full reverseRevenue on one ORIGINAL ----------
  {
    const businessDate = vladivostokDate()
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      const originalBefore = await db.revenueRecognition.findUniqueOrThrow({ where: { id: fx.originalRevenueId } })
      const [a, b] = await Promise.allSettled([
        executeClaim(env, fx, { key: `d3a-t13-exec-${iteration}-${randomUUID().slice(0, 12)}` }),
        financeRecognition.reverseRevenue(fx.originalRevenueId, `d3a-t13-rev-${iteration}-${randomUUID().slice(0, 12)}`,
          { reasonCode: 'D3A_RACE', businessDate }, { id: env.userIds.accountant }),
      ])
      const fulfilled = [a, b].filter(r => r.status === 'fulfilled')
      const rejected = [a, b].filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      assert.equal(fulfilled.length, 1, `iteration ${iteration}: reverseRevenue and correction must not both win`)
      assert.equal(rejected.length, 1)
      const failure = errorText(rejected[0].reason)
      assertNoDeadlockOrTimeout(failure)
      rejectPattern(failure)
      const originalAfter = await db.revenueRecognition.findUniqueOrThrow({ where: { id: fx.originalRevenueId } })
      assert.deepEqual(originalAfter, originalBefore)
      const correctionCount = await db.revenueRecognition.count({ where: { correctionOfId: fx.originalRevenueId, entryType: 'CORRECTION' } })
      const reversalCount = await db.revenueRecognition.count({ where: { reversalOfId: fx.originalRevenueId, entryType: 'REVERSAL' } })
      assert(correctionCount === 0 || reversalCount === 0, 'correction and full reversal cannot coexist')
      const correctionTotal = await db.revenueRecognition.aggregate({ where: { correctionOfId: fx.originalRevenueId }, _sum: { amountKopecks: true } })
      const reversalTotal = await db.revenueRecognition.aggregate({ where: { reversalOfId: fx.originalRevenueId }, _sum: { amountKopecks: true } })
      const used = -(correctionTotal._sum.amountKopecks ?? 0n) - (reversalTotal._sum.amountKopecks ?? 0n)
      assert(used <= originalBefore.amountKopecks, 'total reductions exceed original')
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      if (state.settlement.status === 'EXECUTED') assert.equal(state.effects.length, 1)
      else assert.equal(state.effects.length, 0)
    }
    marker('D3A_T13_LOCK01_REVERSE_RACE')
  }

  // ---------- LOCK-02: execute vs void ----------
  {
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      const [a, b] = await Promise.allSettled([
        executeClaim(env, fx, { key: `d3a-lock02-exec-${iteration}-${randomUUID().slice(0, 12)}` }),
        claimSettlements.review(fx.claimId, fx.settlementId, 'void', { expectedVersion: 2, reason: 'D3A void race' }, sessionUser(env, 'director')),
      ])
      const fulfilled = [a, b].filter(r => r.status === 'fulfilled')
      const rejected = [a, b].filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      assert.equal(fulfilled.length, 1, `iteration ${iteration}: execute and void cannot both succeed`)
      assert.equal(rejected.length, 1)
      const failure = errorText(rejected[0].reason)
      assertNoDeadlockOrTimeout(failure)
      rejectPattern(failure)
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      assert(['EXECUTED', 'VOIDED'].includes(state.settlement.status))
      if (state.settlement.status === 'EXECUTED') {
        assert.equal(state.effects.length, 1)
        assert.equal(state.claim.settlementStatus, 'SETTLED')
      } else {
        assert.equal(state.effects.length, 0)
        assert.equal(state.claim.settlementStatus, 'PENDING')
      }
    }
    marker('LOCK02_EXECUTE_VS_VOID')
  }

  // ---------- LOCK-03: execute vs claim cancel ----------
  {
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      const [a, b] = await Promise.allSettled([
        executeClaim(env, fx, { key: `d3a-lock03-exec-${iteration}-${randomUUID().slice(0, 12)}` }),
        claims.act(fx.claimId, 'cancel', sessionUser(env, 'manager'), { expectedVersion: 3, reason: 'D3A cancel race' }),
      ])
      assert.equal(a.status, 'fulfilled', `iteration ${iteration}: execution must win while the approved settlement exists`)
      assert.equal(b.status, 'rejected')
      const failure = errorText(b.reason)
      assertNoDeadlockOrTimeout(failure)
      rejectPattern(failure)
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      assert.equal(state.settlement.status, 'EXECUTED')
      assert.equal(state.claim.operationStatus, 'APPROVED')
      assert.equal(state.claim.settlementStatus, 'SETTLED')
      assert.equal(state.effects.length, 1)
    }
    marker('LOCK03_EXECUTE_VS_CANCEL')
  }

  // ---------- LOCK-04: execute vs project soft delete ----------
  {
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      const [a, b] = await Promise.allSettled([
        executeClaim(env, fx, { key: `d3a-lock04-exec-${iteration}-${randomUUID().slice(0, 12)}` }),
        db.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${fx.project.id} AND "deletedAt" IS NULL FOR UPDATE`
          await tx.$executeRaw`UPDATE "Project" SET "deletedAt"=now() WHERE id=${fx.project.id} AND "deletedAt" IS NULL`
        }),
      ])
      assert.equal(a.status, 'fulfilled', `iteration ${iteration}: execution must succeed; delete is blocked while live or serialized after execution`)
      const failure = b.status === 'rejected' ? errorText(b.reason) : ''
      assertNoDeadlockOrTimeout(failure)
      if (b.status === 'rejected') assert(/CLAIM_SETTLEMENT_LIVE_PROJECT_DELETE_FORBIDDEN/.test(failure))
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      assert.equal(state.settlement.status, 'EXECUTED')
      assert.equal(state.effects.length, 1)
      const project = await db.project.findUniqueOrThrow({ where: { id: fx.project.id } })
      if (b.status === 'fulfilled') assert(project.deletedAt, 'delete after execution must be committed when fulfilled')
      else assert.equal(project.deletedAt, null)
    }
    marker('LOCK04_EXECUTE_VS_PROJECT_DELETE')
  }

  // ---------- LOCK-05: execute waits on U0 while the session is revoked ----------
  {
    const session = env.sessions.accountant
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      await db.refreshToken.update({ where: { id: session.id }, data: { revokedAt: null } })
      const blocker = db.$transaction(async tx => {
        await tx.$executeRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
        await tx.$executeRaw`SELECT pg_sleep(1.5)`
      }, { timeout: 15000 })
      await delay(120)
      const execution = executeClaim(env, fx, { key: `d3a-lock05-${iteration}-${randomUUID().slice(0, 12)}` })
      await delay(250)
      await db.refreshToken.update({ where: { id: session.id }, data: { revokedAt: new Date() } })
      const [, result] = await Promise.allSettled([blocker, execution])
      await db.refreshToken.update({ where: { id: session.id }, data: { revokedAt: null } })
      assert.equal(result.status, 'rejected', `iteration ${iteration}: revoked session must be rejected after waiting for the lock`)
      const failure = errorText(result.reason)
      assertNoDeadlockOrTimeout(failure)
      rejectPattern(failure)
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      assert.equal(state.settlement.status, 'APPROVED')
      assert.equal(state.effects.length, 0)
      assert.equal(state.authority.length, 0)
    }
    marker('LOCK05_EXECUTE_VS_SESSION_REVOKE')
  }

  // ---------- RT06: execute waits on Project / ClaimSettlementFence and completes without deadlock ----------
  {
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      const blocker = db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${fx.project.id} FOR UPDATE`
        await tx.$executeRaw`SELECT pg_sleep(0.6)`
      }, { timeout: 15000 })
      await delay(100)
      const execution = executeClaim(env, fx, { key: `d3a-rt06-project-${iteration}-${randomUUID().slice(0, 12)}` })
      const [blocked, result] = await Promise.allSettled([blocker, execution])
      assert.equal(blocked.status, 'fulfilled')
      if (result.status !== 'fulfilled') throw new Error(`RT06 project wait iteration ${iteration}: ${errorText(result.reason)}`)
      assert.equal((await claimExecutionState(db, fx.claimId, fx.settlementId)).settlement.status, 'EXECUTED')
    }
    for (let iteration = 1; iteration <= 3; iteration++) {
      const fx = await makeFixture(db, env)
      const blocker = db.$transaction(async tx => {
        await tx.$queryRaw`SELECT "projectId" FROM "ClaimSettlementFence" WHERE "projectId"=${fx.project.id} FOR UPDATE`
        await tx.$executeRaw`SELECT pg_sleep(0.6)`
      }, { timeout: 15000 })
      await delay(100)
      const execution = executeClaim(env, fx, { key: `d3a-rt06-fence-${iteration}-${randomUUID().slice(0, 12)}` })
      const [blocked, result] = await Promise.allSettled([blocker, execution])
      assert.equal(blocked.status, 'fulfilled')
      if (result.status !== 'fulfilled') throw new Error(`RT06 fence wait iteration ${iteration}: ${errorText(result.reason)}`)
      assert.equal((await claimExecutionState(db, fx.claimId, fx.settlementId)).settlement.status, 'EXECUTED')
    }
    marker('RT06_PROJECT_FENCE_LOCK_ORDER')
  }

  // ---------- LOCK-06: broker key revocation (before execution and racing execution) ----------
  {
    // Pre-revoked key: grant registration must fail before any posting.
    const envPre = await createD3AEnv(db)
    const fxPre = await makeFixture(db, envPre)
    await db.$executeRaw`UPDATE crm_finance_guard.auth_keyver SET status='REVOKED', revoked_at=now(), revoke_reason='D3A key pre-revoked' WHERE version=${envPre.keyVersion}`
    const beforePre = await claimExecutionState(db, fxPre.claimId, fxPre.settlementId)
    await expectReject(executeClaim(envPre, fxPre, { key: `d3a-lock06-pre-${randomUUID().slice(0, 12)}` }), /GRANT_KEY_UNAVAILABLE|GRANT_INVALID|PostingForbidden|ConflictError/i)
    const afterPre = await claimExecutionState(db, fxPre.claimId, fxPre.settlementId)
    assert.equal(afterPre.settlement.status, 'APPROVED')
    assert.equal(afterPre.effects.length, 0)
    assert.equal(afterPre.authority.length, 0)
    assert.deepEqual(afterPre.effects, beforePre.effects)

    for (let iteration = 1; iteration <= 3; iteration++) {
      const envRace = await createD3AEnv(db)
      const fx = await makeFixture(db, envRace)
      const [execution, revocation] = await Promise.allSettled([
        executeClaim(envRace, fx, { key: `d3a-lock06-race-${iteration}-${randomUUID().slice(0, 12)}` }),
        db.$executeRaw`UPDATE crm_finance_guard.auth_keyver SET status='REVOKED', revoked_at=now(), revoke_reason='D3A key race' WHERE version=${envRace.keyVersion}`,
      ])
      assert.equal(revocation.status, 'fulfilled', `iteration ${iteration}: key revocation must complete without deadlock`)
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      if (execution.status === 'fulfilled') {
        assert.equal(state.settlement.status, 'EXECUTED')
        assert.equal(state.effects.length, 1)
      } else {
        const failure = errorText(execution.reason)
        assertNoDeadlockOrTimeout(failure)
        assert(/GRANT_KEY_UNAVAILABLE|GRANT_INVALID|PostingForbidden|ConflictError/i.test(failure), `unexpected key-race failure: ${failure}`)
        assert.equal(state.settlement.status, 'APPROVED')
        assert.equal(state.effects.length, 0)
        assert.equal(state.authority.length, 0)
      }
      const key = await db.$queryRaw<Array<{ status: string }>>`SELECT status FROM crm_finance_guard.auth_keyver WHERE version=${envRace.keyVersion}`
      assert.equal(key[0]?.status, 'REVOKED')
    }
    marker('LOCK06_EXECUTE_VS_KEY_REVOKE')
  }

  // ---------- LOCK-07: server-side command namespace collision ----------
  {
    // LOCK-06 retired the original keyring key; use a fresh active key/session set.
    const env7 = await createD3AEnv(db)
    const fx = await makeFixture(db, env7)
    const key = `d3a-lock07-${randomUUID().slice(0, 12)}`
    const commandKey = `${CLAIM_EXECUTION_COMMAND_PREFIX}${fx.settlementId}:${key}`
    await db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "FinancialCommand" ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","createdAt","updatedAt")
        VALUES (${commandKey},'REVERSE_REVENUE',${env7.userIds.accountant},'PROJECT',${fx.project.id},${fx.project.id},'namespace-collision',now(),now())`
      await tx.$executeRaw`UPDATE "FinancialCommand" SET status='POSTED', "completedAt"=now(), "resultKind"='REVENUE_REVERSAL', "resultJson"='{}'::jsonb
        WHERE "idempotencyKey"=${commandKey}`
    })
    const before = await claimExecutionState(db, fx.claimId, fx.settlementId)
    await expectReject(executeClaim(env7, fx, { key }), /ConflictError|CLAIM_EXECUTION_COMMAND_CONFLICT|изменилось/i)
    const after = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(after.settlement.status, 'APPROVED')
    assert.equal(after.effects.length, 0)
    assert.equal(after.authority.length, 0)
    assert.deepEqual(after.effects, before.effects)
    assert.throws(() => parseFinanceIdempotencyKey('claim-settlement-execute:reserved-prefix-key'), /ключ идемпотентности/i)
    marker('LOCK07_COMMAND_NAMESPACE_COLLISION')
  }

  // ---------- AUTH-09: grant expires while execute waits on U0 ----------
  {
    for (let iteration = 1; iteration <= 3; iteration++) {
      // LOCK-06 retired the original keyring key, so use a fresh active key/session set here.
      const envAuth = await createD3AEnv(db)
      const fx = await makeFixture(db, envAuth)
      const source = async (operation: ClaimExecutionOperation) => {
        const signed = await envAuth.signGrant({ actorName: 'accountant', aud: 'claim_settlement_execute_rpc', operationHash: claimExecutionOperationHash(operation), ttlSeconds: 3 })
        return signed.grant
      }
      const blocker = db.$transaction(async tx => {
        await tx.$executeRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
        await tx.$executeRaw`SELECT pg_sleep(4)`
      }, { timeout: 20000 })
      await delay(120)
      const key = `d3a-auth09-${iteration}-${randomUUID().slice(0, 12)}`
      const execution = claimSettlementExecution.execute(fx.claimId, fx.settlementId, key, { expectedVersion: 2 }, sessionUser(envAuth, 'accountant'), { grantSource: source })
      await delay(200)
      const [, result] = await Promise.allSettled([blocker, execution])
      assert.equal(result.status, 'rejected', `iteration ${iteration}: expired grant must be rejected after lock wait`)
      const failure = errorText(result.reason)
      assertNoDeadlockOrTimeout(failure)
      assert(/ConflictError|GRANT_EXPIRED|истек|изменилось/i.test(failure), `unexpected expiry failure: ${failure}`)
      const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
      assert.equal(state.settlement.status, 'APPROVED')
      assert.equal(state.effects.length, 0)
      assert.equal(state.authority.length, 0)
    }
    marker('AUTH09_GRANT_EXPIRES_DURING_WAIT')
  }

  console.log('FIN_D3A_CONCURRENCY_DB_ALL_PASS')
}

main().catch(error => {
  console.error('FIN_D3A_CONCURRENCY_DB_FAIL:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}).finally(async () => {
  await db.$disconnect()
  await disconnectPrisma()
})
