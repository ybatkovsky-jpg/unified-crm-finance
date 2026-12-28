/**
 * REL-02BC / DL-A final dynamic lock-order check (isolated local test database only).
 *
 * For each public financial writer the orchestrator holds U0 (advisory exclusive
 * hashtext('crm-user-administration')) and starts the writer. While the writer is blocked on U0,
 * its PostgreSQL backend must hold:
 *   - no tuple / transactionid / advisory / userlock locks;
 *   - no relation lock stronger than AccessShareLock on a non-system schema.
 * Holding such a lock before U0 would mean the writer acquired a domain row/FK/other lock before
 * the canonical U0 -> U1 -> F3 -> domain order and is a reverse-order candidate. Plain reads
 * (AccessShareLock) before U0 are allowed. After U0 is released the operation must complete.
 *
 * No product code, authorization, lock order or timeout is changed by this script.
 */
import { PrismaClient } from '@prisma/client'
import { setTimeout as sleep } from 'node:timers/promises'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { financeCredits } from '@/lib/db/finance-credits'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { periodCloses } from '@/lib/db/period-closes'
import { transactions } from '@/lib/db/transactions'
import { cashflowPayments } from '@/lib/db/cashflow-payments'
import { DESIGNER_BONUS_RECONCILE_TOPIC, processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.C6_DLA_DYN_RUN || `dladyn-${Date.now()}`
const KEYBASE = RUN.length >= 10 ? RUN : `rel02a-${RUN}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const projectId = `${RUN}-project`, contractId = `${RUN}-contract`, contactId = `${RUN}-contact`
const actor: any = { id: adminId, email: `${adminId}@invalid`, name: 'DLA admin', roleCodes: ['admin'], isActive: true }
const director: any = { id: dirId, email: `${dirId}@invalid`, name: 'DLA director', roleCodes: ['director'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`DLA_DYN_ASSERT: ${m}`) }
function errText(e: unknown) { return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 500) }
function key(tag: string) { const k = `${KEYBASE}-${tag}`; assert(/^[A-Za-z0-9_-]{16,128}$/.test(k), `invalid key ${k}`); return k }
function validateDb() {
  const url = new URL(process.env.DATABASE_URL ?? '')
  assert(['127.0.0.1', 'localhost'].includes(url.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(url.pathname) && !url.search && !url.hash, 'requires isolated local fin_dl_test_* database')
}
async function createAct(tag: string, opts: { wip?: boolean; signed?: boolean; obligationOnly?: boolean } = {}) {
  const act = await acceptanceActs.createAdditional(projectId, key(`dyn-${tag}-act`), {}, actor)
  if (opts.obligationOnly) return { actId: act.data.id }
  const ob = await financeRecognition.createObligation(projectId, { code: `DYN-${tag}-${RUN}`.slice(0, 100), amountKopecks: '1000000' }, actor)
  const alloc = await financeRecognition.createAllocation(projectId, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '1000000' }, actor)
  if (opts.wip) await financeCost.recordCost(projectId, key(`dyn-${tag}-wip`), { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-${tag}-wip`, amountKopecks: '400000' }, actor)
  if (opts.signed) await acceptanceActs.sign(act.data.id, {}, actor)
  return { actId: act.data.id, allocationId: alloc.id, obligationId: ob.id }
}
async function createReceiptStage(tag: string) {
  const id = `${RUN}-rcpt-${tag}`
  await root.projectPayment.create({ data: { id, projectId, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return id
}
async function setup() {
  validateDb()
  assert(await root.project.count() === 0, 'requires empty isolated database')
  for (const [id, code, roleId, name] of [[adminId, 'admin', `${RUN}-role-admin`, 'DLA admin'], [dirId, 'director', `${RUN}-role-director`, 'DLA director']] as const) {
    await root.role.create({ data: { id: roleId, code, name, updatedAt: now } })
    await root.user.create({ data: { id, email: `${id}@invalid`, name, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId } })
  }
  await root.category.create({ data: { id: `${RUN}-income`, name: `${RUN} income`, type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: `${RUN} expense`, type: 'expense', isActive: true, updatedAt: now } })
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'DLA', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `DLA-${RUN}`.slice(0, 120), contactId, title: 'DLA', amount: '100000000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `DLA-${RUN}`.slice(0, 120), name: 'DLA', contractId, contactId, contractAmount: '100000000.00', managerId: adminId, updatedAt: now } })
}

async function check(name: string, op: () => Promise<unknown>) {
  let opP: any = null
  let info: any = null
  await root.$transaction(async tx => {
    const [p] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`
    const orchPid = Number(p.pid)
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
    opP = Promise.resolve().then(op).then(value => ({ ok: true, value }), error => ({ ok: false, error }))
    const deadline = Date.now() + 3000
    let blockedPid = 0
    while (true) {
      const rows = await tx.$queryRaw<Array<{ pid: number }>>`
        SELECT pid FROM pg_locks
        WHERE locktype='advisory' AND NOT granted AND classid::text='4294967295' AND objid::text='3704559948' AND objsubid=1
          AND pid<>pg_backend_pid()
          AND EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.pid=pg_locks.pid AND a.datname=current_database())`
      if (rows.length) { blockedPid = Number(rows[0].pid); break }
      assert(Date.now() < deadline, `${name}: writer did not wait on the U0 advisory key within 3s (no U0 lock taken before writes?)`)
      await sleep(10)
    }
    await sleep(40)
    const held = await tx.$queryRaw<Array<any>>`
      SELECT l.locktype, l.mode, l.granted, l.objsubid, l.classid::text AS classid, l.objid::text AS objid,
             n.nspname, c.relname
      FROM pg_locks l LEFT JOIN pg_class c ON c.oid=l.relation LEFT JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE l.pid=${blockedPid}::int AND l.granted`
    const waits = await tx.$queryRaw<Array<any>>`
      SELECT l.locktype, l.classid::text AS classid, l.objid::text AS objid, l.objsubid, l.granted
      FROM pg_locks l WHERE l.pid=${blockedPid}::int AND NOT l.granted`
    const waitedOnU0 = waits.some(w => w.locktype === 'advisory' && w.classid === '4294967295' && w.objid === '3704559948' && Number(w.objsubid) === 1)
    info = { blockedPid, held, waitedOnU0 }
    // ending this callback commits the transaction and releases U0
  }, { timeout: 20000 })
  assert(info, `${name}: no lock sample collected`)
  assert(info!.waitedOnU0, `${name}: blocked backend was not waiting on the U0 advisory key (waits=${JSON.stringify(info!.held)})`)
  const risky = info!.held.filter((l: any) =>
    ['tuple', 'transactionid', 'advisory', 'userlock'].includes(String(l.locktype)) ||
    (l.locktype === 'relation' && !['pg_catalog', 'information_schema'].includes(String(l.nspname)) && l.mode !== 'AccessShareLock'))
  const reads = info!.held.filter((l: any) => l.locktype === 'relation' && !['pg_catalog', 'information_schema'].includes(String(l.nspname))).map((l: any) => `${l.nspname}.${l.relname}:${l.mode}`)
  assert(risky.length === 0, `${name}: locks held before U0: ${risky.map((l: any) => `${l.locktype}:${l.mode}:${l.nspname ?? ''}.${l.relname ?? ''}`).join(', ')}`)
  assert(opP, `${name}: operation promise missing`)
  const res = await opP!
  assert(res.ok, `${name}: operation failed after U0 release: ${errText((res as any).error)}`)
  console.log(`DLA_DYNAMIC_PASS case=${name} blockedOnU0=true heldStrongLocks=0 readsBeforeU0=${reads.length}${reads.length ? ` reads=${reads.slice(0, 4).join('|')}` : ''}`)
  return res.value
}

async function main() {
  console.log(`DLA_DYN_START run=${RUN} pid=${process.pid} node=${process.version}`)
  validateDb()
  await setup()
  // 1. receipt
  const stageRcpt = await createReceiptStage('receipt')
  await check('projectPayments.recordPayment', () => projectPayments.recordPayment(stageRcpt, { amount: 1000, paymentMethod: 'bank', idempotencyKey: key('dyn-receipt'), description: 'DLA receipt' }, adminId))
  // 2. refund
  const stageRef = await createReceiptStage('refund')
  await projectPayments.recordPayment(stageRef, { amount: 1000, paymentMethod: 'bank', idempotencyKey: key('dyn-refund-prepay'), description: 'DLA refund prepay' }, adminId)
  const req = await requestClientRefundApproval({ projectId, amount: 1000, creditRefund: 0, directRefunds: [{ stageId: stageRef, amountKopecks: 100000 }], description: 'DLA dynamic refund' }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  await check('financeCredits.refundClientAdvance', () => financeCredits.refundClientAdvance({ amount: 1000, directRefunds: [{ stageId: stageRef, amountKopecks: 100000 }], idempotencyKey: key('dyn-refund'), approvalId: req.id, description: 'DLA dynamic refund' }, adminId))
  // 3. sign
  const signDraft = await createAct('sign-dyn', { wip: true })
  await check('acceptanceActs.sign', () => acceptanceActs.sign(signDraft.actId, {}, actor))
  // 4. createObligation
  await check('financeRecognition.createObligation', () => financeRecognition.createObligation(projectId, { code: `DYN-OB-${RUN}`.slice(0, 100), amountKopecks: '1000' }, actor))
  // 5. createAllocation
  const allocAct = await createAct('alloc-dyn', { obligationOnly: true })
  const allocOb = await financeRecognition.createObligation(projectId, { code: `DYN-ALLOC-OB-${RUN}`.slice(0, 100), amountKopecks: '1000' }, actor)
  await check('financeRecognition.createAllocation', () => financeRecognition.createAllocation(projectId, { acceptanceActId: allocAct.actId, obligationId: allocOb.id, amountKopecks: '1000' }, actor))
  // 6. recordCost
  const rcAct = await createAct('rc-dyn')
  await check('financeCost.recordCost', () => financeCost.recordCost(projectId, key('dyn-recordcost'), { allocationId: rcAct.allocationId, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-dyn-rc`, amountKopecks: '7000' }, actor))
  // 7. reverseRevenue
  const revAct = await createAct('revrev-dyn', { wip: true, signed: true })
  const revenue = await root.revenueRecognition.findFirstOrThrow({ where: { acceptanceActId: revAct.actId, entryType: 'ORIGINAL' } })
  await check('financeRecognition.reverseRevenue', () => financeRecognition.reverseRevenue(revenue.id, key('dyn-reverse-revenue'), { reasonCode: 'test' }, actor))
  // 8. reverseCostEvent
  const rceAct = await createAct('rce-dyn')
  const costInput = { allocationId: rceAct.allocationId, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-dyn-rce`, amountKopecks: '5000' }
  const recorded: any = await financeCost.recordCost(projectId, key('dyn-rce-original'), costInput, actor)
  const costEventId = recorded?.data?.event?.id ?? recorded?.event?.id
  assert(costEventId, 'recordCost fixture returned no event id')
  await check('financeCost.reverseCostEvent', () => financeCost.reverseCostEvent(costEventId, key('dyn-reverse-cost'), { reasonCode: 'test' }, actor))
  // 9. period close
  await check('periodCloses.close', () => periodCloses.close({ period: '2091-01' }, dirId))
  // 10. manual transaction
  await check('transactions.create', () => transactions.create({ date: now, type: 'expense', amount: 100, categoryId: `${RUN}-expense`, createdBy: adminId } as any))
  // 11. cashflow plan
  await check('cashflowPayments.create', () => cashflowPayments.create({ date: now, type: 'expense', amount: 100 }, adminId))
  // 12. background outbox drain
  const taskId = key('dyn-outbox')
  await root.financeOutbox.create({ data: { id: taskId, topic: DESIGNER_BONUS_RECONCILE_TOPIC, dedupeKey: taskId, availableAt: now, payload: { projectId, actorId: adminId, qualifiedAt: now.toISOString() } } })
  const outboxResult = await check('financeOutbox.processPendingFinanceOutbox', () => processPendingFinanceOutbox())
  assert(JSON.stringify(outboxResult) === JSON.stringify({ found: 1, processed: 1 }), `outbox drain expected found=1 processed=1 got ${JSON.stringify(outboxResult)}`)
  console.log(`DLA_DYN_ALL_PASS run=${RUN} cases=12`)
}
main().catch(e => { console.error('DLA_DYN_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
