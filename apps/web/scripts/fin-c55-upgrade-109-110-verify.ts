/** FIN-C.5.5.2 upgrade verification: filled DB109 -> migration110 keeps legacy rows readable/untouched. */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient()
const RUN = process.env.C55_UPGRADE_RUN || `c55up-${Date.now()}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55_UPGRADE_ASSERT: ${m}`) }
function norm(v: unknown): unknown { return typeof v === 'bigint' ? v.toString() : v }
function normObj(o: Record<string, unknown>) { return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, norm(v)])) }

async function snapshot(): Promise<any> {
  const m = (await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE "finished_at" IS NOT NULL)::int AS finished, count(*) FILTER (WHERE "rolled_back_at" IS NOT NULL)::int AS rolledback FROM "_prisma_migrations"`))[0]
  const c = (await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT
    (SELECT count(*)::int FROM "Transaction") AS "transactions",
    (SELECT count(*)::int FROM "ProjectPayment") AS "projectPayments",
    (SELECT COALESCE(sum("amountKopecks"),0)::bigint FROM "RevenueRecognition") AS "revenueKopecks",
    (SELECT count(*)::int FROM "Invoice") AS "invoices",
    (SELECT count(*)::int FROM "ApprovalRequest") AS "approvals",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='payment' AND status='approved') AS "legacyPaymentApprovals",
    (SELECT count(*)::int FROM "FinancialCommand" WHERE "commandType"='SUPPLIER_ADVANCE' AND status='POSTED') AS "legacyAdvanceCommands",
    (SELECT count(*)::int FROM "FinanceCredit") AS "credits",
    (SELECT count(*)::int FROM "FinanceCreditMovement") AS "movements"`))[0]
  return { migrations: normObj(m), ...normObj(c) }
}

async function seedLegacy() {
  assert(Number((await snapshot()).migrations.total) === 109, 'seedLegacy expects DB109')
  const actor = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "User" LIMIT 1`))[0]?.id
  assert(!!actor, 'need at least one existing user (provided by the 109 fill fixture)')
  const projectId = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Project" LIMIT 1`))[0]?.id
  assert(!!projectId, 'need at least one existing project (provided by the 109 fill fixture)')
  let counterpartyId = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Counterparty" WHERE type='supplier' AND "deletedAt" IS NULL LIMIT 1`))[0]?.id
  if (!counterpartyId) {
    counterpartyId = `${RUN}-supplier`
    await root.$executeRawUnsafe(`INSERT INTO "Counterparty" (id,name,type,"updatedAt") VALUES ($1,'C55 upgrade legacy supplier','supplier',now())`, counterpartyId)
  }
  let categoryId = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Category" WHERE type='expense' AND "isActive"=true LIMIT 1`))[0]?.id
  if (!categoryId) {
    categoryId = `${RUN}-category`
    await root.$executeRawUnsafe(`INSERT INTO "Category" (id,name,type,"isActive","updatedAt") VALUES ($1,'C55 upgrade legacy category','expense',true,now())`, categoryId)
  }
  const now = new Date(), period = vladivostokBusinessPeriod(now)
  const key = `supplier-advance:${projectId}:${RUN}-legacy`, txId = `${RUN}-legacy-tx`, docId = `${RUN}-legacy-doc`, creditId = `${RUN}-legacy-credit`
  await root.$transaction(async tx => {
    await tx.$executeRawUnsafe(`INSERT INTO "FinancialCommand" ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","status","updatedAt") VALUES ($1,'SUPPLIER_ADVANCE',$2,'PROJECT',$3,$3,'legacy-109','IN_PROGRESS',now())`, key, actor, projectId)
    await tx.$executeRawUnsafe(`INSERT INTO "Transaction" (id,"projectId","counterpartyId","categoryId","createdBy",date,amount,type,status,source,"externalId",description,"updatedAt") VALUES ($1,$2,$3,$4,$5,$6::timestamp,1000,'expense','confirmed','supplier_advance',$7,'legacy C5.4 advance',now())`, txId, projectId, counterpartyId, categoryId, actor, now.toISOString(), key)
    await tx.$executeRawUnsafe(`INSERT INTO "FinanceCashDocument" (id,"transactionId",kind,"projectId","counterpartyId","amountKopecks","businessDate","periodKey","commandKey","createdBy") VALUES ($1,$2,'SUPPLIER_ADVANCE',$3,$4,100000,$5::date,$6,$7,$8)`, docId, txId, projectId, counterpartyId, period.businessDate.toISOString().slice(0, 10), period.periodKey, key, actor)
    await tx.$executeRawUnsafe(`INSERT INTO "FinanceCredit" (id,kind,"projectId","counterpartyId","originalKopecks","remainingKopecks",status,"sourceCashDocumentId","commandKey","createdBy","updatedAt") VALUES ($1,'SUPPLIER_ADVANCE',$2,$3,100000,100000,'OPEN',$4,$5,$6,now())`, creditId, projectId, counterpartyId, docId, key, actor)
    await tx.$executeRawUnsafe(`UPDATE "FinancialCommand" SET status='POSTED', "resultKind"='SUPPLIER_ADVANCE', "resultId"=$2, "resultJson"=$3::jsonb, "completedAt"=now(), "updatedAt"=now() WHERE "idempotencyKey"=$1`, key, txId, JSON.stringify({ transactionId: txId, cashDocumentId: docId, creditId, remainingKopecks: 100000 }))
  })
  await root.$executeRawUnsafe(`INSERT INTO "ApprovalRequest" (id,type,"entityId",status,amount,"paymentFingerprint","requestedBy","decidedBy","decidedAt","requestedAt") VALUES ($1,'payment',$2,'approved',100,'legacy-fingerprint',$3,$3,now(),now())`, `${RUN}-legacy-payment-approval`, `${RUN}-legacy-invoice`, actor)
  console.log(`C55_UPGRADE_LEGACY_109_SEEDED_PASS actor=${actor.slice(0, 12)}… legacyAdvance=${key}`)
}

