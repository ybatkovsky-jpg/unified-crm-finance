/** FIN-C.5.5.4 remediation upgrade verification: filled DB114 (incl. a refund posted under 114) -> migration115 keeps rows; replay works; new refund passes date guard. */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient()
const RUN = process.env.C55_UPGRADE_RUN || `c55u115-${Date.now()}`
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
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='payment' AND status='approved') AS "legacyPaymentApprovals",
    (SELECT count(*)::int FROM "FinancialCommand" WHERE "commandType"='SUPPLIER_REFUND' AND status='POSTED') AS "supplierRefundCommands"`))[0]
  return { migrations: normObj(m), ...normObj(c) }
}

async function seedAt114() {
  assert(Number((await snapshot()).migrations.total) === 114, 'seed expects DB114')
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
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55U 114', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55U-${RUN}`.slice(0, 120), contactId, title: 'C55 upgrade114', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `C55U-${projectId}`, name: projectId, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  const req = await requestSupplierAdvanceApproval({ projectId, counterpartyId: supplierId, amount: 50000, description: 'C55U upgrade114 advance' }, adminId)
  await decideFinancialApproval(req.id, 'approved', directorId)
  const adv = await financeSupplierCredits.createAdvance({ projectId, counterpartyId: supplierId, amount: 50000, idempotencyKey: `${RUN}-advance-key-01`, approvalId: req.id, description: 'C55U upgrade114 advance' }, adminId)
  const refundedAt114 = await financeSupplierCredits.refundSupplierCredit(adv.creditId, { amount: 10000, idempotencyKey: `${RUN}-refund-01`, date: TODAY, description: 'C55U upgrade114 refund' }, adminId)
  await root.approvalRequest.create({ data: { id: `${RUN}-legacy-payment`, type: 'payment', entityId: `${RUN}-legacy-invoice`, status: 'approved', amount: '100.00', paymentFingerprint: 'legacy-fingerprint', requestedBy: adminId, decidedBy: adminId, decidedAt: now } })
  assert(!!STATE, 'C55_UPGRADE_STATE required')
  writeFileSync(STATE, JSON.stringify({ projectId, creditId: adv.creditId, adminId, directorId, supplierId, refundTransactionId: refundedAt114.transactionId, refundMovementId: refundedAt114.movementId }, null, 2) + '\n', 'utf8')
  console.log(`C55_UPGRADE_114_FIXTURE_SEEDED_PASS credit=${adv.creditId} refundAt114=${refundedAt114.transactionId}`)
}

async function main() {
  const phase = process.env.C55_UPGRADE_PHASE || 'before'
  if (phase === 'seed') { await seedAt114(); return }
  const s = await snapshot()
  console.log(`C55_UPGRADE_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(Number(s.migrations.total) === 114 && Number(s.migrations.finished) === 114 && Number(s.migrations.rolledback) === 0, 'before: 114 finished migrations')
    assert(Number(s.transactions) === 2 && Number(s.cashDocuments) === 2 && Number(s.credits) === 1 && Number(s.movements) === 1 && Number(s.approvals) === 2 && Number(s.consumedSupplierApprovals) === 1 && Number(s.legacyPaymentApprovals) === 1 && Number(s.supplierRefundCommands) === 1, 'before: filled 114 fixture incl. refund posted at 114')
    const out = process.env.C55_UPGRADE_BASELINE_OUT
    assert(!!out, 'C55_UPGRADE_BASELINE_OUT required')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C55_UPGRADE_PRE115_FILLED_DB_SNAPSHOT_PASS')
    return
  }
  const file = process.env.C55_UPGRADE_BASELINE
  assert(!!file, 'C55_UPGRADE_BASELINE required')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert(Number(s.migrations.total) === 115 && Number(s.migrations.finished) === 115 && Number(s.migrations.rolledback) === 0, `after: 115 finished migrations (got ${JSON.stringify(s.migrations)})`)
  for (const k of ['transactions', 'cashDocuments', 'credits', 'movements', 'approvals', 'consumedSupplierApprovals', 'legacyPaymentApprovals', 'supplierRefundCommands']) {
    assert(String(s[k]) === String(before[k]), `after: data preserved for ${k} (${before[k]} -> ${s[k]})`)
  }
  const fns = await root.$queryRawUnsafe<Array<{ proname: string }>>(`SELECT proname FROM pg_proc WHERE proname IN ('finance_supplier_refund_movement_commit_guard','finance_client_refund_recipient_valid','finance_supplier_binding_valid') ORDER BY proname`)
  assert(fns.length === 3, 'after: supplier date-hardened guard + previous helpers exist')
  const trg = await root.$queryRawUnsafe<Array<{ tgname: string }>>(`SELECT tgname FROM pg_trigger WHERE tgname IN ('finance_supplier_refund_movement_commit_guard','approval_request_no_truncate') AND NOT tgisinternal ORDER BY tgname`)
  assert(trg.length === 2, 'after: supplier refund constraint trigger + previous truncate guard exist')
  const state = JSON.parse(readFileSync(STATE, 'utf8')) as { projectId: string; creditId: string; adminId: string; directorId: string; supplierId: string; refundTransactionId: string; refundMovementId: string }
  const legacy = await root.approvalRequest.findUniqueOrThrow({ where: { id: `${RUN}-legacy-payment` } })
  assert(legacy.type === 'payment' && legacy.status === 'approved', 'after: legacy payment approval untouched')
  const replay = await financeSupplierCredits.refundSupplierCredit(state.creditId, { amount: 10000, idempotencyKey: `${RUN}-refund-01`, date: TODAY, description: 'C55U upgrade114 refund' }, state.adminId)
  assert(replay.replay === true && replay.transactionId === state.refundTransactionId && replay.movementId === state.refundMovementId && replay.creditRemainingKopecks === '4000000', 'after: refund command posted at DB114 replays with same saved ids after 115')
  const next = await financeSupplierCredits.refundSupplierCredit(state.creditId, { amount: 5000, idempotencyKey: `${RUN}-refund-02`, date: TODAY, description: 'C55U upgrade114 second refund' }, state.adminId)
  assert(next.replay === false && next.creditRemainingKopecks === '3500000', 'after: new refund under date-hardened guard 115 passes (remaining 35000)')
  const c = await root.financeCredit.findUniqueOrThrow({ where: { id: state.creditId } })
  assert(c.remainingKopecks === 3_500_000n && c.status === 'PARTIAL', 'after: credit 35000 PARTIAL')
  console.log('C55_UPGRADE_114_TO_115_DATA_PRESERVED_REPLAY_AT_114_WORKS_NEW_REFUND_PASSES_PASS')
}
main().catch(e => { console.error('C55_UPGRADE_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
