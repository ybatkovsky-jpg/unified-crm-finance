/** FIN-C.5.5.3 remediation upgrade verification: filled DB112 -> migration113 preserves rows, adds category/hardening, old approval executes. */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { projectPayments } from '@/lib/db/project-payments'
import { clientRefundBinding, approvalBindingFingerprint, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { financeCredits } from '@/lib/db/finance-credits'

const root = new PrismaClient()
const RUN = process.env.C55_UPGRADE_RUN || `c55u113-${Date.now()}`
const STATE = process.env.C55_UPGRADE_STATE || ''
const now = new Date()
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
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='client_refund' AND status='approved') AS "clientRefundApproved",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='client_refund' AND status='pending') AS "clientRefundPending",
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='payment' AND status='approved') AS "legacyPaymentApprovals"`))[0]
  return { migrations: normObj(m), ...normObj(c) }
}

async function seedAt112() {
  assert(Number((await snapshot()).migrations.total) === 112, 'seed expects DB112')
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55U ${code}`, updatedAt: now } })
  const adminId = `${RUN}-admin`, directorId = `${RUN}-director`
  for (const [id, role] of [[adminId, 'admin'], [directorId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55U ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55U income', type: 'income', isActive: true, updatedAt: now } })
  const projectId = `${RUN}-project`, contactId = `${projectId}-contact`, contractId = `${projectId}-contract`, stageId = `${projectId}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55 Upgrade 112', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55U-${RUN}`.slice(0, 120), contactId, title: 'C55 upgrade112', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `C55U-${projectId}`, name: projectId, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 120000, paymentMethod: 'bank', idempotencyKey: `${RUN}-receipt-key-01`, description: 'C55U receipt' }, adminId)
  const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' } })
  assert(credit.remainingKopecks === 2_000_000n, 'seed credit 20000')
  const contact = await root.contact.findUniqueOrThrow({ where: { id: contactId } })
  const recipient = { contactId: contact.id, companyName: contact.companyName, firstName: contact.firstName, lastName: contact.lastName, middleName: contact.middleName, bankName: contact.bankName, bankAccount: contact.bankAccount, bankBik: contact.bankBik, bankCorrAccount: contact.bankCorrAccount }
  // DB112 has no dedicated category yet: create the approval fixture directly, as the pre-113 app version did.
  const mkApproval = async (id: string, amount: number, description: string, amountKopecks: number) => {
    const binding = clientRefundBinding({ projectId, creditId: credit.id, sourceCashDocumentId: credit.sourceCashDocumentId, amountKopecks, description, recipient })
    return root.approvalRequest.create({ data: { id, type: 'client_refund', entityId: projectId, status: 'pending', amount, paymentFingerprint: approvalBindingFingerprint(binding), requestedBy: adminId, projectId, counterpartyId: null, binding } })
  }
  const req = await mkApproval(`${RUN}-approval`, 5000, 'C55 upgrade 112 refund', 500_000)
  await decideFinancialApproval(req.id, 'approved', directorId)
  await mkApproval(`${RUN}-pending`, 1000, 'C55 upgrade 112 pending', 100_000)
  await root.approvalRequest.create({ data: { id: `${RUN}-legacy-payment`, type: 'payment', entityId: `${RUN}-legacy-invoice`, status: 'approved', amount: '100.00', paymentFingerprint: 'legacy-fingerprint', requestedBy: adminId, decidedBy: adminId, decidedAt: now } })
  assert(!!STATE, 'C55_UPGRADE_STATE required')
  writeFileSync(STATE, JSON.stringify({ projectId, creditId: credit.id, approvalId: req.id, pendingApprovalId: `${RUN}-pending`, adminId, directorId }, null, 2) + '\n', 'utf8')
  console.log(`C55_UPGRADE_112_FIXTURE_SEEDED_PASS approval=${req.id}`)
}

