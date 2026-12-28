/**
 * Filled upgrade verification 140 -> 142.
 *   seed   — run on an isolated DB migrated only to 140; writes state file (D3A_UPGRADE_STATE).
 *   verify — after applying 141/142, checks historical rows are intact and executes the historical settlement.
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'
import { disconnectPrisma } from '@/lib/db/prisma'
import {
  createD3AEnv, executeClaim, makeClaimSettlement, makeProjectFixture,
} from './d3a-verify-helpers'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const mode = process.argv[2]
assert(process.env.D3A_UPGRADE_STATE, 'D3A_UPGRADE_STATE must name the state file')
const statePath = process.env.D3A_UPGRADE_STATE as string
assert(mode === 'seed' || mode === 'verify', 'usage: seed|verify')

async function snapshot(ids: { claimId: string; settlementId: string; projectId: string; originalRevenueId: string; originalCostEventId: string; originalCostRecognitionId: string }) {
  const [row] = await db.$queryRaw<Array<Record<string, unknown>>>`
    SELECT
      (SELECT jsonb_build_object('id',id,'claimId',"claimId",'status',status::text,'version',version,'claimVersion',"claimVersion",
        'requestHash',"requestHash",'createdBy',"createdBy",'approvedBy',"approvedBy",'approvedAt',"approvedAt",'reason',reason)
        FROM "ClaimSettlement" WHERE id=${ids.settlementId}) AS settlement,
      (SELECT jsonb_build_object('id',id,'projectId',"projectId",'operationStatus',"operationStatus"::text,
        'settlementStatus',"settlementStatus"::text,'version',version,'approvedBy',"approvedBy",'approvedAt',"approvedAt",
        'contactId',"contactId",'createdBy',"createdBy")
        FROM "ClaimCase" WHERE id=${ids.claimId}) AS claim,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'claimLineId',"claimLineId",'lineKind',"lineKind"::text,
        'amountKopecks',"amountKopecks",'binding',binding) ORDER BY id),'[]'::jsonb)
        FROM "ClaimSettlementLine" WHERE "settlementId"=${ids.settlementId}) AS lines,
      (SELECT jsonb_build_object('id',id,'amountKopecks',"amountKopecks",'entryType',"entryType"::text,
        'projectId',"projectId",'acceptanceActId',"acceptanceActId",'allocationId',"allocationId",'commandKey',"commandKey")
        FROM "RevenueRecognition" WHERE id=${ids.originalRevenueId}) AS original_revenue,
      (SELECT jsonb_build_object('id',id,'amountKopecks',"amountKopecks",'entryType',"entryType"::text,'projectId',"projectId",'commandKey',"commandKey")
        FROM "CostEvent" WHERE id=${ids.originalCostEventId}) AS original_cost_event,
      (SELECT jsonb_build_object('id',id,'amountKopecks',"amountKopecks",'entryType',"entryType"::text,'location',location::text,'projectId',"projectId",'commandKey',"commandKey")
        FROM "CostRecognition" WHERE id=${ids.originalCostRecognitionId}) AS original_cost_recognition`
  return row
}

async function legacyCounts() {
  const [row] = await db.$queryRaw<Array<Record<string, string>>>`
    SELECT
      (SELECT count(*) FROM "FinancialCommand")::text AS commands,
      (SELECT count(*) FROM "RevenueRecognition")::text AS revenue,
      (SELECT count(*) FROM "CostRecognition")::text AS cost_recognitions,
      (SELECT count(*) FROM "CostEvent")::text AS cost_events,
      (SELECT count(*) FROM "ClaimFinancialEffect")::text AS effects`
  return row
}

async function main() {
  if (mode === 'seed') {
    // Historical fixture built only with columns/tables that exist at migration 140.
    const env = await createD3AEnv(db)
    const project = await makeProjectFixture(db, env)
    const claim = await makeClaimSettlement(db, env, project)
    const ids = {
      claimId: claim.claimId, settlementId: claim.settlementId, projectId: project.project.id,
      originalRevenueId: project.originalRevenueId, originalCostEventId: project.originalCostEventId,
      originalCostRecognitionId: project.originalCostRecognitionId,
    }
    const snap = await snapshot(ids)
    const counts = await legacyCounts()
    writeFileSync(statePath, JSON.stringify({ ids, snapshot: snap, counts }, null, 2), 'utf8')
    console.log('FIN_D3A_UPGRADE_SEED_PASS: historical fixture at migration 140; settlement=' + ids.settlementId)
    return
  }

  const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
    ids: { claimId: string; settlementId: string; projectId: string; originalRevenueId: string; originalCostEventId: string; originalCostRecognitionId: string }
    snapshot: Record<string, unknown>
    counts: Record<string, string>
  }
  const before = await snapshot(state.ids)
  assert.deepEqual(before, state.snapshot, 'historical rows must be byte-for-byte preserved (selected old columns)')
  const settlementBefore = await db.claimSettlement.findUniqueOrThrow({ where: { id: state.ids.settlementId } })
  assert.equal(settlementBefore.status, 'APPROVED')
  assert.equal(settlementBefore.executedBy, null)
  assert.equal(settlementBefore.executedAt, null)
  assert.equal(settlementBefore.executionCommandKey, null)
  const countsBefore = await legacyCounts()
  assert.equal(countsBefore.commands, state.counts.commands)
  assert.equal(countsBefore.revenue, state.counts.revenue)
  assert.equal(countsBefore.cost_recognitions, state.counts.cost_recognitions)
  assert.equal(countsBefore.cost_events, state.counts.cost_events)
  assert.equal(countsBefore.effects, '0')
  const [authorityRow] = await db.$queryRaw<Array<{ count: string }>>`SELECT count(*)::text AS count FROM crm_finance_guard.claim_settlement_authority`
  assert.equal(authorityRow.count, '0')

  // The historical approved settlement must be executable through the new D.3A core.
  const env = await createD3AEnv(db)
  const res = await executeClaim(env, { claimId: state.ids.claimId, settlementId: state.ids.settlementId }, { key: `d3a-upgrade-exec-${Date.now()}` })
  assert.equal(res.replayed, false)
  const settlementAfter = await db.claimSettlement.findUniqueOrThrow({ where: { id: state.ids.settlementId } })
  assert.equal(settlementAfter.status, 'EXECUTED')
  assert.equal(settlementAfter.version, 3)
  assert.equal(settlementAfter.executionCommandKey, res.data.commandKey)
  assert.equal(settlementAfter.executedBy, env.userIds.accountant)
  const effects = await db.claimFinancialEffect.findMany({ where: { settlementId: state.ids.settlementId } })
  assert.equal(effects.length, 1)
  assert.equal(effects[0].kind, 'REVENUE_CORRECTION')
  assert.equal(effects[0].amountKopecks, 10_000_000n)
  const originalAfter = await db.revenueRecognition.findUniqueOrThrow({ where: { id: state.ids.originalRevenueId } })
  assert.equal(originalAfter.amountKopecks, 50_000_000n)
  const claimAfter = await db.claimCase.findUniqueOrThrow({ where: { id: state.ids.claimId } })
  assert.equal(claimAfter.settlementStatus, 'SETTLED')
  console.log('FIN_D3A_UPGRADE_VERIFY_PASS: historical rows intact; historical APPROVED settlement executed atomically')
}

main().catch(error => {
  console.error('FIN_D3A_UPGRADE_FAIL:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}).finally(async () => {
  await db.$disconnect()
  await disconnectPrisma()
})
