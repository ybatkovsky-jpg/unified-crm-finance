/** FIN-C.5.5.5A DB12: filled DB115 -> migration116 preserves data, installs foundation objects, old v1 refund replays and new v1 refund still works. */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { projectPayments } from '@/lib/db/project-payments'
import { financeCredits } from '@/lib/db/finance-credits'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55_UPGRADE_RUN || `c55u116-${Date.now()}`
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
    (SELECT count(*)::int FROM "ApprovalRequest" WHERE type='client_refund' AND status='consumed') AS "consumedClientRefunds",
    (SELECT count(*)::int FROM "FinancialCommand" WHERE "commandType"='CLIENT_REFUND' AND status='POSTED') AS "clientRefundCommands"`))[0]
  return { migrations: normObj(m), ...normObj(c) }
}

async function seedAt115() {
  assert(Number((await snapshot()).migrations.total) === 115, 'seed expects DB115')
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55U ${code}`, updatedAt: now } })
  const adminId = `${RUN}-admin`, directorId = `${RUN}-director`
  for (const [id, role] of [[adminId, 'admin'], [directorId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55U ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55U income', type: 'income', isActive: true, updatedAt: now } })
  const projectId = `${RUN}-project`, contactId = `${projectId}-contact`, contractId = `${projectId}-contract`, stageId = `${projectId}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55U 115', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55U-${RUN}`.slice(0, 120), contactId, title: 'C55 upgrade115', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `C55U-${projectId}`, name: projectId, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 150000, paymentMethod: 'bank', idempotencyKey: `${RUN}-receipt-key-01`, description: 'C55U receipt' }, adminId)
  const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' } })
  assert(credit.remainingKopecks === 5_000_000n, 'seed credit 50000')
  const req = await requestClientRefundApproval({ creditId: credit.id, amount: 10000, description: 'C55U upgrade115 refund' }, adminId)
  await decideFinancialApproval(req.id, 'approved', directorId)
  const refunded = await financeCredits.refundClientCredit(credit.id, { amount: 10000, idempotencyKey: `${RUN}-refund-01`, approvalId: req.id, description: 'C55U upgrade115 refund' }, adminId)
  assert(refunded.replay === false && refunded.creditRemainingKopecks === '4000000', 'seed v1 credit refund executed under DB115 (remaining40000)')
  assert(!!STATE, 'C55_UPGRADE_STATE required')
  writeFileSync(STATE, JSON.stringify({ projectId, creditId: credit.id, adminId, directorId, approvalId: req.id, refundTransactionId: refunded.transactionId, movementId: refunded.movementId }, null, 2) + '\n', 'utf8')
  console.log(`C55_UPGRADE_115_FIXTURE_SEEDED_PASS credit=${credit.id} refund=${refunded.transactionId}`)
}

async function main() {
  const phase = process.env.C55_UPGRADE_PHASE || 'before'
  if (phase === 'seed') { await seedAt115(); return }
  const s = await snapshot()
  console.log(`C55_UPGRADE_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(Number(s.migrations.total) === 115 && Number(s.migrations.finished) === 115 && Number(s.migrations.rolledback) === 0, 'before: 115 finished migrations')
    assert(Number(s.transactions) === 2 && Number(s.cashDocuments) === 2 && Number(s.credits) === 1 && Number(s.movements) === 1 && Number(s.approvals) === 1 && Number(s.consumedClientRefunds) === 1 && Number(s.clientRefundCommands) === 1, 'before: filled 115 fixture incl. v1 credit refund')
    const out = process.env.C55_UPGRADE_BASELINE_OUT
    assert(!!out, 'C55_UPGRADE_BASELINE_OUT required')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C55_UPGRADE_PRE116_FILLED_DB_SNAPSHOT_PASS')
    return
  }
  const file = process.env.C55_UPGRADE_BASELINE
  assert(!!file, 'C55_UPGRADE_BASELINE required')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert(Number(s.migrations.total) === 116 && Number(s.migrations.finished) === 116 && Number(s.migrations.rolledback) === 0, `after: 116 finished migrations (got ${JSON.stringify(s.migrations)})`)
  for (const k of ['transactions', 'cashDocuments', 'credits', 'movements', 'approvals', 'consumedClientRefunds', 'clientRefundCommands']) assert(String(s[k]) === String(before[k]), `after: data preserved for ${k} (${before[k]} -> ${s[k]})`)
  const tables = await root.$queryRawUnsafe<Array<{ table_name: string }>>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('ProjectPaymentRefund','ProjectPaymentReceivedJournal') ORDER BY 1`)
  assert(tables.length === 2, 'after: ProjectPaymentRefund + ProjectPaymentReceivedJournal exist')
  const fns = await root.$queryRawUnsafe<Array<{ proname: string }>>(`SELECT proname FROM pg_proc WHERE proname IN ('finance_payment_refund_guard','finance_project_payment_received_commit_guard','finance_refund_document_commit_guard','finance_client_refund_result_matches') ORDER BY 1`)
  assert(fns.length === 4, 'after: new guards/result matcher exist')
  const idx = await root.$queryRawUnsafe<Array<{ indexname: string }>>(`SELECT indexname FROM pg_indexes WHERE tablename='FinanceCreditMovement' AND indexname IN ('FinanceCreditMovement_command_single_idx','FinanceCreditMovement_command_release_stage_idx') ORDER BY 1`)
  assert(idx.length === 2, 'after: partial unique movement indexes installed')
  const state = JSON.parse(readFileSync(STATE, 'utf8')) as { projectId: string; creditId: string; adminId: string; directorId: string; approvalId: string; refundTransactionId: string; movementId: string }
  const replay = await financeCredits.refundClientCredit(state.creditId, { amount: 10000, idempotencyKey: `${RUN}-refund-01`, approvalId: state.approvalId, description: 'C55U upgrade115 refund' }, state.adminId)
  assert(replay.replay === true && replay.transactionId === state.refundTransactionId && replay.movementId === state.movementId && replay.creditRemainingKopecks === '4000000', 'after: v1 refund created under DB115 replays with same ids under DB116')
  const req2 = await requestClientRefundApproval({ creditId: state.creditId, amount: 5000, description: 'C55U after116 v1 refund' }, state.adminId)
  await decideFinancialApproval(req2.id, 'approved', state.directorId)
  const second = await financeCredits.refundClientCredit(state.creditId, { amount: 5000, idempotencyKey: `${RUN}-refund-02`, approvalId: req2.id, description: 'C55U after116 v1 refund' }, state.adminId)
  assert(second.replay === false && second.creditRemainingKopecks === '3500000', 'after: new v1 credit-only refund passes migration116 guards (remaining35000)')
  console.log('C55_UPGRADE_115_TO_116_DATA_PRESERVED_FOUNDATION_INSTALLED_V1_REPLAY_AND_NEW_V1_PASS')
}
main().catch(e => { console.error('C55_UPGRADE_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
