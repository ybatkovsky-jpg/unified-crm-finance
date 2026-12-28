/**
 * FIN-D.3A real PostgreSQL verification (sequential matrix; concurrency is in
 * fin-d3a-concurrency-db-verify.ts). Isolated local database only.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { claimSettlementExecution } from '@/lib/db/claim-settlement-execution'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { getReconciliation } from '@/lib/db/finance-reconciliation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { parseFinanceIdempotencyKey } from '@/lib/finance/recognition-input'
import {
  canonicalClaimExecutionOperation, claimExecutionOperationHash, CLAIM_EXECUTION_COMMAND_PREFIX,
  type ClaimExecutionOperation,
} from '@/lib/finance/claim-execution-grant-contract'
import {
  claimExecutionState, consumedAt, createD3AEnv, executeClaim, expectReject, financeCounts,
  makeClaimSettlement, makeFixture, makeProjectFixture, makeReceiptGrant, sessionUser, vladivostokDate,
} from './d3a-verify-helpers'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const marker = (name: string, detail = '') => console.log(`${name}_PASS${detail ? ': ' + detail : ''}`)

async function dropTestObjects() {
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS d3a_test_fail ON public."ClaimFinancialEffect"')
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS d3a_test_commit_fail ON public."ClaimSettlement"')
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS aaa_d3a_test_corrupt ON public."FinancialCommand"')
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS aaa_d3a_corrupt_audit ON public."AuditLog"')
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS aaa_d3a_corrupt_outbox ON public."FinanceOutbox"')
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.d3a_test_fail()')
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.d3a_test_commit_fail()')
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.d3a_test_corrupt()')
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.d3a_test_corrupt_audit()')
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.d3a_test_corrupt_outbox()')
}

async function addAuditCorruptTrigger() {
  await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.d3a_test_corrupt_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW."entityType"='claim_settlement' AND NEW.action='claim_settlement_executed' THEN
        NEW.metadata := jsonb_set(coalesce(NEW.metadata, '{}'::jsonb), '{commandKey}', '"forged"'::jsonb);
      END IF;
      RETURN NEW;
    END $$;`)
  await db.$executeRawUnsafe(`CREATE TRIGGER aaa_d3a_corrupt_audit BEFORE INSERT ON public."AuditLog"
    FOR EACH ROW EXECUTE FUNCTION public.d3a_test_corrupt_audit()`)
}

async function addOutboxCorruptTrigger() {
  await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.d3a_test_corrupt_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.topic='CLAIM_SETTLEMENT_EXECUTED' THEN
        NEW.payload := jsonb_set(coalesce(NEW.payload, '{}'::jsonb), '{commandKey}', '"forged"'::jsonb);
      END IF;
      RETURN NEW;
    END $$;`)
  await db.$executeRawUnsafe(`CREATE TRIGGER aaa_d3a_corrupt_outbox BEFORE INSERT ON public."FinanceOutbox"
    FOR EACH ROW EXECUTE FUNCTION public.d3a_test_corrupt_outbox()`)
}

async function addFailTrigger(claimLineId: string) {
  await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.d3a_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'D3A_TEST_INJECTED_FAILURE'; END $$;`)
  await db.$executeRawUnsafe(`CREATE TRIGGER d3a_test_fail BEFORE INSERT ON public."ClaimFinancialEffect"
    FOR EACH ROW WHEN (NEW."claimLineId" = '${claimLineId}') EXECUTE FUNCTION public.d3a_test_fail()`)
}

async function addCommitFailTrigger() {
  await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.d3a_test_commit_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'D3A_TEST_COMMIT_FAILURE'; END $$;`)
  await db.$executeRawUnsafe(`CREATE CONSTRAINT TRIGGER d3a_test_commit_fail AFTER UPDATE ON public."ClaimSettlement"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.d3a_test_commit_fail()`)
}

async function addCorruptCommandTrigger(commandKey: string) {
  await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.d3a_test_corrupt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW."resultJson" := jsonb_set(coalesce(NEW."resultJson", '{}'::jsonb), '{effectIds}', '["bogus-effect-id"]'::jsonb); RETURN NEW; END $$;`)
  await db.$executeRawUnsafe(`CREATE TRIGGER aaa_d3a_test_corrupt BEFORE UPDATE ON public."FinancialCommand"
    FOR EACH ROW WHEN (NEW."idempotencyKey" = '${commandKey}' AND NEW.status = 'POSTED') EXECUTE FUNCTION public.d3a_test_corrupt()`)
}

async function main() {
  await dropTestObjects()
  const env = await createD3AEnv(db)
  const director = env.userIds.director
  const accountant = env.userIds.accountant
  const accountant2 = env.userIds.accountant2
  const businessDate = vladivostokDate()
  const periodKey = businessDate.slice(0, 7)

  // ---------- D3A-T01 / T16: successful pilot, independent financial oracle ----------
  const fx1 = await makeFixture(db, env)
  {
    const originalBefore = await db.revenueRecognition.findUniqueOrThrow({ where: { id: fx1.originalRevenueId } })
    const costsBefore = await db.costRecognition.findMany({ where: { projectId: fx1.project.id }, orderBy: { id: 'asc' } })
    const res = await executeClaim(env, fx1, { key: 'd3a-success-key-00000001' })
    assert.equal(res.replayed, false)
    const state = await claimExecutionState(db, fx1.claimId, fx1.settlementId)
    assert.equal(state.settlement.status, 'EXECUTED')
    assert.equal(state.settlement.version, 3)
    assert.equal(state.settlement.executedBy, accountant)
    assert.equal(state.settlement.executionCommandKey, res.data.commandKey)
    assert(state.settlement.executedAt)
    assert.equal(state.claim.settlementStatus, 'SETTLED')
    assert.equal(state.claim.operationStatus, 'APPROVED')
    assert.equal(state.claim.version, 4)
    assert(state.claim.Lines.every(line => line.status === 'EXECUTED'))
    assert.equal(state.effects.length, 1)
    assert.equal(state.effects[0].kind, 'REVENUE_CORRECTION')
    assert.equal(state.effects[0].amountKopecks, 10_000_000n)
    assert.equal(state.effects[0].claimId, fx1.claimId)
    assert.equal(state.effects[0].claimLineId, fx1.lineSpecs[0].id)
    const correction = state.corrections.find(row => row.id === state.effects[0].revenueRecognitionId)
    assert(correction, 'correction row must exist')
    assert.equal(correction.entryType, 'CORRECTION')
    assert.equal(correction.amountKopecks, -10_000_000n)
    assert.equal(correction.correctionOfId, fx1.originalRevenueId)
    assert.equal(correction.claimSettlementLineId, state.effects[0].settlementLineId)
    assert.equal(correction.commandKey, res.data.commandKey)
    assert.equal(correction.periodKey, periodKey)
    assert.deepEqual(await db.revenueRecognition.findUniqueOrThrow({ where: { id: fx1.originalRevenueId } }), originalBefore)
    assert.deepEqual(await db.costRecognition.findMany({ where: { projectId: fx1.project.id }, orderBy: { id: 'asc' } }), costsBefore)
    const command = await db.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: res.data.commandKey } })
    assert.equal(command.status, 'POSTED')
    assert.equal(command.commandType, 'CLAIM_SETTLEMENT_EXECUTE')
    assert.equal(command.resultKind, 'CLAIM_SETTLEMENT_EXECUTION')
    assert.equal(command.resultId, fx1.settlementId)
    const resultJson = command.resultJson as { effectIds: string[]; revenueCorrectionIds: string[]; executedBy: string; requestHash: string }
    assert.deepEqual(resultJson.effectIds, [state.effects[0].id])
    assert.deepEqual(resultJson.revenueCorrectionIds, [correction.id])
    assert.equal(resultJson.executedBy, accountant)
    assert.equal(resultJson.requestHash.length, 64)
    const event = state.event.find(e => e.eventType === 'SETTLEMENT_EXECUTED')
    assert(event)
    assert.equal(event.claimVersion, 4)
    assert.equal(event.actorId, accountant)
    assert.equal((event.payload as { settlementId?: string }).settlementId, fx1.settlementId)
    assert.equal(state.audit.length, 1)
    assert.equal(state.audit[0].action, 'claim_settlement_executed')
    assert.equal(state.audit[0].userId, accountant)
    assert.equal(state.outbox.length, 1)
    assert.equal(state.outbox[0].topic, 'CLAIM_SETTLEMENT_EXECUTED')
    assert.equal(state.authority.length, 1)
    assert.equal(state.authority[0].actor_id, accountant)
    assert.equal(state.authority[0].expected_version, 2)
    const financial = await getProjectFinancialResult(fx1.project.id)
    assert(financial)
    assert.equal(financial.recognizedRevenueKopecks, '40000000')
    assert.equal(financial.recognizedCostKopecks, '24000000')
    assert.equal(financial.grossProfitKopecks, '16000000')
    assert.equal(financial.wipKopecks, '0')
    assert.equal(financial.grossMarginBasisPoints, '4000')
    const reconciliation = await getReconciliation({ projectId: fx1.project.id, codes: ['INV-02'] })
    const inv02 = reconciliation?.findings.find(f => f.code === 'INV-02')
    assert(inv02, 'INV-02 finding expected')
    assert.equal(inv02.status, 'PASS')
    assert.equal(inv02.expectedKopecks, '16000000')
    assert.equal(inv02.actualKopecks, '16000000')
    marker('D3A_T01_T16')
  }

  // ---------- D3A-T02 / T09: idempotent replay after lost HTTP response ----------
  {
    const before = await financeCounts(db)
    const replays = await Promise.all([
      executeClaim(env, fx1, { key: 'd3a-success-key-00000001' }),
      executeClaim(env, fx1, { key: 'd3a-success-key-00000001' }),
    ])
    for (const replay of replays) {
      assert.equal(replay.replayed, true)
      assert.equal(replay.data.effects.length, 1)
      assert.equal(replay.data.commandKey, replays[0].data.commandKey)
    }
    const after = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'cost_recognitions', 'cost_events', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[key], before[key], `replay must not change ${key}`)
    }
    marker('D3A_T02_T09')
  }

  // ---------- D3A-T03: changed payload or another actor with the same key -> 409 ----------
  {
    const before = await financeCounts(db)
    await expectReject(executeClaim(env, fx1, { key: 'd3a-success-key-00000001', expectedVersion: 3 }), /ConflictError|изменилось|comанд|команд/i, 'changed expectedVersion')
    await expectReject(executeClaim(env, fx1, { key: 'd3a-success-key-00000001', actorName: 'accountant2' }), /ConflictError|изменилось|исполняется/i, 'different actor')
    const after = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[key], before[key], `rejected replay must not change ${key}`)
    }
    marker('D3A_T03')
  }

  // ---------- D3A-T10: tampering with approved snapshot is rejected ----------
  {
    const before = await claimExecutionState(db, fx1.claimId, fx1.settlementId)
    await expectReject(db.$executeRaw`UPDATE "ClaimSettlementLine" SET binding='{}'::jsonb WHERE "settlementId"=${fx1.settlementId}`, /append-only|CLAIM_SETTLEMENT_LINE/, 'settlement line update')
    await expectReject(db.$executeRaw`UPDATE "ClaimSettlement" SET "requestHash"=${'f'.repeat(64)} WHERE id=${fx1.settlementId}`, /CLAIM_SETTLEMENT_REVIEW|check constraint|CLAIM_SETTLEMENT/, 'settlement requestHash update')
    await expectReject(db.$executeRaw`DELETE FROM "ClaimSettlementLine" WHERE "settlementId"=${fx1.settlementId}`, /append-only|delete|CLAIM_SETTLEMENT/i, 'settlement line delete')
    const after = await claimExecutionState(db, fx1.claimId, fx1.settlementId)
    assert.deepEqual(after.settlement, before.settlement)
    assert.deepEqual(after.effects, before.effects)
    marker('D3A_T10')
  }

  // ---------- D3A-T14: unsupported effect kind fails closed before any writes ----------
  {
    const fx = await makeFixture(db, env, { lines: [{ kind: 'ADDITIONAL_MATERIAL', amountKopecks: 1_000_000n, binding: { sourceMode: 'CLAIM_COST' } }] })
    const before = await financeCounts(db)
    await expectReject(executeClaim(env, fx), /ConflictError|FIN-D\.3A|поддерживает/i, 'unsupported effect')
    const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(state.settlement.status, 'APPROVED')
    assert.equal(state.effects.length, 0)
    assert.equal(state.authority.length, 0)
    const after = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[key], before[key], `unsupported effect must not change ${key}`)
    }
    marker('D3A_T14')
  }

  // ---------- D3A-T19 / AUTH-07: forged/receipt/foreign grant cannot post ----------
  {
    const fx = await makeFixture(db, env)
    const receipt = await makeReceiptGrant(env, 'accountant')
    const before = await financeCounts(db)
    await expectReject(executeClaim(env, fx, { grant: receipt.grant }), /PostingForbidden|Недостаточно полномочий|GRANT/i, 'receipt grant')
    const foreignSource = env.claimGrantSource('accountant')
    const beforeCounts = await financeCounts(db)
    await expectReject(claimSettlementExecution.execute(
      fx.claimId, fx.settlementId, `d3a-foreign-key-${randomUUID().slice(0, 12)}`,
      { expectedVersion: 2 }, sessionUser(env, 'accountant'),
      { grantSource: async (operation) => {
        const foreign = await foreignSource.source({ ...operation, details: { ...operation.details, settlementId: randomUUID() } })
        return foreign
      } },
    ), /PostingForbidden|GRANT|Недостаточно полномочий/i, 'grant for another operation')
    const after = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[key], before[key], `forged grant must not change ${key}`)
      assert.equal(after[key], beforeCounts[key], `foreign grant must not change ${key}`)
    }
    marker('D3A_T19_AUTH07')
  }

  // ---------- D3A-T05: revoked session / revoked accountant role ----------
  {
    const fx = await makeFixture(db, env)
    const session2 = env.sessions.accountant2
    await db.refreshToken.update({ where: { id: session2.id }, data: { revokedAt: new Date() } })
    const before = await financeCounts(db)
    await expectReject(executeClaim(env, fx, { actorName: 'accountant2' }), /PostingForbidden|Недостаточно полномочий/i, 'revoked session')
    await db.refreshToken.update({ where: { id: session2.id }, data: { revokedAt: null } })
    const role = await db.role.findUniqueOrThrow({ where: { code: 'accountant' } })
    const assignment = await db.userRole.findUniqueOrThrow({ where: { userId_roleId: { userId: accountant2, roleId: role.id } } })
    await db.userRole.delete({ where: { userId_roleId: { userId: accountant2, roleId: role.id } } })
    await expectReject(executeClaim(env, fx, { actorName: 'accountant2' }), /PostingForbidden|Недостаточно полномочий/i, 'revoked role')
    await db.userRole.create({ data: { userId: accountant2, roleId: role.id } })
    void assignment
    const after = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[key], before[key], `revoked actor must not change ${key}`)
    }
    const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(state.settlement.status, 'APPROVED')
    marker('D3A_T05')
  }

  // ---------- D3A-FIX-01: executor must be independent from the approver ----------
  {
    const project = await makeProjectFixture(db, env)
    const claim = await makeClaimSettlement(db, env, project, { settlementApprover: env.userIds.directorAccountant })
    const fxIndependent = { claimId: claim.claimId, settlementId: claim.settlementId }
    const before = await financeCounts(db)
    await expectReject(executeClaim(env, fxIndependent, { actorName: 'directorAccountant' }),
      /PostingForbidden|Недостаточно полномочий|независим/i, 'executor equals approver')
    const state = await claimExecutionState(db, claim.claimId, claim.settlementId)
    assert.equal(state.settlement.status, 'APPROVED')
    assert.equal(state.effects.length, 0)
    assert.equal(state.authority.length, 0)
    const after = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[key], before[key], `executor-approver conflict must not change ${key}`)
    }
    marker('D3A_FIX01_EXECUTOR_INDEPENDENCE')
  }

  // ---------- D3A-T06: closed period rejected atomically; reopen allows exactly one execution ----------
  {
    const fx = await makeFixture(db, env)
    const usedPeriods = new Set((await db.periodClose.findMany({ select: { period: true } })).map(row => row.period))
    let testPeriod = ''
    for (let year = 2010; year < 2100 && !testPeriod; year++) {
      for (let month = 1; month <= 12; month++) {
        const candidate = `${year}-${String(month).padStart(2, '0')}`
        if (!usedPeriods.has(candidate)) { testPeriod = candidate; break }
      }
    }
    assert(testPeriod, 'free period for the closed-period test')
    const testBusinessDate = `${testPeriod}-15`
    await db.$executeRawUnsafe(`INSERT INTO "PeriodClose" (id, period, "isClosed", "isReopened", "closedBy", "closedAt", "createdAt", "updatedAt")
      VALUES ('${randomUUID()}', '${testPeriod}', true, false, '${director}', now(), now(), now())`)
    const before = await financeCounts(db)
    const key = `d3a-closed-period-${randomUUID().slice(0, 12)}`
    await expectReject(executeClaim(env, fx, { key, businessDate: testBusinessDate }), /ConflictError|период закрыт|CRM_PERIOD_CLOSED/i, 'closed period')
    let state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(state.settlement.status, 'APPROVED')
    assert.equal(state.effects.length, 0)
    assert.equal(state.authority.length, 0)
    const afterClosed = await financeCounts(db)
    for (const k of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(afterClosed[k], before[k], `closed period must not change ${k}`)
    }
    await db.$executeRawUnsafe(`UPDATE "PeriodClose" SET "isClosed"=false, "isReopened"=true, "reopenedBy"='${director}', "reopenedAt"=now(),
      reason='D3A isolated test reopen', "updatedAt"=now() WHERE period='${testPeriod}' AND "isClosed"`)
    const reopened = await executeClaim(env, fx, { key, businessDate: testBusinessDate })
    assert.equal(reopened.replayed, false)
    const replay = await executeClaim(env, fx, { key, businessDate: testBusinessDate })
    assert.equal(replay.replayed, true)
    state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(state.effects.length, 1)
    marker('D3A_T06')
  }

  // ---------- D3A-T07 / T17 / T18 / AUTH-10: error after first correction rolls back everything ----------
  {
    const project = await makeProjectFixture(db, env)
    const claim = await makeClaimSettlement(db, env, project, { lines: [
      { kind: 'REVENUE_CORRECTION', amountKopecks: 10_000_000n, binding: { originalRevenueRecognitionId: project.originalRevenueId } },
      { kind: 'REVENUE_CORRECTION', amountKopecks: 5_000_000n, binding: { originalRevenueRecognitionId: project.originalRevenueId } },
    ] })
    const fx7 = { ...project, claimId: claim.claimId, settlementId: claim.settlementId, lineSpecs: claim.lineSpecs }
    const secondLine = fx7.lineSpecs[1]
    await addFailTrigger(secondLine.id)
    const gs = env.claimGrantSource('accountant')
    const key = `d3a-rollback-key-${randomUUID().slice(0, 16)}`
    const before = await financeCounts(db)
    try {
      await expectReject(claimSettlementExecution.execute(
        fx7.claimId, fx7.settlementId, key, { expectedVersion: 2 }, sessionUser(env, 'accountant'), { grantSource: gs.source },
      ), /D3A_TEST_INJECTED_FAILURE/, 'mid-execution failure')
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS d3a_test_fail ON public."ClaimFinancialEffect"')
    }
    const last = gs.last()
    assert(last)
    assert.equal(await consumedAt(db, last.jti), null)
    assert.equal(last.operation.details.claimId, fx7.claimId)
    assert.equal(canonicalClaimExecutionOperation(last.operation), last.canonical)
    let state = await claimExecutionState(db, fx7.claimId, fx7.settlementId)
    assert.equal(state.settlement.status, 'APPROVED')
    assert.equal(state.claim.settlementStatus, 'PENDING')
    assert.equal(state.effects.length, 0)
    assert.equal(state.corrections.length, 0)
    assert.equal(state.authority.length, 0)
    assert.equal(state.command.some(c => c.idempotencyKey === last.operation.commandKey), false)
    assert.equal(state.claim.Lines.every(line => line.status === 'DRAFT'), true)
    const after = await financeCounts(db)
    for (const k of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[k], before[k], `failed execution must not change ${k}`)
    }
    const retry = await executeClaim(env, fx7, { key })
    assert.equal(retry.replayed, false)
    state = await claimExecutionState(db, fx7.claimId, fx7.settlementId)
    assert.equal(state.effects.length, 2)
    assert.equal(state.corrections.length, 2)
    assert.deepEqual(state.effects.map(e => e.amountKopecks).sort((a, b) => (a < b ? -1 : 1)), [5_000_000n, 10_000_000n])
    const financial = await getProjectFinancialResult(fx7.project.id)
    assert.equal(financial?.recognizedRevenueKopecks, '35000000')
    assert.equal(financial?.grossProfitKopecks, '11000000')
    marker('D3A_T07_T17_T18_AUTH10')
  }

  // ---------- D3A-T08: failure immediately before COMMIT (deferred trigger) ----------
  {
    const fx = await makeFixture(db, env)
    await addCommitFailTrigger()
    const before = await financeCounts(db)
    const key = `d3a-commit-fail-${randomUUID().slice(0, 14)}`
    try {
      await expectReject(executeClaim(env, fx, { key }), /D3A_TEST_COMMIT_FAILURE|D3A_TEST/i, 'commit failure')
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS d3a_test_commit_fail ON public."ClaimSettlement"')
    }
    const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(state.settlement.status, 'APPROVED')
    assert.equal(state.effects.length, 0)
    assert.equal(state.authority.length, 0)
    const after = await financeCounts(db)
    for (const k of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[k], before[k], `commit failure must not change ${k}`)
    }
    const retry = await executeClaim(env, fx, { key })
    assert.equal(retry.replayed, false)
    assert.equal((await claimExecutionState(db, fx.claimId, fx.settlementId)).effects.length, 1)
    marker('D3A_T08')
  }

  // ---------- D3A-T15: correcting a completed project is allowed in an open period ----------
  {
    const fx = await makeFixture(db, env)
    await db.project.update({ where: { id: fx.project.id }, data: { status: 'completed' } })
    const res = await executeClaim(env, fx)
    assert.equal(res.replayed, false)
    const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(state.claim.operationStatus, 'APPROVED')
    assert.equal(state.settlement.status, 'EXECUTED')
    const project = await db.project.findUniqueOrThrow({ where: { id: fx.project.id } })
    assert.equal(project.status, 'completed')
    marker('D3A_T15')
  }

  // ---------- AUTH-08: a consumed grant / old authority cannot be reused ----------
  {
    const fx = await makeFixture(db, env)
    const gs = env.claimGrantSource('accountant')
    const key = `d3a-authority-reuse-${randomUUID().slice(0, 12)}`
    await claimSettlementExecution.execute(fx.claimId, fx.settlementId, key, { expectedVersion: 2 }, sessionUser(env, 'accountant'), { grantSource: gs.source })
    const last = gs.last()
    assert(last)
    assert(await consumedAt(db, last.jti))
    await expectReject(db.$transaction(async tx => {
      await tx.$queryRaw`SELECT crm_finance_guard.authorize_claim_settlement_execution(${last.grant.payload}, ${last.grant.mac}, ${last.canonical})`
    }), /GRANT_ALREADY_CONSUMED/, 'reuse consumed grant')
    const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    const effect = state.effects[0]
    await expectReject(db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "ClaimFinancialEffect" (id,"claimId","claimLineId","settlementId","settlementLineId",kind,"amountKopecks","commandKey","businessDate","periodKey","revenueRecognitionId")
        VALUES (${randomUUID()},${fx.claimId},${effect.claimLineId},${fx.settlementId},${effect.settlementLineId},'REVENUE_CORRECTION',${effect.amountKopecks},${effect.commandKey},${effect.businessDate},${effect.periodKey},${effect.revenueRecognitionId})`
    }), /CLAIM_EFFECT_SCOPE_INVALID|CLAIM_EFFECT_AUTHORITY_REQUIRED|CLAIM_EXECUTION_/i, 'old authority direct effect insert')
    marker('AUTH08')
  }

  // ---------- D3A-T20: commit-time reconciliation rejects a forged resultJson ----------
  {
    const fx = await makeFixture(db, env)
    const key = `d3a-reconcile-fail-${randomUUID().slice(0, 12)}`
    const commandKey = `claim-settlement-execute:${fx.settlementId}:${key}`
    await addCorruptCommandTrigger(commandKey)
    const before = await financeCounts(db)
    try {
      await expectReject(executeClaim(env, fx, { key }), /ConflictError|целостност|CLAIM_EXECUTION/i, 'commit-time reconciliation')
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS aaa_d3a_test_corrupt ON public."FinancialCommand"')
    }
    const state = await claimExecutionState(db, fx.claimId, fx.settlementId)
    assert.equal(state.settlement.status, 'APPROVED')
    assert.equal(state.effects.length, 0)
    assert.equal(state.authority.length, 0)
    const after = await financeCounts(db)
    for (const k of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[k], before[k], `reconciliation failure must not change ${k}`)
    }
    const retry = await executeClaim(env, fx, { key })
    assert.equal(retry.replayed, false)
    marker('D3A_T20')
  }

  // ---------- D3A-T11: runtime role cannot create authority or direct financial rows ----------
  // FIN-D.3A-REMEDIATION-02: runtime now legitimately has the minimal claim-execute DML
  // privileges, so direct writes are stopped by the domain guards / PK-FK checks instead of
  // by a blanket table permission. Authority DML stays completely forbidden.
  {
    const fxT11 = await makeFixture(db, env)
    const attemptRuntime = async (sql: string, pattern: RegExp) => expectReject(
      db.$transaction(async tx => { await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime'); await tx.$executeRawUnsafe(sql) }),
      pattern,
    )
    await attemptRuntime(`INSERT INTO "ClaimFinancialEffect" (id,"claimId","claimLineId","settlementId","settlementLineId",kind,"amountKopecks","commandKey","businessDate","periodKey","revenueRecognitionId") VALUES ('x','x','x','x','x','REVENUE_CORRECTION',1,'x',current_date,'2026-12','x')`, /permission denied|CLAIM_EFFECT_SCOPE_INVALID|CLAIM_FINANCIAL_EXECUTION/i)
    await attemptRuntime(`INSERT INTO crm_finance_guard.claim_settlement_authority (id) VALUES (gen_random_uuid())`, /permission denied/i)
    await attemptRuntime(`UPDATE "ClaimSettlement" SET status='EXECUTED', version=3, "executedBy"='${env.userIds.accountant}', "executedAt"=now(), "executionCommandKey"='x', "updatedAt"=now() WHERE id='${fxT11.settlementId}'`, /CLAIM_SETTLEMENT_|CLAIM_EXECUTION_/)
    await attemptRuntime(`SELECT crm_finance_guard.authorize_claim_settlement_execution('x','y','{}')`, /GRANT_INVALID/)
    await attemptRuntime(`SELECT crm_finance_guard.register_claim_execution_grant('x','y')`, /permission denied/i)
    assert.equal((await db.claimSettlement.findUniqueOrThrow({ where: { id: fxT11.settlementId } })).status, 'APPROVED')
    marker('D3A_T11')
  }

  // ---------- RT01: pre-existing AuditLog/Outbox rows cannot substitute for the real operation ----------
  {
    const before = await financeCounts(db)
    const fx = await makeFixture(db, env)
    const beforeWithFixture = await financeCounts(db)
    await db.$executeRaw`INSERT INTO "AuditLog" (id,"userId","entityType","entityId",action,changes,metadata,"createdAt")
      VALUES (${randomUUID()},${director},'claim_settlement',${fx.settlementId},'claim_settlement_executed','{}'::jsonb,
        '{"claimId":"fake","commandKey":"fake","projectId":"fake"}'::jsonb,(now() AT TIME ZONE 'UTC'))`
    const baseline = await financeCounts(db)
    await expectReject(executeClaim(env, fx, { key: `d3a-rt01-fake-audit-${randomUUID().slice(0, 10)}` }),
      /ConflictError|целостност|CLAIM_EXECUTION_AUDIT/i, 'pre-existing fake audit row')
    const after = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'outbox', 'audit', 'authorities']) {
      assert.equal(after[key], baseline[key], `fake audit substitution must not change ${key}`)
    }
    assert.equal((await claimExecutionState(db, fx.claimId, fx.settlementId)).settlement.status, 'APPROVED')
    void before; void beforeWithFixture
    marker('RT01A_AUDIT_SUBSTITUTION_DENIED')

    const fxOutbox = await makeFixture(db, env)
    const fakeDedupe = `fake-claim-executed-${randomUUID()}`
    await db.$executeRaw`INSERT INTO "FinanceOutbox" (id,topic,"dedupeKey",payload,status,attempts,"availableAt","createdAt","updatedAt")
      VALUES (${randomUUID()},'CLAIM_SETTLEMENT_EXECUTED',${fakeDedupe},
        ${JSON.stringify({ settlementId: fxOutbox.settlementId, claimId: fxOutbox.claimId, commandKey: 'fake' })}::jsonb,
        'PENDING',0,(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'))`
    const baselineOutbox = await financeCounts(db)
    await expectReject(executeClaim(env, fxOutbox, { key: `d3a-rt01-fake-outbox-${randomUUID().slice(0, 10)}` }),
      /ConflictError|целостност|CLAIM_EXECUTION_OUTBOX/i, 'pre-existing fake outbox row')
    const afterOutbox = await financeCounts(db)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'outbox', 'audit', 'authorities']) {
      assert.equal(afterOutbox[key], baselineOutbox[key], `fake outbox substitution must not change ${key}`)
    }
    assert.equal((await claimExecutionState(db, fxOutbox.claimId, fxOutbox.settlementId)).settlement.status, 'APPROVED')
    marker('RT01B_OUTBOX_SUBSTITUTION_DENIED')

    const fxAuditPayload = await makeFixture(db, env)
    const auditKey = `d3a-rt01-audit-payload-${randomUUID().slice(0, 10)}`
    await addAuditCorruptTrigger()
    try {
      await expectReject(executeClaim(env, fxAuditPayload, { key: auditKey }), /ConflictError|целостност|CLAIM_EXECUTION_AUDIT/i, 'audit payload corruption')
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS aaa_d3a_corrupt_audit ON public."AuditLog"')
    }
    const retriedAudit = await executeClaim(env, fxAuditPayload, { key: auditKey })
    assert.equal(retriedAudit.replayed, false)
    marker('RT01C_AUDIT_PAYLOAD_MISMATCH_DENIED')

    const fxOutboxPayload = await makeFixture(db, env)
    const outboxKey = `d3a-rt01-outbox-payload-${randomUUID().slice(0, 10)}`
    await addOutboxCorruptTrigger()
    try {
      await expectReject(executeClaim(env, fxOutboxPayload, { key: outboxKey }), /ConflictError|целостност|CLAIM_EXECUTION_OUTBOX/i, 'outbox payload corruption')
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS aaa_d3a_corrupt_outbox ON public."FinanceOutbox"')
    }
    const retriedOutbox = await executeClaim(env, fxOutboxPayload, { key: outboxKey })
    assert.equal(retriedOutbox.replayed, false)
    marker('RT01D_OUTBOX_PAYLOAD_MISMATCH_DENIED')
  }

  // ---------- RT02: D3A pilot executes only the complete claim settlement ----------
  {
    const fx = await makeFixture(db, env)
    const current = await db.claimSettlement.findUniqueOrThrow({ where: { id: fx.settlementId } })
    const secondId = randomUUID()
    await expectReject(db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "ClaimSettlement" (id,"claimId","claimVersion","idempotencyKey","requestHash","createdBy","createdAt","updatedAt")
        VALUES (${secondId},${fx.claimId},3,${secondId},${current.requestHash},${env.userIds.accountant},(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'))`
    }), /23505|unique|duplicate|CLAIM_SETTLEMENT/i, 'second live settlement for one claim')
    await expectReject(db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "ClaimLine" (id,"claimId","lineKind","amountKopecks",description,"updatedAt")
        VALUES (${randomUUID()},${fx.claimId},'REVENUE_CORRECTION',100,'late obligation',(now() AT TIME ZONE 'UTC'))`
    }), /CLAIM_LINE|CLAIM_LINE_PARENT_EVENT_REQUIRED/i, 'late claim obligation after approval')
    const res = await executeClaim(env, fx, { key: `d3a-rt02-${randomUUID().slice(0, 12)}` })
    assert.equal(res.replayed, false)
    const thirdId = randomUUID()
    await expectReject(db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "ClaimSettlement" (id,"claimId","claimVersion","idempotencyKey","requestHash","createdBy","createdAt","updatedAt")
        VALUES (${thirdId},${fx.claimId},4,${thirdId},${current.requestHash},${env.userIds.accountant},(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'))`
    }), /CLAIM_SETTLEMENT|CLAIM_SETTLEMENT_CASE_INELIGIBLE/i, 'settlement after full execution')
    marker('RT02_FULL_CLAIM_SETTLEMENT_ONLY')
  }

  // ---------- RT04: signed RPC with a foreign project scope is rejected ----------
  {
    const fx = await makeFixture(db, env)
    const foreign = await makeProjectFixture(db, env)
    const stateBefore = await db.claimSettlement.findUniqueOrThrow({ where: { id: fx.settlementId } })
    const key = `d3a-rt04-${randomUUID().slice(0, 12)}`
    const operation: ClaimExecutionOperation = {
      endpoint: 'claim-settlement.execute',
      projectId: foreign.project.id,
      commandKey: `${CLAIM_EXECUTION_COMMAND_PREFIX}${fx.settlementId}:${key}`,
      details: {
        claimId: fx.claimId, settlementId: fx.settlementId, expectedVersion: 2,
        businessDate: fx.businessDate, snapshotHash: stateBefore.requestHash,
      },
    }
    const canonical = canonicalClaimExecutionOperation(operation)
    const signed = await env.signGrant({ actorName: 'accountant', aud: 'claim_settlement_execute_rpc', operationHash: claimExecutionOperationHash(operation) })
    const before = await financeCounts(db)
    await expectReject(db.$transaction(async tx => {
      await tx.$queryRaw`SELECT crm_finance_guard.authorize_claim_settlement_execution(${signed.grant.payload}, ${signed.grant.mac}, ${canonical})`
    }), /CLAIM_EXECUTION_SCOPE_INVALID|CLAIM_EXECUTION_PROJECT_INVALID|CLAIM_EXECUTION_STATE_INVALID/i, 'foreign project scope')
    const after = await financeCounts(db)
    for (const k of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities']) {
      assert.equal(after[k], before[k], `foreign scope RPC must not change ${k}`)
    }
    assert.equal((await claimExecutionState(db, fx.claimId, fx.settlementId)).settlement.status, 'APPROVED')
    marker('RT04_FOREIGN_PROJECT_SCOPE_DENIED')
  }

  // ---------- RT05: reserved namespace cannot be entered through raw-key paths ----------
  {
    const fx = await makeFixture(db, env)
    assert.throws(() => parseFinanceIdempotencyKey('claim-settlement-execute:reserved-key'), /ключ идемпотентности/i)
    await expectReject(financeRecognition.reverseRevenue(fx.originalRevenueId, 'claim-settlement-execute:reserved-key',
      { reasonCode: 'D3A_NAMESPACE' }, { id: env.userIds.accountant }), /ключ идемпотентности|зарезервирован/i, 'reverseRevenue reserved prefix')
    assert.equal((await db.claimSettlement.findUniqueOrThrow({ where: { id: fx.settlementId } })).status, 'APPROVED')
    marker('RT05_NAMESPACE_GUARDS')
  }

  console.log('FIN_D3A_EXECUTION_DB_ALL_PASS')
}

main().catch(error => {
  console.error('FIN_D3A_EXECUTION_DB_FAIL:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}).finally(async () => {
  await dropTestObjects().catch(() => undefined)
  await db.$disconnect()
  await disconnectPrisma()
})
