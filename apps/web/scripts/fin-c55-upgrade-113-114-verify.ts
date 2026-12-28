/** FIN-C.5.5.4 upgrade verification: filled DB113 -> migration114 preserves rows, adds supplier refund category/guard; refund executes after upgrade. */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient()
const RUN = process.env.C55_UPGRADE_RUN || `c55u114-${Date.now()}`
const STATE = process.env.C55_UPGRADE_STATE || ''
const now = new Date()
const TODAY = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55_UPGRADE_ASSERT: ${m}`) }
function norm(v: unknown): unknown { return typeof v === 'bigint' ? v.toString() : v }
function normObj(o: Record<string, unknown>) { return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, norm(v)])) }

async function snapshot(): Promise<any> {
  const m = (await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE "finished_at" IS NOT NULL)::int AS finished, count(*) FILTER (WHERE "rolled_back_at" IS NOT NULL)::int AS rolledback FROM "_prisma_migrations"`))[0]
  const c = (await root.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT
    (SELECT count(*)::int FROM "Transaction") AS "transactions",
    (SELECT count(*)::int FROM "FinanceCashDocument") AS "cashDocuments",
    (SELECT count(*)::int FROM "FinanceCredit") AS "credits",
    (SELECT count(*)::int FROM "FinanceCreditMovement") AS "movements",
    (SELECT count(*)::int FROM "ApprovalRequest") AS "approvals",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='supplier_advance' AND status='consumed') AS "consumedSupplierApprovals",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='payment' AND status='approved') AS "legacyPaymentApprovals"`))[0]
  return { migrations: normObj(m), ...normObj(c) }
}

async function seedAt113() {
  assert(Number((await snapshot()).migrations.total) === 113, 'seed expects DB113')
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55U ${code}`, updatedAt: now } })
  const adminId = `${RUN}-admin`, directorId = `${RUN}-director`
  for (const [id, role] of [[adminId, 'admin'], [directorId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55U ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C55U expense', type: 'expense', isActive: true, updatedAt: now } })
  const supplierId = `${RUN}-supplier`
  await root.counterparty.create({ data: { id: supplierId, name: 'C55U supplier', type: 'supplier', updatedAt: now } })
  const projectId = `${RUN}-project`, contactId = `${projectId}-contact`, contractId = `${projectId}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55U 113', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55U-${RUN}`.slice(0, 120), contactId, title: 'C55 upgrade113', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `C55U-${projectId}`, name: projectId, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  const req = await requestSupplierAdvanceApproval({ projectId, counterpartyId: supplierId, amount: 100000, description: 'C55U upgrade113 advance' }, adminId)
  await decideFinancialApproval(req.id, 'approved', directorId)
  const adv = await financeSupplierCredits.createAdvance({ projectId, counterpartyId: supplierId, amount: 100000, idempotencyKey: `${RUN}-advance-key-01`, approvalId: req.id, description: 'C55U upgrade113 advance' }, adminId)
  await root.approvalRequest.create({ data: { id: `${RUN}-legacy-payment`, type: 'payment', entityId: `${RUN}-legacy-invoice`, status: 'approved', amount: '100.00', paymentFingerprint: 'legacy-fingerprint', requestedBy: adminId, decidedBy: adminId, decidedAt: now } })
  assert(!!STATE, 'C55_UPGRADE_STATE required')
  writeFileSync(STATE, JSON.stringify({ projectId, creditId: adv.creditId, adminId, directorId, supplierId }, null, 2) + '\n', 'utf8')
  console.log(`C55_UPGRADE_113_FIXTURE_SEEDED_PASS credit=${adv.creditId}`)
}

async function main() {
  const phase = process.env.C55_UPGRADE_PHASE || 'before'
  if (phase === 'seed') { await seedAt113(); return }
  const s = await snapshot()
  console.log(`C55_UPGRADE_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(Number(s.migrations.total) === 113 && Number(s.migrations.finished) === 113 && Number(s.migrations.rolledback) === 0, 'before: 113 finished migrations')
    assert(Number(s.transactions) === 1 && Number(s.cashDocuments) === 1 && Number(s.credits) === 1 && Number(s.movements) === 0 && Number(s.approvals) === 2 && Number(s.consumedSupplierApprovals) === 1 && Number(s.legacyPaymentApprovals) === 1, 'before: filled 113 fixture')
    const out = process.env.C55_UPGRADE_BASELINE_OUT
    assert(!!out, 'C55_UPGRADE_BASELINE_OUT required')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C55_UPGRADE_PRE114_FILLED_DB_SNAPSHOT_PASS')
    return
  }
  const file = process.env.C55_UPGRADE_BASELINE
  assert(!!file, 'C55_UPGRADE_BASELINE required')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert(Number(s.migrations.total) === 114 && Number(s.migrations.finished) === 114 && Number(s.migrations.rolledback) === 0, `after: 114 finished migrations (got ${JSON.stringify(s.migrations)})`)
  for (const k of ['transactions', 'cashDocuments', 'credits', 'movements', 'approvals', 'consumedSupplierApprovals', 'legacyPaymentApprovals']) {
    assert(String(s[k]) === String(before[k]), `after: data preserved for ${k} (${before[k]} -> ${s[k]})`)
  }
  const cat = await root.category.findFirst({ where: { name: 'Возврат от поставщика', type: 'income', isActive: true } })
  assert(!!cat, 'after: dedicated supplier-refund income category inserted by migration114')
  const fns = await root.$queryRawUnsafe<Array<{ proname: string }>>(`SELECT proname FROM pg_proc WHERE proname IN ('finance_supplier_refund_movement_commit_guard','finance_client_refund_recipient_valid','finance_supplier_binding_valid') ORDER BY proname`)
  assert(fns.length === 3, 'after: supplier refund guard + previous helpers exist')
  const trg = await root.$queryRawUnsafe<Array<{ tgname: string }>>(`SELECT tgname FROM pg_trigger WHERE tgname IN ('finance_supplier_refund_movement_commit_guard','approval_request_no_truncate') AND NOT tgisinternal ORDER BY tgname`)
  assert(trg.length === 2, 'after: supplier refund constraint trigger + previous truncate guard exist')
  const state = JSON.parse(readFileSync(STATE, 'utf8')) as { projectId: string; creditId: string; adminId: string; directorId: string; supplierId: string }
  const legacy = await root.approvalRequest.findUniqueOrThrow({ where: { id: `${RUN}-legacy-payment` } })
  assert(legacy.type === 'payment' && legacy.status === 'approved', 'after: legacy payment approval untouched')
  const refunded = await financeSupplierCredits.refundSupplierCredit(state.creditId, { amount: 10000, idempotencyKey: `${RUN}-refund-upgraded-01`, date: TODAY, description: 'C55U upgrade113 refund' }, state.adminId)
  assert(refunded.replay === false && refunded.creditRemainingKopecks === '9000000', 'after: refund on pre-114 advance executes after upgrade114')
  const txRow = await root.transaction.findUniqueOrThrow({ where: { id: refunded.transactionId } })
  assert(txRow.categoryId === cat.id && txRow.source === 'supplier_refund' && txRow.type === 'income', 'after: refund uses dedicated income category inserted by migration114')
  const c = await root.financeCredit.findUniqueOrThrow({ where: { id: state.creditId } })
  assert(c.remainingKopecks === 9_000_000n && c.status === 'PARTIAL', 'after: credit reduced to 90000 PARTIAL')
  console.log('C55_UPGRADE_113_TO_114_DATA_PRESERVED_CATEGORY_GUARD_INSTALLED_REFUND_EXECUTES_PASS')
}
main().catch(e => { console.error('C55_UPGRADE_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
