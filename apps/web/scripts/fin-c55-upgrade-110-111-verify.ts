/** FIN-C.5.5.2 remediation upgrade verification: filled DB110 -> migration111 keeps rows/legacy approvals. */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'

const root = new PrismaClient()
const RUN = process.env.C55_UPGRADE_RUN || `c55u111-${Date.now()}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55_UPGRADE_ASSERT: ${m}`) }
function norm(v: unknown): unknown { return typeof v === 'bigint' ? v.toString() : v }
function normObj(o: Record<string, unknown>) { return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, norm(v)])) }

async function snapshot(): Promise<any> {
  const m = (await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE "finished_at" IS NOT NULL)::int AS finished, count(*) FILTER (WHERE "rolled_back_at" IS NOT NULL)::int AS rolledback FROM "_prisma_migrations"`))[0]
  const c = (await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT
    (SELECT count(*)::int FROM "Transaction") AS "transactions",
    (SELECT count(*)::int FROM "ProjectPayment") AS "projectPayments",
    (SELECT COALESCE(sum("amountKopecks"),0)::bigint FROM "RevenueRecognition") AS "revenueKopecks",
    (SELECT count(*)::int FROM "ApprovalRequest") AS "approvals",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='payment' AND status='approved') AS "legacyPaymentApprovals",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='supplier_advance' AND status='pending') AS "pendingSupplierApprovals",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='supplier_advance' AND status='consumed') AS "consumedSupplierApprovals",
    (SELECT count(*)::int FROM "FinancialCommand" WHERE "commandType"='SUPPLIER_ADVANCE' AND status='POSTED') AS "advanceCommands",
    (SELECT count(*)::int FROM "FinanceCredit") AS "credits"`))[0]
  return { migrations: normObj(m), ...normObj(c) }
}

async function seedAt110() {
  assert(Number((await snapshot()).migrations.total) === 110, 'seedAt110 expects DB110')
  const actor = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "User" LIMIT 1`))[0]?.id
  assert(!!actor, 'need existing user (provided by the 110 fill fixture)')
  const projectId = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Project" LIMIT 1`))[0]?.id
  assert(!!projectId, 'need existing project')
  let counterpartyId = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Counterparty" WHERE type='supplier' AND "deletedAt" IS NULL LIMIT 1`))[0]?.id
  if (!counterpartyId) {
    counterpartyId = `${RUN}-supplier`
    await root.$executeRawUnsafe(`INSERT INTO "Counterparty" (id,name,type,"updatedAt") VALUES ($1,'C55 upgrade110 supplier','supplier',now())`, counterpartyId)
  }
  let categoryId = (await root.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Category" WHERE type='expense' AND "isActive"=true LIMIT 1`))[0]?.id
  if (!categoryId) {
    categoryId = `${RUN}-category`
    await root.$executeRawUnsafe(`INSERT INTO "Category" (id,name,type,"isActive","updatedAt") VALUES ($1,'C55 upgrade110 category','expense',true,now())`, categoryId)
  }
  const now = new Date()
  const directorRole = await root.role.upsert({ where: { code: 'director' }, update: {}, create: { id: `${RUN}-director-role`, code: 'director', name: 'C55 upgrade director', updatedAt: now } })
  const directorId = `${RUN}-director`
  await root.user.create({ data: { id: directorId, email: `${directorId}@invalid`, name: 'C55 upgrade director', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: directorId, roleId: directorRole.id } })
  // Normal migration110-era data: a consumed supplier_advance approval + its advance, and one pending approval.
  const req = await requestSupplierAdvanceApproval({ projectId, counterpartyId, amount: 1000, description: 'C55 upgrade110 advance' }, actor)
  await decideFinancialApproval(req.id, 'approved', directorId)
  await financeSupplierCredits.createAdvance({ projectId, counterpartyId, amount: 1000, idempotencyKey: `${RUN}-advance-key`, approvalId: req.id, description: 'C55 upgrade110 advance' }, actor)
  await requestSupplierAdvanceApproval({ projectId, counterpartyId, amount: 500, description: 'C55 upgrade110 pending' }, actor)
  await root.approvalRequest.create({ data: { id: `${RUN}-legacy-payment-approval`, type: 'payment', entityId: `${RUN}-legacy-invoice`, status: 'approved', amount: '100.00', paymentFingerprint: 'legacy-fingerprint', requestedBy: actor, decidedBy: actor, decidedAt: now } })
  console.log(`C55_UPGRADE_LEGACY_110_SEEDED_PASS advanceApproval=${req.id}`)
}

