/** FIN-C.5.5.3 upgrade verification: filled DB111 -> migration112 preserves rows and accepts an approval created under 111. */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { hashPassword } from '@/lib/auth/password'
import { projectPayments } from '@/lib/db/project-payments'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { financeCredits } from '@/lib/db/finance-credits'

const root = new PrismaClient()
const RUN = process.env.C55_UPGRADE_RUN || `c55u112-${Date.now()}`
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

async function seedAt111() {
  assert(Number((await snapshot()).migrations.total) === 111, 'seed expects DB111')
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55U ${code}`, updatedAt: now } })
  const adminId = `${RUN}-admin`, directorId = `${RUN}-director`
  for (const [id, role] of [[adminId, 'admin'], [directorId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55U ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55U income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C55U expense', type: 'expense', isActive: true, updatedAt: now } })
  const projectId = `${RUN}-project`, contactId = `${projectId}-contact`, contractId = `${projectId}-contract`, stageId = `${projectId}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55 Upgrade', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55U-${RUN}`.slice(0, 120), contactId, title: 'C55 upgrade', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `C55U-${projectId}`, name: projectId, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 120000, paymentMethod: 'bank', idempotencyKey: `${RUN}-receipt-key-01`, description: 'C55U receipt' }, adminId)
  const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' } })
  assert(credit.remainingKopecks === 2_000_000n, 'seed credit 20000')
  const req = await requestClientRefundApproval({ creditId: credit.id, amount: 5000, description: 'C55 upgrade refund' }, adminId)
  await decideFinancialApproval(req.id, 'approved', directorId)
  const pending = await requestClientRefundApproval({ creditId: credit.id, amount: 1000, description: 'C55 upgrade pending' }, adminId)
  await root.approvalRequest.create({ data: { id: `${RUN}-legacy-payment`, type: 'payment', entityId: `${RUN}-legacy-invoice`, status: 'approved', amount: '100.00', paymentFingerprint: 'legacy-fingerprint', requestedBy: adminId, decidedBy: adminId, decidedAt: now } })
  assert(!!STATE, 'C55_UPGRADE_STATE required')
  writeFileSync(STATE, JSON.stringify({ projectId, creditId: credit.id, approvalId: req.id, pendingApprovalId: pending.id, adminId, directorId }, null, 2) + '\n', 'utf8')
  console.log(`C55_UPGRADE_111_FIXTURE_SEEDED_PASS approval=${req.id} pending=${pending.id}`)
}

async function main() {
  const phase = process.env.C55_UPGRADE_PHASE || 'before'
  if (phase === 'seed') { await seedAt111(); return }
  const s = await snapshot()
  console.log(`C55_UPGRADE_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(Number(s.migrations.total) === 111 && Number(s.migrations.finished) === 111 && Number(s.migrations.rolledback) === 0, 'before: 111 finished migrations')
    assert(Number(s.transactions) === 1 && Number(s.cashDocuments) === 1 && Number(s.credits) === 1 && Number(s.movements) === 0 && Number(s.approvals) === 3 && Number(s.clientRefundApproved) === 1 && Number(s.clientRefundPending) === 1 && Number(s.legacyPaymentApprovals) === 1, 'before: filled 111 fixture')
    const out = process.env.C55_UPGRADE_BASELINE_OUT
    assert(!!out, 'C55_UPGRADE_BASELINE_OUT required')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C55_UPGRADE_PRE112_FILLED_DB_SNAPSHOT_PASS')
    return
  }
  const file = process.env.C55_UPGRADE_BASELINE
  assert(!!file, 'C55_UPGRADE_BASELINE required')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert(Number(s.migrations.total) === 112 && Number(s.migrations.finished) === 112 && Number(s.migrations.rolledback) === 0, `after: 112 finished migrations (got ${JSON.stringify(s.migrations)})`)
  for (const k of ['transactions', 'cashDocuments', 'credits', 'movements', 'approvals', 'clientRefundApproved', 'clientRefundPending', 'legacyPaymentApprovals']) {
    assert(String(s[k]) === String(before[k]), `after: data preserved for ${k} (${before[k]} -> ${s[k]})`)
  }
  const fns = await root.$queryRawUnsafe<Array<{ proname: string }>>(`SELECT proname FROM pg_proc WHERE proname IN ('finance_client_refund_binding_valid','finance_client_refund_recipient_valid','finance_supplier_binding_valid') ORDER BY proname`)
  assert(fns.length === 3, `after: client refund helpers + previous supplier helper exist (got ${fns.map(f => f.proname).join(',')})`)
  const trg = await root.$queryRawUnsafe<Array<{ tgname: string }>>(`SELECT tgname FROM pg_trigger WHERE tgname = 'approval_request_no_truncate' AND NOT tgisinternal`)
  assert(trg.length === 1, 'after: previous truncate guard trigger still exists')
  const state = JSON.parse(readFileSync(STATE, 'utf8')) as { projectId: string; creditId: string; approvalId: string; pendingApprovalId: string; adminId: string; directorId: string }
  const legacy = await root.approvalRequest.findUniqueOrThrow({ where: { id: `${RUN}-legacy-payment` } })
  assert(legacy.type === 'payment' && legacy.status === 'approved', 'after: legacy payment approval untouched')
  const refunded = await financeCredits.refundClientCredit(state.creditId, { amount: 5000, idempotencyKey: `${RUN}-refund-upgraded-01`, approvalId: state.approvalId, description: 'C55 upgrade refund' }, state.adminId)
  assert(refunded.replay === false && refunded.creditRemainingKopecks === '1500000', 'after: approval created and approved under DB111 executes after upgrade112')
  const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: state.approvalId } })
  assert(ap.status === 'consumed' && ap.consumedBy === state.adminId, 'after: old approval consumed by upgraded execution')
  console.log('C55_UPGRADE_111_TO_112_DATA_PRESERVED_AND_OLD_CLIENT_REFUND_APPROVAL_EXECUTES_PASS')
}
main().catch(e => { console.error('C55_UPGRADE_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