async function main() {
  const phase = process.env.C55_UPGRADE_PHASE || 'before'
  if (phase === 'seed') { await seedLegacy(); return }
  const s = await snapshot()
  console.log(`C55_UPGRADE_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(Number(s.migrations.total) === 109 && Number(s.migrations.finished) === 109 && Number(s.migrations.rolledback) === 0, 'before: 109 finished migrations')
    assert(Number(s.transactions) >= 5 && Number(s.projectPayments) === 4 && String(s.revenueKopecks) === '500000', 'before: filled 109 fixture (C4 fill + legacy advance)')
    assert(Number(s.legacyAdvanceCommands) === 1 && Number(s.legacyPaymentApprovals) === 1 && Number(s.credits) === 1, 'before: legacy 109 advance/credit/payment approval present')
    const out = process.env.C55_UPGRADE_BASELINE_OUT
    assert(!!out, 'C55_UPGRADE_BASELINE_OUT required')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C55_UPGRADE_PRE110_FILLED_DB_SNAPSHOT_PASS')
    return
  }
  const file = process.env.C55_UPGRADE_BASELINE
  assert(!!file, 'C55_UPGRADE_BASELINE required')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert(Number(s.migrations.total) === 110 && Number(s.migrations.finished) === 110 && Number(s.migrations.rolledback) === 0, `after: 110 finished migrations (got ${JSON.stringify(s.migrations)})`)
  for (const k of ['transactions', 'projectPayments', 'revenueKopecks', 'invoices', 'approvals', 'legacyPaymentApprovals', 'legacyAdvanceCommands', 'credits', 'movements']) {
    assert(String(s[k]) === String(before[k]), `after: data preserved for ${k} (${before[k]} -> ${s[k]})`)
  }
  const cols = await root.$queryRawUnsafe<Array<{ column_name: string }>>(`SELECT column_name FROM information_schema.columns WHERE table_name='ApprovalRequest' AND column_name IN ('projectId','counterpartyId','binding','consumedAt','consumedBy','consumedCommandKey') ORDER BY column_name`)
  assert(cols.length === 6, `after: six approval columns added (got ${cols.length})`)
  const legacy = await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT id, type, status, "projectId", "binding", "consumedAt", "decidedBy"="requestedBy" AS self_decided FROM "ApprovalRequest" WHERE id = $1`, `${RUN}-legacy-payment-approval`)
  assert(legacy.length === 1 && legacy[0].type === 'payment' && legacy[0].status === 'approved' && legacy[0].projectId === null && legacy[0].binding === null && legacy[0].consumedAt === null && legacy[0].self_decided === true, 'after: legacy payment approval untouched (no backfill, nulls)')
  const legacyAdvance = await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT status, "commandType" FROM "FinancialCommand" WHERE "commandType"='SUPPLIER_ADVANCE' AND status='POSTED' AND "projectId" = (SELECT "projectId" FROM "FinanceCredit" WHERE id = $1)`, `${RUN}-legacy-credit`)
  assert(legacyAdvance.length >= 1, 'after: legacy supplier advance command/credit still POSTED')
  console.log(`C55_UPGRADE_109_TO_110_DATA_PRESERVED_AND_LEGACY_APPROVAL_UNTOUCHED_PASS migrations=${s.migrations.total} finished=${s.migrations.finished} rolledBack=${s.migrations.rolledback} transactions=${s.transactions} approvals=${s.approvals} legacyPaymentApprovals=${s.legacyPaymentApprovals} legacyAdvanceCommands=${s.legacyAdvanceCommands} credits=${s.credits}`)
}
main().catch(e => { console.error('C55_UPGRADE_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
