/**
 * FIN-D.3A-REMEDIATION-02 (D3A-R04): prove the REVENUE_CORRECTION execute path works as the
 * restricted crm_finance_runtime role, while the closed authority table stays unreachable.
 *
 * Requires:
 *  - DATABASE_URL: login role that is a member of crm_finance_runtime (NOSUPERUSER, not table owner)
 *  - ROOT_DATABASE_URL: isolated fresh fin_dl_test_* database owned/tested by the DB owner
 *  - receipt cutover activated (the runner does that before invoking this script)
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db/prisma'
import {
  claimExecutionState, createD3AEnv, executeClaim, expectReject, financeCounts, makeFixture,
} from './d3a-verify-helpers'
import { CLAIM_EXECUTION_COMMAND_PREFIX } from '@/lib/finance/claim-execution-grant-contract'

const rootUrl = process.env.ROOT_DATABASE_URL
const runtimeUrl = process.env.DATABASE_URL
assert(rootUrl && runtimeUrl, 'ROOT_DATABASE_URL and DATABASE_URL (restricted runtime login) are required')
const root = new PrismaClient({ datasourceUrl: rootUrl })
const runtime = new PrismaClient({ datasourceUrl: runtimeUrl })
const marker = (name: string, detail = '') => console.log(`${name}_PASS${detail ? ': ' + detail : ''}`)

async function dropCorruptionTrigger() {
  await root.$executeRawUnsafe('DROP TRIGGER IF EXISTS r04_test_corrupt_outbox ON public."FinanceOutbox"')
  await root.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.r04_test_corrupt_outbox()')
}

async function main() {
  // Prove this process really is the restricted role, not the owner/superuser.
  const me = await runtime.$queryRawUnsafe<Array<{ u: string; s: boolean }>>(
    'SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS s')
  assert.equal(me[0]?.s, false, 'runtime connection must be NOSUPERUSER')
  const memberships = await root.$queryRawUnsafe<Array<{ granted: string; admin: boolean }>>(
    `SELECT granted.rolname AS granted, am.admin_option AS admin
     FROM pg_auth_members am JOIN pg_roles granted ON granted.oid=am.roleid
     WHERE am.member=(SELECT oid FROM pg_roles WHERE rolname=$1) ORDER BY 1`, me[0].u)
  assert.deepEqual(memberships.map(row => [row.granted, row.admin]), [['crm_finance_runtime', false]],
    'runtime login is a non-admin member of crm_finance_runtime only')
  const ownerCheck = await root.$queryRawUnsafe<Array<{ n: string }>>(
    `SELECT count(*)::text AS n FROM pg_class c WHERE c.relowner=(SELECT oid FROM pg_roles WHERE rolname=$1)`, me[0].u)
  assert.equal(ownerCheck[0]?.n, '0', 'runtime login owns no relations')
  assert.equal(await root.claimCase.count(), 0, 'fresh isolated DB required')

  const env = await createD3AEnv(root)

  // ---------- R04-T01: real execute under crm_finance_runtime ----------
  {
    const fx = await makeFixture(root, env)
    const before = await financeCounts(root)
    const res = await executeClaim(env, fx, { key: `r04-t01-${randomUUID().slice(0, 12)}` })
    assert.equal(res.replayed, false)
    const state = await claimExecutionState(root, fx.claimId, fx.settlementId)
    assert.equal(res.data.settlement.status, 'EXECUTED')
    assert.equal(state.settlement.status, 'EXECUTED')
    assert.equal(state.settlement.executedBy, env.userIds.accountant)
    assert.equal(state.effects.length, 1)
    assert.equal(state.corrections.length, 1)
    assert.equal(Number(state.corrections[0].amountKopecks), -10_000_000)
    const executeKey = `claim-settlement-execute:${fx.settlementId}:${res.key}`
    const command = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: executeKey } })
    assert.equal(command.status, 'POSTED')
    assert.equal(command.commandType, 'CLAIM_SETTLEMENT_EXECUTE')
    assert.equal(command.actorId, env.userIds.accountant)
    assert.equal(state.authority.length, 1)
    assert.equal(state.claim.settlementStatus, 'SETTLED')
    assert.equal(state.claim.operationStatus, 'APPROVED')
    assert(state.claim.Lines.every(line => line.status === 'EXECUTED'))
    assert.equal(state.audit.length, 1)
    assert.equal(state.outbox.length, 1)
    const after = await financeCounts(root)
    for (const key of ['commands', 'revenue', 'effects', 'claim_events', 'audit', 'outbox', 'authorities', 'consumed_grants']) {
      assert.equal(Number(after[key]), Number(before[key]) + 1, `runtime execute delta ${key}`)
    }
    assert.equal(after.cost_recognitions, before.cost_recognitions, 'COGS untouched')
    assert.equal(after.cost_events, before.cost_events, 'cost events untouched')
    marker('R04_T01_RUNTIME_EXECUTE', `login=${me[0].u}, role=crm_finance_runtime`)
  }

  // ---------- R04-T02: replay under the same restricted role ----------
  {
    const fx = await makeFixture(root, env)
    const key = `r04-t02-${randomUUID().slice(0, 12)}`
    const first = await executeClaim(env, fx, { key })
    const afterFirst = await financeCounts(root)
    const replay = await executeClaim(env, fx, { key })
    assert.equal(replay.replayed, true)
    assert.equal(replay.data.settlement.status, 'EXECUTED')
    assert.equal(replay.data.effects[0].id, first.data.effects[0].id)
    const afterReplay = await financeCounts(root)
    for (const field of Object.keys(afterFirst)) {
      if (field === 'consumed_grants') continue
      assert.equal(afterReplay[field], afterFirst[field], `replay must not add ${field}`)
    }
    // Every HTTP execute call obtains its own one-time broker grant; the replay branch consumes
    // that new grant but creates no new authority, command, ledger, audit or outbox row.
    assert.equal(Number(afterReplay.consumed_grants), Number(afterFirst.consumed_grants) + 1)
    marker('R04_T02_RUNTIME_REPLAY')
  }

  // ---------- R04-T03: direct SELECT on the closed authority table is denied ----------
  await assert.rejects(
    runtime.$queryRawUnsafe('SELECT 1 FROM crm_finance_guard.claim_settlement_authority LIMIT 1'),
    /permission denied for table/)
  marker('R04_T03_AUTHORITY_SELECT_DENIED')

  // ---------- R04-T04: INSERT/UPDATE/DELETE/TRUNCATE on authority are denied ----------
  {
    const hash = 'a'.repeat(64)
    await assert.rejects(runtime.$executeRawUnsafe(
      `INSERT INTO crm_finance_guard.claim_settlement_authority
       (id,grant_jti,settlement_id,claim_id,project_id,command_key,actor_id,session_hash,snapshot_hash,
        expected_version,business_date,request_hash,created_txid,created_at,grant_consumed_at,grant_consumed_txid)
       VALUES ('${randomUUID()}','${randomUUID()}','x','x','x','x','x','${hash}','${hash}',1,'2026-01-01','${hash}',
       1,now(),now(),1)`), /permission denied for table crm_finance_guard.claim_settlement_authority|permission denied for table claim_settlement_authority|permission denied/)
    await assert.rejects(runtime.$executeRawUnsafe(
      `UPDATE crm_finance_guard.claim_settlement_authority SET actor_id='x' WHERE false`), /permission denied/)
    await assert.rejects(runtime.$executeRawUnsafe(
      `DELETE FROM crm_finance_guard.claim_settlement_authority WHERE false`), /permission denied/)
    await assert.rejects(runtime.$executeRawUnsafe(
      `TRUNCATE crm_finance_guard.claim_settlement_authority`), /permission denied/)
    marker('R04_T04_AUTHORITY_DML_DENIED')
  }

  // ---------- R04-T05: a forged authority row does not authorize CORRECTION ----------
  {
    const fx = await makeFixture(root, env)
    const settlement = await root.claimSettlement.findUniqueOrThrow({ where: { id: fx.settlementId } })
    const settlementLine = await root.claimSettlementLine.findFirstOrThrow({ where: { settlementId: fx.settlementId } })
    const fakeKey = `${CLAIM_EXECUTION_COMMAND_PREFIX}${fx.settlementId}:r04-fake-${randomUUID().slice(0, 8)}`
    const grant = await env.signGrant({
      actorName: 'accountant', aud: 'claim_settlement_execute_rpc',
      operationHash: 'f'.repeat(64),
    })
    const hash = 'b'.repeat(64)
    await root.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO crm_finance_guard.claim_settlement_authority
        (id,grant_jti,settlement_id,claim_id,project_id,command_key,actor_id,session_hash,snapshot_hash,
         expected_version,business_date,request_hash,created_txid,created_at,grant_consumed_at,grant_consumed_txid)
        VALUES (${randomUUID()}::uuid,${grant.jti}::uuid,${fx.settlementId},${fx.claimId},${fx.project.id},${fakeKey},
          ${env.userIds.accountant},${hash},${settlement.requestHash},2,${fx.businessDate}::date,${hash},
          txid_current(),now(),now(),txid_current())`
    })
    const before = await financeCounts(root)
    await expectReject(runtime.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "FinancialCommand"
        ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","createdAt","updatedAt")
        VALUES (${fakeKey},'CLAIM_SETTLEMENT_EXECUTE',${env.userIds.accountant},'PROJECT',${fx.settlementId},${fx.project.id},${hash},
          (now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'))`
      await tx.$executeRaw`INSERT INTO "RevenueRecognition"
        (id,"projectId","acceptanceActId","allocationId","recognitionGeneration","amountKopecks","entryType","correctionOfId",
         "claimSettlementLineId","businessDate","periodKey","occurredAt","commandKey","entryKey")
        VALUES (${randomUUID()}::uuid,${fx.project.id},${fx.act.id},${fx.allocation.id},1,${-10_000_000n},'CORRECTION',
          ${fx.originalRevenueId},${settlementLine.id},${fx.date}::date,${fx.periodKey},now(),${fakeKey},${fakeKey + ':fake'})`
    }), /CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED|CLAIM_CORRECTION_|CLAIM_EXECUTION_/, 'forged stale authority')
    const after = await financeCounts(root)
    for (const field of Object.keys(before)) assert.equal(after[field], before[field], `forged authority must not change ${field}`)
    assert.equal(await root.revenueRecognition.count({ where: { commandKey: fakeKey } }), 0)
    marker('R04_T05_FORGED_AUTHORITY_DENIED')
  }

  // ---------- R04-T06: deferred reconciliation failure rolls back under runtime ----------
  {
    const fx = await makeFixture(root, env)
    const before = await financeCounts(root)
    await dropCorruptionTrigger()
    await root.$executeRawUnsafe(`CREATE FUNCTION public.r04_test_corrupt_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.topic='CLAIM_SETTLEMENT_EXECUTED' THEN
          NEW.payload := jsonb_set(coalesce(NEW.payload, '{}'::jsonb), '{commandKey}', '"forged"'::jsonb);
        END IF;
        RETURN NEW;
      END $$`)
    await root.$executeRawUnsafe(`CREATE TRIGGER r04_test_corrupt_outbox BEFORE INSERT ON public."FinanceOutbox"
      FOR EACH ROW EXECUTE FUNCTION public.r04_test_corrupt_outbox()`)
    try {
      const key = `r04-t06-${randomUUID().slice(0, 12)}`
      await expectReject(executeClaim(env, fx, { key }), /CLAIM_EXECUTION_|Не удалось провести/i, 'deferred reconciliation failure')
      const after = await financeCounts(root)
      for (const field of Object.keys(before)) assert.equal(after[field], before[field], `rollback must preserve ${field}`)
      const state = await claimExecutionState(root, fx.claimId, fx.settlementId)
      assert.equal(state.settlement.status, 'APPROVED')
      assert.equal(state.settlement.executedBy, null)
      assert.equal(state.effects.length, 0)
      assert.equal(state.authority.length, 0)
      await dropCorruptionTrigger()
      const retry = await executeClaim(env, fx, { key })
      assert.equal(retry.replayed, false)
      assert.equal(retry.data.settlement.status, 'EXECUTED')
    } finally {
      await dropCorruptionTrigger()
    }
    marker('R04_T06_DEFERRED_ROLLBACK')
  }

  // ---------- R04-T07: ACL / SET ROLE / no new privileges ----------
  {
    // Narrow helpers: limited owner, SECURITY DEFINER, safe search_path, runtime-only EXECUTE.
    const guards = await root.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig,
              has_function_privilege('crm_finance_runtime', p.oid, 'EXECUTE') AS runtime_exec,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
              has_function_privilege('crm_finance_auth_broker', p.oid, 'EXECUTE') AS broker_exec,
              has_function_privilege('crm_trusted_session_issuer', p.oid, 'EXECUTE') AS issuer_exec,
              has_function_privilege('crm_identity_guard', p.oid, 'EXECUTE') AS identity_exec,
              has_function_privilege('crm_governance_guard', p.oid, 'EXECUTE') AS governance_exec,
              has_function_privilege('crm_payment_received_guard', p.oid, 'EXECUTE') AS received_exec,
              has_function_privilege('crm_wip_guard', p.oid, 'EXECUTE') AS wip_exec
       FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='crm_finance_guard' AND p.proname IN
         ('claim_settlement_authority_for','claim_settlement_authority_for_command')
       ORDER BY p.proname`)
    assert.equal(guards.length, 2)
    for (const fn of guards) {
      assert.equal(fn.owner, 'crm_payment_receipt_guard', `${fn.proname} owner`)
      assert.equal(fn.prosecdef, true, `${fn.proname} SECURITY DEFINER`)
      assert.deepEqual(fn.proconfig, ['search_path=pg_catalog, pg_temp'], `${fn.proname} safe search_path`)
      assert.equal(fn.runtime_exec, true, `${fn.proname} runtime EXECUTE`)
      for (const key of ['public_exec', 'broker_exec', 'issuer_exec', 'identity_exec', 'governance_exec', 'received_exec', 'wip_exec']) {
        assert.equal(fn[key], false, `${fn.proname} must not be executable via ${key}`)
      }
    }
    // Trigger/reconciliation functions stay SECURITY INVOKER (no superuser elevation).
    const invokers = await root.$queryRawUnsafe<Array<{ proname: string; secdef: boolean; owner: string }>>(
      `SELECT p.proname, p.prosecdef AS secdef, pg_get_userbyid(p.proowner) AS owner
       FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='public' AND p.proname IN ('crm_claim_settlement_header_guard','crm_claim_case_guard',
         'crm_claim_line_guard','crm_claim_line_financial_guard','crm_claim_financial_effect_guard',
         'crm_claim_revenue_correction_guard','crm_claim_settlement_execution_reconcile',
         'crm_claim_settlement_reconcile_settlement') ORDER BY 1`)
    assert.equal(invokers.length, 8)
    for (const fn of invokers) assert.equal(fn.secdef, false, `${fn.proname} stays SECURITY INVOKER`)
    // Runtime has no direct privilege on the closed table.
    const direct = await root.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT has_table_privilege('crm_finance_runtime','crm_finance_guard.claim_settlement_authority','SELECT') AS sel,
              has_table_privilege('crm_finance_runtime','crm_finance_guard.claim_settlement_authority','INSERT') AS ins,
              has_table_privilege('crm_finance_runtime','crm_finance_guard.claim_settlement_authority','UPDATE') AS upd,
              has_table_privilege('crm_finance_runtime','crm_finance_guard.claim_settlement_authority','DELETE') AS del,
              has_table_privilege('crm_finance_runtime','crm_finance_guard.claim_settlement_authority','TRUNCATE') AS trn`)
    for (const value of Object.values(direct[0])) assert.equal(value, false)
    // Runtime cannot SET ROLE into owner/guard/broker/issuer roles.
    for (const role of ['postgres', 'crm_payment_receipt_guard', 'crm_finance_auth_broker', 'crm_trusted_session_issuer',
      'crm_identity_guard', 'crm_governance_guard', 'crm_payment_received_guard', 'crm_wip_guard']) {
      await assert.rejects(runtime.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`)
        await tx.$queryRawUnsafe('SELECT 1')
      }), /permission denied to set role/, `runtime SET ROLE ${role}`)
    }
    // Runtime still cannot read credentials; new DML stays scoped to the execute path.
    await assert.rejects(runtime.$queryRawUnsafe('SELECT "passwordHash" FROM "User" LIMIT 0'), /permission denied/)
    await assert.rejects(runtime.$executeRawUnsafe('DELETE FROM "ClaimSettlement" WHERE false'), /permission denied/)
    await assert.rejects(runtime.$executeRawUnsafe('DELETE FROM "ClaimCase" WHERE false'), /permission denied/)
    await assert.rejects(runtime.$executeRawUnsafe('TRUNCATE "ClaimFinancialEffect"'), /permission denied|append-only/)
    marker('R04_T07_ACL_SET_ROLE')
  }

  console.log('FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS')
}

main().catch(error => {
  console.error('FIN_D3A_REMEDIATION02_RUNTIME_FAIL:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}).finally(async () => {
  await runtime.$disconnect().catch(() => undefined)
  await prisma.$disconnect().catch(() => undefined)
  await root.$disconnect().catch(() => undefined)
})