async function main() {
  const phase = process.env.C55_UPGRADE_PHASE || 'before'
  if (phase === 'seed') { await seedAt110(); return }
  const s = await snapshot()
  console.log(`C55_UPGRADE_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(Number(s.migrations.total) === 110 && Number(s.migrations.finished) === 110 && Number(s.migrations.rolledback) === 0, 'before: 110 finished migrations')
    assert(Number(s.transactions) >= 5 && Number(s.projectPayments) === 4 && String(s.revenueKopecks) === '500000', 'before: filled 110 fixture')
    assert(Number(s.advanceCommands) === 1 && Number(s.legacyPaymentApprovals) === 1 && Number(s.pendingSupplierApprovals) === 1 && Number(s.consumedSupplierApprovals) === 1 && Number(s.credits) === 1, 'before: approval/advance/credit rows present at 110')
    const out = process.env.C55_UPGRADE_BASELINE_OUT
    assert(!!out, 'C55_UPGRADE_BASELINE_OUT required')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C55_UPGRADE_PRE111_FILLED_DB_SNAPSHOT_PASS')
    return
  }
  const file = process.env.C55_UPGRADE_BASELINE
  assert(!!file, 'C55_UPGRADE_BASELINE required')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert(Number(s.migrations.total) === 111 && Number(s.migrations.finished) === 111 && Number(s.migrations.rolledback) === 0, `after: 111 finished migrations (got ${JSON.stringify(s.migrations)})`)
  for (const k of ['transactions', 'projectPayments', 'revenueKopecks', 'approvals', 'legacyPaymentApprovals', 'pendingSupplierApprovals', 'consumedSupplierApprovals', 'advanceCommands', 'credits']) {
    assert(String(s[k]) === String(before[k]), `after: data preserved for ${k} (${before[k]} -> ${s[k]})`)
  }
  const fns = await root.$queryRawUnsafe<Array<{ proname: string }>>(`SELECT proname FROM pg_proc WHERE proname IN ('finance_supplier_binding_valid','approval_request_no_truncate') ORDER BY proname`)
  assert(fns.length === 2, 'after: hardening helper functions exist')
  const trg = await root.$queryRawUnsafe<Array<{ tgname: string }>>(`SELECT tgname FROM pg_trigger WHERE tgname = 'approval_request_no_truncate' AND NOT tgisinternal`)
  assert(trg.length === 1, 'after: truncate guard trigger exists')
  const legacy = await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT type, status, "decidedBy"="requestedBy" AS self_decided FROM "ApprovalRequest" WHERE id=$1`, `${RUN}-legacy-payment-approval`)
  assert(legacy.length === 1 && legacy[0].type === 'payment' && legacy[0].status === 'approved' && legacy[0].self_decided === true, 'after: legacy payment approval untouched')
  console.log(`C55_UPGRADE_110_TO_111_DATA_PRESERVED_AND_HARDENING_INSTALLED_PASS migrations=${s.migrations.total} finished=${s.migrations.finished} rolledBack=${s.migrations.rolledback} transactions=${s.transactions} approvals=${s.approvals} legacyPaymentApprovals=${s.legacyPaymentApprovals} pendingSupplierApprovals=${s.pendingSupplierApprovals} consumedSupplierApprovals=${s.consumedSupplierApprovals} advanceCommands=${s.advanceCommands} credits=${s.credits}`)
}
main().catch(e => { console.error('C55_UPGRADE_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