async function main() {
  const phase = process.env.C55_UPGRADE_PHASE || 'before'
  if (phase === 'seed') { await seedAt112(); return }
  const s = await snapshot()
  console.log(`C55_UPGRADE_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(Number(s.migrations.total) === 112 && Number(s.migrations.finished) === 112 && Number(s.migrations.rolledback) === 0, 'before: 112 finished migrations')
    assert(Number(s.transactions) === 1 && Number(s.cashDocuments) === 1 && Number(s.credits) === 1 && Number(s.movements) === 0 && Number(s.approvals) === 3 && Number(s.clientRefundApproved) === 1 && Number(s.clientRefundPending) === 1 && Number(s.legacyPaymentApprovals) === 1, 'before: filled 112 fixture')
    const out = process.env.C55_UPGRADE_BASELINE_OUT
    assert(!!out, 'C55_UPGRADE_BASELINE_OUT required')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C55_UPGRADE_PRE113_FILLED_DB_SNAPSHOT_PASS')
    return
  }
  const file = process.env.C55_UPGRADE_BASELINE
  assert(!!file, 'C55_UPGRADE_BASELINE required')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert(Number(s.migrations.total) === 113 && Number(s.migrations.finished) === 113 && Number(s.migrations.rolledback) === 0, `after: 113 finished migrations (got ${JSON.stringify(s.migrations)})`)
  for (const k of ['transactions', 'cashDocuments', 'credits', 'movements', 'approvals', 'clientRefundApproved', 'clientRefundPending', 'legacyPaymentApprovals']) {
    assert(String(s[k]) === String(before[k]), `after: data preserved for ${k} (${before[k]} -> ${s[k]})`)
  }
  const cat = await root.category.findFirst({ where: { name: 'Возврат клиенту', type: 'expense', isActive: true } })
  assert(!!cat, 'after: dedicated client-refund category inserted by migration113')
  const fns = await root.$queryRawUnsafe<Array<{ proname: string }>>(`SELECT proname FROM pg_proc WHERE proname IN ('finance_client_refund_binding_valid','finance_client_refund_recipient_valid','finance_supplier_binding_valid') ORDER BY proname`)
  assert(fns.length === 3, 'after: client refund + supplier helper functions exist')
  const trg = await root.$queryRawUnsafe<Array<{ tgname: string }>>(`SELECT tgname FROM pg_trigger WHERE tgname = 'approval_request_no_truncate' AND NOT tgisinternal`)
  assert(trg.length === 1, 'after: previous truncate guard trigger still exists')
  const state = JSON.parse(readFileSync(STATE, 'utf8')) as { projectId: string; creditId: string; approvalId: string; pendingApprovalId: string; adminId: string; directorId: string }
  const legacy = await root.approvalRequest.findUniqueOrThrow({ where: { id: `${RUN}-legacy-payment` } })
  assert(legacy.type === 'payment' && legacy.status === 'approved', 'after: legacy payment approval untouched')
  const refunded = await financeCredits.refundClientCredit(state.creditId, { amount: 5000, idempotencyKey: `${RUN}-refund-upgraded-01`, approvalId: state.approvalId, description: 'C55 upgrade 112 refund' }, state.adminId)
  assert(refunded.replay === false && refunded.creditRemainingKopecks === '1500000', 'after: approval created/approved under DB112 executes after upgrade113')
  const txRow = await root.transaction.findUniqueOrThrow({ where: { id: refunded.transactionId } })
  assert(txRow.categoryId === cat.id, 'after: executed refund uses dedicated category inserted by migration113')
  const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: state.approvalId } })
  assert(ap.status === 'consumed' && ap.consumedBy === state.adminId, 'after: old approval consumed by upgraded execution')
  console.log('C55_UPGRADE_112_TO_113_DATA_PRESERVED_CATEGORY_INSTALLED_OLD_APPROVAL_EXECUTES_PASS')
}
main().catch(e => { console.error('C55_UPGRADE_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
