/**
 * REL-02BC / C6-PERF-02 DL closure (isolated local test database only).
 *
 * DL-D01 independent per-row oracle (FinancialCommand / Transaction / FinanceCashDocument /
 *         AuditLog / FinanceOutbox / ApprovalRequest / ProjectPaymentRefund / revenue & cost rows)
 * DL-D02 managed 40P01 rollback (orchestrated reverse lock order) + safe same-key retry
 *         for receipt, refund and sign; full table snapshot must be unchanged after rollback.
 * DL-D03 concurrent replay of the same key (8 parallel duplicates) and duplicate sign protection.
 * DL-D06 concurrent revocation of authority while mixed commands wait on U0, plus serialization
 *         with an in-flight command that already holds U0, and revoked-actor outbox drain.
 *
 * No product code, authorization, lock order or timeout is changed by this script.
 */
import { Prisma, PrismaClient } from '@prisma/client'
import { deepStrictEqual, rejects } from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { financeCredits } from '@/lib/db/finance-credits'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { DESIGNER_BONUS_RECONCILE_TOPIC, processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.C6_DLD_RUN || `dld-${Date.now()}`
const KEYBASE = RUN.length >= 10 ? RUN : `rel02d-${RUN}`
const now = new Date()
const adminId = `${RUN}-admin`
const dirId = `${RUN}-director`
const adminRoleId = `${RUN}-role-admin`
const directorRoleId = `${RUN}-role-director`
const projectId = `${RUN}-project`
const contractId = `${RUN}-contract`
const contactId = `${RUN}-contact`
const actor: any = { id: adminId, email: `${adminId}@invalid`, name: 'DLD admin', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`DLD_ASSERT: ${m}`) }
function errText(e: unknown) { return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 500) }
function errorClass(e: any): string {
  const code = String(e?.code ?? ''); const status = String(e?.statusCode ?? e?.status ?? ''); const msg = errText(e)
  if (code === '40P01' || /40P01|deadlock detected/i.test(msg)) return '40P01'
  if (code === 'P2028') return 'P2028'
  if (code === 'P2034') return 'P2034'
  if (status === '409' || /statusCode: 409/.test(msg)) return '409'
  if (status === '403' || status === '401') return `AUTH_${status}`
  return `OTHER:${code || status || 'none'}`
}
function key(tag: string) {
  const k = `${KEYBASE}-${tag}`
  assert(/^[A-Za-z0-9_-]{16,128}$/.test(k), `invalid key ${k}`)
  return k
}
function validateDb() {
  const url = new URL(process.env.DATABASE_URL ?? '')
  assert(['127.0.0.1', 'localhost'].includes(url.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(url.pathname) && !url.search && !url.hash,
    'requires isolated local fin_dl_test_* database without query params')
}
async function snapshot() {
  const rows = await Promise.all([
    root.projectPayment.findMany(), root.financialCommand.findMany(), root.transaction.findMany(),
    root.approvalRequest.findMany(), root.financeCashDocument.findMany(), root.projectPaymentRefund.findMany(),
    root.financeCredit.findMany(), root.financeCreditMovement.findMany(), root.auditLog.findMany(),
    root.revenueRecognition.findMany(), root.costRecognition.findMany(), root.costEvent.findMany(),
    root.acceptanceAllocation.findMany(), root.contractObligation.findMany(), root.periodClose.findMany(),
    root.cashFlowPayment.findMany(), root.financeOutbox.findMany(), root.performerLiability.findMany(),
    root.designerBonus.findMany(), root.acceptanceAct.findMany(),
  ])
  return rows.map(table => table.map(row => JSON.stringify(row, (_, v) => typeof v === 'bigint' ? String(v) : v)).sort())
}
async function setup() {
  validateDb()
  assert(await root.project.count() === 0, 'requires empty isolated database')
  for (const [id, code, roleId, name] of [[adminId, 'admin', adminRoleId, 'DLD admin'], [dirId, 'director', directorRoleId, 'DLD director']] as const) {
    await root.role.create({ data: { id: roleId, code, name, updatedAt: now } })
    await root.user.create({ data: { id, email: `${id}@invalid`, name, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId } })
  }
  await root.category.create({ data: { id: `${RUN}-income`, name: `${RUN} income`, type: 'income', isActive: true, updatedAt: now } })
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'DLD', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `DLD-${RUN}`.slice(0, 120), contactId, title: 'DLD', amount: '100000000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `DLD-${RUN}`.slice(0, 120), name: 'DLD', contractId, contactId, contractAmount: '100000000.00', managerId: adminId, updatedAt: now } })
  console.log(`DLD_SETUP run=${RUN} db=${new URL(process.env.DATABASE_URL!).pathname.slice(1)}`)
}
async function makeReceiptStage(tag: string) {
  const id = `${RUN}-rcpt-${tag}`
  await root.projectPayment.create({ data: { id, projectId, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return id
}
async function makeRefund(tag: string) {
  const id = await makeReceiptStage(`rfndpre-${tag}`)
  await projectPayments.recordPayment(id, { amount: 1000, paymentMethod: 'bank', idempotencyKey: key(`prepay-${tag}`), description: 'DLD refund prepay' }, adminId)
  const description = `DLD refund ${RUN} ${tag}`
  const req = await requestClientRefundApproval({ projectId, amount: 1000, creditRefund: 0, directRefunds: [{ stageId: id, amountKopecks: 100000 }], description }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return { stageId: id, approvalId: req.id, description, amountKopecks: 100000, key: key(`rfnd-${tag}`) }
}
async function makeSign(tag: string) {
  const act = await acceptanceActs.createAdditional(projectId, key(`act-${tag}`), {}, actor)
  const ob = await financeRecognition.createObligation(projectId, { code: `DLD-${tag}-${RUN}`.slice(0, 100), amountKopecks: '1000000' }, actor)
  const alloc = await financeRecognition.createAllocation(projectId, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '1000000' }, actor)
  await financeCost.recordCost(projectId, key(`wip-${tag}`), { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-${tag}-wip`, amountKopecks: '400000' }, actor)
  return { actId: act.data.id, allocationId: alloc.id }
}
function invokeReceipt(stageId: string, k: string) {
  return projectPayments.recordPayment(stageId, { amount: 1000, paymentMethod: 'bank', idempotencyKey: k, description: `DLD receipt ${k}` }, adminId)
}
function invokeRefund(r: { stageId: string; approvalId: string; description: string; amountKopecks: number; key: string }) {
  return financeCredits.refundClientAdvance({ amount: 1000, directRefunds: [{ stageId: r.stageId, amountKopecks: r.amountKopecks }], idempotencyKey: r.key, approvalId: r.approvalId, description: r.description }, adminId)
}
function invokeSign(actId: string) { return acceptanceActs.sign(actId, {}, actor) }

// ---------------------------------------------------------------- DL-D01 oracle

async function oracleD01(d: {
  receipts: Array<{ stageId: string; key: string }>
  refunds: Array<{ stageId: string; approvalId: string; description: string; amountKopecks: number; key: string }>
  signs: Array<{ actId: string; allocationId: string }>
}) {
  const { receipts, refunds, signs } = d
  for (const r of receipts) {
    const ck = `client-payment:${r.stageId}:${r.key}`
    const st = await root.projectPayment.findUniqueOrThrow({ where: { id: r.stageId } })
    assert(Number(st.receivedAmount) === 1000 && st.status === 'partial' && st.projectId === projectId && st.transactionId, `receipt stage ${r.stageId}`)
    const cmd = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: ck } })
    assert(cmd.commandType === 'CLIENT_RECEIPT' && cmd.status === 'POSTED' && cmd.actorId === adminId && cmd.projectId === projectId && cmd.resultKind === 'CLIENT_RECEIPT' && cmd.completedAt !== null, `receipt command ${ck}`)
    const rj: any = cmd.resultJson
    assert(rj && rj.stageId === r.stageId && rj.appliedKopecks === 100000 && rj.creditKopecks === 0, `receipt resultJson ${ck}`)
    const tx = await root.transaction.findUniqueOrThrow({ where: { id: rj.transactionId } })
    assert(tx.externalId === ck && tx.type === 'income' && tx.status === 'confirmed' && tx.source === 'client_receipt' && Number(tx.amount) === 1000 && tx.projectId === projectId && tx.deletedAt === null, `receipt transaction ${ck}`)
    assert(tx.id === st.transactionId, `receipt stage tx link ${ck}`)
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { commandKey: ck } })
    assert(doc.kind === 'CLIENT_RECEIPT' && doc.amountKopecks === 100000n && doc.transactionId === tx.id && doc.projectId === projectId && doc.createdBy === adminId, `receipt cash doc ${ck}`)
    const audits = await root.auditLog.findMany({ where: { entityType: 'project_payment', entityId: r.stageId, action: 'record' } })
    assert(audits.length === 1 && audits[0].userId === adminId && (audits[0].metadata as any)?.transactionId === tx.id && (audits[0].metadata as any)?.cashDocumentId === doc.id, `receipt audit ${ck}`)
    assert(await root.financeCredit.count({ where: { sourceCashDocumentId: doc.id } }) === 0, `receipt unexpected credit ${ck}`)
  }
  for (const r of refunds) {
    const ck = `client-refund-advance:${projectId}:${r.key}`
    const st = await root.projectPayment.findUniqueOrThrow({ where: { id: r.stageId } })
    assert(Number(st.receivedAmount) === 0 && st.status === 'planned' && st.projectId === projectId, `refund stage ${r.stageId}`)
    const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: r.approvalId } })
    assert(ap.type === 'client_refund' && ap.status === 'consumed' && ap.consumedBy === adminId && ap.consumedCommandKey === ck && ap.consumedAt !== null && ap.requestedBy === adminId && ap.decidedBy === dirId && ap.projectId === projectId && ap.paymentFingerprint, `refund approval ${r.approvalId}`)
    const aps = await root.auditLog.findMany({ where: { entityType: 'approval_request', entityId: r.approvalId } })
    assert(aps.filter(a => a.action === 'client_refund_plan_requested').length === 1 && aps.filter(a => a.action === 'approved').length === 1, `approval audit history ${r.approvalId}`)
    const cmd = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: ck } })
    assert(cmd.commandType === 'CLIENT_REFUND' && cmd.status === 'POSTED' && cmd.actorId === adminId && cmd.projectId === projectId && cmd.resultKind === 'CLIENT_REFUND' && cmd.completedAt !== null, `refund command ${ck}`)
    const rj: any = cmd.resultJson
    assert(rj && rj.approvalId === r.approvalId && Number(rj.amountKopecks) === 100000 && Number(rj.amountKopecks) === r.amountKopecks, `refund resultJson ${ck}`)
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { commandKey: ck } })
    assert(doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 100000n && doc.projectId === projectId && doc.createdBy === adminId && doc.transactionId === rj.transactionId, `refund cash doc ${ck}`)
    const tx = await root.transaction.findUniqueOrThrow({ where: { id: doc.transactionId } })
    assert(tx.externalId === ck && tx.type === 'expense' && tx.status === 'confirmed' && tx.source === 'client_refund' && Number(tx.amount) === 1000 && tx.projectId === projectId && tx.deletedAt === null, `refund transaction ${ck}`)
    const links = await root.projectPaymentRefund.findMany({ where: { commandKey: ck } })
    assert(links.length === 1 && links[0].cashDocumentId === doc.id && links[0].targetPaymentId === r.stageId && links[0].projectId === projectId && links[0].amountKopecks === 100000n && links[0].createdBy === adminId, `refund link ${ck}`)
    const audits = await root.auditLog.findMany({ where: { entityType: 'finance_credit', entityId: projectId, action: 'client_advance_refund' } })
    const mine = audits.filter(a => String((a.metadata as any)?.commandKey ?? '') === ck)
    assert(mine.length === 1 && mine[0].userId === adminId && (mine[0].metadata as any)?.approvalId === r.approvalId && (mine[0].metadata as any)?.transactionId === tx.id && (mine[0].metadata as any)?.cashDocumentId === doc.id, `refund audit ${ck}`)
  }
  for (const s of signs) {
    const act = await root.acceptanceAct.findUniqueOrThrow({ where: { id: s.actId } })
    assert(act.status === 'signed' && act.signedById === adminId && act.signedAt !== null && act.projectId === projectId, `sign act ${s.actId}`)
    const revs = await root.revenueRecognition.findMany({ where: { acceptanceActId: s.actId } })
    assert(revs.length === 1 && revs[0].entryType === 'ORIGINAL' && revs[0].amountKopecks === 1000000n && revs[0].allocationId === s.allocationId && revs[0].projectId === projectId && revs[0].commandKey === `acceptance-act-sign:${s.actId}`, `sign revenue ${s.actId}`)
    const costs = (await root.costRecognition.findMany({ where: { allocationId: s.allocationId } })).map(c => `${c.location}:${c.amountKopecks}`).sort()
    assert(JSON.stringify(costs) === JSON.stringify(['COGS:400000', 'WIP:-400000', 'WIP:400000']), `sign cost rows ${s.actId} got=${JSON.stringify(costs)}`)
    const revCmd = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: `acceptance-act-sign:${s.actId}` } })
    assert(revCmd.commandType === 'RECOGNIZE_REVENUE' && revCmd.status === 'POSTED' && revCmd.actorId === adminId && revCmd.resultKind === 'REVENUE_RECOGNITION' && (revCmd.resultJson as any)?.acceptanceActId === s.actId && (revCmd.resultJson as any)?.revenueRecognitionIds?.[0] === revs[0].id, `sign revenue command ${s.actId}`)
    const relCmd = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: `wip-release:${s.actId}` } })
    assert(relCmd.commandType === 'RELEASE_WIP' && relCmd.status === 'POSTED' && relCmd.actorId === adminId && relCmd.resultKind === 'WIP_RELEASE' && Array.isArray((relCmd.resultJson as any)?.recognitionIds) && (relCmd.resultJson as any).recognitionIds.length === 2, `sign release command ${s.actId}`)
    assert(await root.financeOutbox.count({ where: { dedupeKey: `designer-bonus-reconcile:acceptance-sign:${s.actId}` } }) === 0, `sign outbox ${s.actId}`)
    assert(await root.auditLog.count({ where: { entityType: 'acceptance_act', entityId: s.actId } }) === 0, `sign audit ${s.actId}`)
  }
  // Global project invariants / exact counts for the D01 scenario (fresh database, D01 runs first).
  const nR = receipts.length, nF = refunds.length, nS = signs.length
  const rev = await root.revenueRecognition.aggregate({ where: { projectId }, _sum: { amountKopecks: true }, _count: { _all: true } })
  assert(Number(rev._count._all) === nS && (rev._sum.amountKopecks ?? 0n) === BigInt(nS) * 1000000n, `global revenue ${rev._count._all}/${rev._sum.amountKopecks}`)
  const cg = await root.costRecognition.groupBy({ by: ['location'], where: { projectId }, _sum: { amountKopecks: true }, _count: { _all: true } })
  const wip = cg.find(g => g.location === 'WIP'); const cogs = cg.find(g => g.location === 'COGS')
  assert((wip?._sum.amountKopecks ?? 0n) === 0n && wip?._count._all === 2 * nS, `global WIP ${wip?._sum.amountKopecks}/${wip?._count._all}`)
  assert((cogs?._sum.amountKopecks ?? 0n) === BigInt(nS) * 400000n && cogs?._count._all === nS, `global COGS ${cogs?._sum.amountKopecks}/${cogs?._count._all}`)
  const txg = await root.transaction.groupBy({ by: ['type'], where: { projectId }, _count: { _all: true } })
  const tc = (t: string) => txg.find(g => g.type === t)?._count._all ?? 0
  assert(tc('income') === nF + nR && tc('expense') === nF && txg.every(g => g.type === 'income' || g.type === 'expense'), `global tx counts ${JSON.stringify(txg)}`)
  const dg = await root.financeCashDocument.groupBy({ by: ['kind'], where: { projectId }, _count: { _all: true } })
  const dc = (k: string) => dg.find(g => g.kind === k)?._count._all ?? 0
  assert(dc('CLIENT_RECEIPT') === nF + nR && dc('CLIENT_REFUND') === nF && dg.every(g => g.kind === 'CLIENT_RECEIPT' || g.kind === 'CLIENT_REFUND'), `global cash docs ${JSON.stringify(dg)}`)
  const cmdTotal = await root.financialCommand.count({ where: { projectId } })
  assert(cmdTotal === nS + nF + nR + nF + 2 * nS, `global command count ${cmdTotal} expected ${nS + nF + nR + nF + 2 * nS}`)
  assert(await root.financialCommand.count({ where: { projectId, status: { not: 'POSTED' } } }) === 0, 'non-POSTED commands')
  assert(await root.approvalRequest.count({ where: { projectId } }) === nF && await root.approvalRequest.count({ where: { projectId, status: 'consumed' } }) === nF, 'approval counts')
  assert(await root.projectPaymentRefund.count({ where: { projectId } }) === nF, 'refund link count')
  assert(await root.revenueRecognition.count({ where: { projectId } }) === nS, 'revenue count')
  assert(await root.acceptanceAct.count({ where: { projectId, status: 'signed' } }) === nS && await root.acceptanceAct.count({ where: { projectId, status: 'draft' } }) === 0, 'act counts')
  assert(await root.acceptanceAllocation.count({ where: { acceptanceAct: { projectId } } }) === nS, 'allocation count')
  assert(await root.contractObligation.count({ where: { projectId } }) === nS, 'obligation count')
  assert(await root.costEvent.count({ where: { projectId } }) === nS, 'cost event count')
  assert(await root.financeCredit.count({ where: { projectId } }) === 0, 'unexpected credit')
  assert(await root.financeOutbox.count() === 0, 'unexpected outbox')
  assert(await root.designerBonus.count({ where: { projectId } }) === 0, 'unexpected designer bonus')
  assert(await root.performerLiability.count({ where: { costEvent: { projectId } } }) === 0, 'unexpected performer liability')
  const allStages = [...receipts.map(r => r.stageId), ...refunds.map(r => r.stageId)]
  const stageAudit = await root.auditLog.count({ where: { entityType: 'project_payment', action: 'record', entityId: { in: allStages } } })
  assert(stageAudit === nF + nR, `project_payment audit count ${stageAudit} expected ${nF + nR}`)
  assert(await root.auditLog.count({ where: { entityType: 'finance_credit', entityId: projectId, action: 'client_advance_refund' } }) === nF, 'refund audit count')
  const approvalIds = refunds.map(r => r.approvalId)
  assert(await root.auditLog.count({ where: { entityType: 'approval_request', entityId: { in: approvalIds }, action: 'client_refund_plan_requested' } }) === nF, 'approval requested audit count')
  assert(await root.auditLog.count({ where: { entityType: 'approval_request', entityId: { in: approvalIds }, action: 'approved' } }) === nF, 'approval approved audit count')
  assert(await root.auditLog.count({ where: { entityType: 'transaction', action: 'create' } }) === nF + nR + nF, 'transaction create audit count')
  console.log(`DLD01_ORACLE_PASS rows: receipts=${nR} refunds=${nF} signs=${nS} commands=${cmdTotal} revenue=${rev._sum.amountKopecks} cogs=${cogs?._sum.amountKopecks}`)
}

// ---------------------------------------------------------------- DL-D02 managed rollback

async function forceManagedRollback(tag: string, holdRow: (tx: any) => Promise<void>, operation: () => Promise<unknown>) {
  const before = await snapshot()
  await root.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL deadlock_timeout = '10s'")
    await holdRow(tx)
    const failure = rejects(operation, /40P01|deadlock detected|P2034/)
    const deadline = Date.now() + 6000
    while (true) {
      const [row] = await tx.$queryRaw<Array<{ blocked: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`
      if (row.blocked) break
      assert(Date.now() < deadline, `${tag}: operation did not block on the orchestrated row lock`)
      await sleep(10)
    }
    await Promise.all([failure, tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`])
  }, { timeout: 25000 })
  const after = await snapshot()
  deepStrictEqual(after, before, `${tag}: snapshot changed after managed rollback`)
  console.log(`DLD02_ROLLBACK_PASS ${tag}: 40P01 detected, full snapshot unchanged`)
}

async function d02() {
  // receipt rollback + safe same-key retry
  const stage = await makeReceiptStage('d02rcpt')
  const rKey = key('d02-rcpt')
  await forceManagedRollback('receipt', tx => tx.$queryRaw`SELECT id FROM "ProjectPayment" WHERE id=${stage} FOR UPDATE`, () => invokeReceipt(stage, rKey))
  let st = await root.projectPayment.findUniqueOrThrow({ where: { id: stage } })
  assert(Number(st.receivedAmount) === 0 && st.status === 'planned' && st.transactionId === null, 'receipt rollback left stage changed')
  const rCmdKey = `client-payment:${stage}:${rKey}`
  assert(await root.financialCommand.count({ where: { idempotencyKey: rCmdKey } }) === 0 && await root.transaction.count({ where: { externalId: rCmdKey } }) === 0, 'receipt rollback left command/transaction')
  await invokeReceipt(stage, rKey)
  st = await root.projectPayment.findUniqueOrThrow({ where: { id: stage } })
  assert(Number(st.receivedAmount) === 1000 && st.status === 'partial' && st.transactionId, 'receipt retry did not apply once')
  assert(await root.financialCommand.count({ where: { idempotencyKey: rCmdKey } }) === 1 && await root.transaction.count({ where: { externalId: rCmdKey } }) === 1 && await root.financeCashDocument.count({ where: { commandKey: rCmdKey } }) === 1, 'receipt retry row counts')
  assert(await root.auditLog.count({ where: { entityType: 'project_payment', entityId: stage, action: 'record' } }) === 1, 'receipt retry audit count')
  console.log('DLD02_RECEIPT_RETRY_PASS: same key retried after 40P01, exactly one command/transaction/cash document/audit')

  // sign rollback + retry
  const sign = await makeSign('d02sign')
  await forceManagedRollback('sign', tx => tx.$queryRaw`SELECT id FROM "AcceptanceAct" WHERE id=${sign.actId} FOR UPDATE`, () => invokeSign(sign.actId))
  let act = await root.acceptanceAct.findUniqueOrThrow({ where: { id: sign.actId } })
  assert(act.status === 'draft' && act.signedById === null, 'sign rollback left act signed')
  assert(await root.revenueRecognition.count({ where: { acceptanceActId: sign.actId } }) === 0 && await root.financialCommand.count({ where: { idempotencyKey: `acceptance-act-sign:${sign.actId}` } }) === 0 && await root.financialCommand.count({ where: { idempotencyKey: `wip-release:${sign.actId}` } }) === 0, 'sign rollback left finance rows')
  const draftCosts = (await root.costRecognition.findMany({ where: { allocationId: sign.allocationId } })).map(c => `${c.location}:${c.amountKopecks}`)
  assert(JSON.stringify(draftCosts) === JSON.stringify(['WIP:400000']), `sign rollback cost rows ${JSON.stringify(draftCosts)}`)
  await invokeSign(sign.actId)
  act = await root.acceptanceAct.findUniqueOrThrow({ where: { id: sign.actId } })
  assert(act.status === 'signed' && act.signedById === adminId, 'sign retry did not sign once')
  assert(await root.revenueRecognition.count({ where: { acceptanceActId: sign.actId } }) === 1, 'sign retry revenue count')
  const signedCosts = (await root.costRecognition.findMany({ where: { allocationId: sign.allocationId } })).map(c => `${c.location}:${c.amountKopecks}`).sort()
  assert(JSON.stringify(signedCosts) === JSON.stringify(['COGS:400000', 'WIP:-400000', 'WIP:400000']), `sign retry cost rows ${JSON.stringify(signedCosts)}`)
  const signRevenueCmd = await root.financialCommand.count({ where: { idempotencyKey: `acceptance-act-sign:${sign.actId}` } })
  const signReleaseCmd = await root.financialCommand.count({ where: { idempotencyKey: `wip-release:${sign.actId}` } })
  assert(signRevenueCmd === 1 && signReleaseCmd === 1, 'sign retry command counts')
  console.log('DLD02_SIGN_RETRY_PASS: same act retried after 40P01, signed once with one revenue and one WIP release command')

  // refund rollback + safe same-key retry
  const refund = await makeRefund('d02refund')
  await forceManagedRollback('refund', tx => tx.$queryRaw`SELECT id FROM "ProjectPayment" WHERE id=${refund.stageId} FOR UPDATE`, () => invokeRefund(refund))
  let refundStage = await root.projectPayment.findUniqueOrThrow({ where: { id: refund.stageId } })
  assert(Number(refundStage.receivedAmount) === 1000 && refundStage.status === 'partial', 'refund rollback changed stage')
  let ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: refund.approvalId } })
  assert(ap.status === 'approved' && ap.consumedAt === null && ap.consumedBy === null && ap.consumedCommandKey === null, 'refund rollback consumed approval')
  const refundCmdKey = `client-refund-advance:${projectId}:${refund.key}`
  assert(await root.financialCommand.count({ where: { idempotencyKey: refundCmdKey } }) === 0 && await root.projectPaymentRefund.count({ where: { commandKey: refundCmdKey } }) === 0 && await root.financeCashDocument.count({ where: { commandKey: refundCmdKey } }) === 0, 'refund rollback left finance rows')
  await invokeRefund(refund)
  refundStage = await root.projectPayment.findUniqueOrThrow({ where: { id: refund.stageId } })
  assert(Number(refundStage.receivedAmount) === 0 && refundStage.status === 'planned', 'refund retry stage state')
  ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: refund.approvalId } })
  assert(ap.status === 'consumed' && ap.consumedBy === adminId && ap.consumedCommandKey === refundCmdKey, 'refund retry approval state')
  assert(await root.financialCommand.count({ where: { idempotencyKey: refundCmdKey } }) === 1 && await root.projectPaymentRefund.count({ where: { commandKey: refundCmdKey } }) === 1 && await root.financeCashDocument.count({ where: { commandKey: refundCmdKey } }) === 1 && await root.transaction.count({ where: { externalId: refundCmdKey } }) === 1 && await root.auditLog.count({ where: { entityType: 'finance_credit', entityId: projectId, action: 'client_advance_refund' } }) >= 1, 'refund retry row counts')
  const refundAudit = (await root.auditLog.findMany({ where: { entityType: 'finance_credit', entityId: projectId, action: 'client_advance_refund' } })).filter(a => String((a.metadata as any)?.commandKey ?? '') === refundCmdKey)
  assert(refundAudit.length === 1, `refund retry audit count ${refundAudit.length}`)
  const snap = await snapshot()
  await invokeRefund(refund)
  deepStrictEqual(await snapshot(), snap, 'refund replay after retry changed snapshot')
  console.log('DLD02_REFUND_RETRY_PASS: same key/approval retried after 40P01, exactly-once refund; replay unchanged')
}

// ---------------------------------------------------------------- DL-D03 concurrent replay

async function d03() {
  // receipt 8 concurrent same-key calls
  const stage = await makeReceiptStage('d03rcpt')
  const rKey = key('d03-rcpt')
  const rr = await Promise.allSettled(Array.from({ length: 8 }, () => invokeReceipt(stage, rKey)))
  assert(rr.every(x => x.status === 'fulfilled'), `receipt concurrent replay rejected: ${rr.filter(x => x.status === 'rejected').map(x => errText((x as PromiseRejectedResult).reason)).join(' | ')}`)
  assert(rr.every(x => (x as PromiseFulfilledResult<any>).value.id === stage), 'receipt concurrent replay returned different stage')
  const ckR = `client-payment:${stage}:${rKey}`
  assert(await root.financialCommand.count({ where: { idempotencyKey: ckR, status: 'POSTED' } }) === 1 && await root.transaction.count({ where: { externalId: ckR } }) === 1 && await root.financeCashDocument.count({ where: { commandKey: ckR } }) === 1 && await root.auditLog.count({ where: { entityType: 'project_payment', entityId: stage, action: 'record' } }) === 1, 'receipt concurrent replay row counts')
  const stR = await root.projectPayment.findUniqueOrThrow({ where: { id: stage } })
  assert(Number(stR.receivedAmount) === 1000 && stR.status === 'partial', 'receipt concurrent replay stage amount')
  let snap = await snapshot(); await invokeReceipt(stage, rKey); deepStrictEqual(await snapshot(), snap, 'receipt replay after concurrent replay changed snapshot')
  console.log('DLD03_RECEIPT_REPLAY_PASS: 8 concurrent identical receipts -> one applied command/transaction/cash document/audit')

  // refund 8 concurrent same-key calls
  const refund = await makeRefund('d03refund')
  const fr = await Promise.allSettled(Array.from({ length: 8 }, () => invokeRefund(refund)))
  assert(fr.every(x => x.status === 'fulfilled'), `refund concurrent replay rejected: ${fr.filter(x => x.status === 'rejected').map(x => errText((x as PromiseRejectedResult).reason)).join(' | ')}`)
  const ckF = `client-refund-advance:${projectId}:${refund.key}`
  assert(await root.financialCommand.count({ where: { idempotencyKey: ckF, status: 'POSTED' } }) === 1 && await root.transaction.count({ where: { externalId: ckF } }) === 1 && await root.financeCashDocument.count({ where: { commandKey: ckF } }) === 1 && await root.projectPaymentRefund.count({ where: { commandKey: ckF } }) === 1, 'refund concurrent replay row counts')
  const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: refund.approvalId } })
  assert(ap.status === 'consumed' && ap.consumedCommandKey === ckF, 'refund concurrent replay approval')
  const stF = await root.projectPayment.findUniqueOrThrow({ where: { id: refund.stageId } })
  assert(Number(stF.receivedAmount) === 0 && stF.status === 'planned', 'refund concurrent replay stage amount')
  snap = await snapshot(); await invokeRefund(refund); deepStrictEqual(await snapshot(), snap, 'refund replay changed snapshot')
  console.log('DLD03_REFUND_REPLAY_PASS: 8 concurrent identical refunds -> one applied command/transaction/cash document/refund link; approval consumed once')

  // sign 8 concurrent identical calls -> exactly one success, seven 409, no duplicate effects
  const sign = await makeSign('d03sign')
  const sr = await Promise.allSettled(Array.from({ length: 8 }, () => invokeSign(sign.actId)))
  const ok = sr.filter(x => x.status === 'fulfilled').length
  const rejected = sr.filter(x => x.status === 'rejected') as PromiseRejectedResult[]
  assert(ok === 1, `sign concurrent duplicate: expected 1 success got ${ok}`)
  assert(rejected.length === 7 && rejected.every(x => errorClass(x.reason) === '409'), `sign concurrent duplicate expected seven 409, got ${rejected.map(x => errorClass(x.reason)).join(',')}`)
  const act = await root.acceptanceAct.findUniqueOrThrow({ where: { id: sign.actId } })
  assert(act.status === 'signed' && act.signedById === adminId, 'sign concurrent duplicate act state')
  assert(await root.revenueRecognition.count({ where: { acceptanceActId: sign.actId } }) === 1 && await root.financialCommand.count({ where: { idempotencyKey: `acceptance-act-sign:${sign.actId}` } }) === 1 && await root.financialCommand.count({ where: { idempotencyKey: `wip-release:${sign.actId}` } }) === 1, 'sign concurrent duplicate row counts')
  const costs = (await root.costRecognition.findMany({ where: { allocationId: sign.allocationId } })).map(c => `${c.location}:${c.amountKopecks}`).sort()
  assert(JSON.stringify(costs) === JSON.stringify(['COGS:400000', 'WIP:-400000', 'WIP:400000']), `sign concurrent duplicate cost rows ${JSON.stringify(costs)}`)
  snap = await snapshot()
  await rejects(invokeSign(sign.actId), (e: any) => errorClass(e) === '409')
  deepStrictEqual(await snapshot(), snap, 'sign duplicate after success changed snapshot')
  console.log('DLD03_SIGN_DUPLICATE_PASS: 8 concurrent identical act signs -> exactly one success, seven 409, signed once, snapshot unchanged')
}

// ---------------------------------------------------------------- DL-D06 concurrent revocation

async function restoreAdminRole() {
  const exists = await root.userRole.count({ where: { userId: adminId, roleId: adminRoleId } })
  if (!exists) await root.userRole.create({ data: { userId: adminId, roleId: adminRoleId } })
}

async function d06() {
  // Scenario A: revoke while a mixed batch is queued on U0.
  const batches = {
    receipts: [{ stageId: await makeReceiptStage('d06rcpt1'), key: key('d06-rcpt1') }, { stageId: await makeReceiptStage('d06rcpt2'), key: key('d06-rcpt2') }],
    refunds: [await makeRefund('d06refund1'), await makeRefund('d06refund2')],
    signs: [await makeSign('d06sign1'), await makeSign('d06sign2')],
  }
  const before = await snapshot()
  let releaseRev!: () => void
  let acquiredRev!: () => void
  const hold = new Promise<void>(r => { releaseRev = r })
  const acquired = new Promise<void>(r => { acquiredRev = r })
  const revTx = root.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
    await tx.$executeRaw`DELETE FROM "UserRole" WHERE "userId" = ${adminId}`
    acquiredRev()
    await hold
  }, { timeout: 30000 })
  await acquired
  const ops: Array<{ kind: string; run: () => Promise<unknown> }> = [
    ...batches.receipts.map(r => ({ kind: 'receipt', run: () => invokeReceipt(r.stageId, r.key) })),
    ...batches.refunds.map(r => ({ kind: 'refund', run: () => invokeRefund(r) })),
    ...batches.signs.map(s => ({ kind: 'sign', run: () => invokeSign(s.actId) })),
  ]
  const pending = ops.map(async o => {
    try { await o.run(); return { kind: o.kind, ok: true, cls: '' } }
    catch (e) { return { kind: o.kind, ok: false, cls: errorClass(e) } }
  })
  await sleep(500)
  releaseRev()
  const [results] = await Promise.all([Promise.all(pending), revTx])
  for (const r of results) assert(!r.ok && r.cls.startsWith('AUTH_'), `revocation did not deny ${r.kind}: ${JSON.stringify(r)}`)
  deepStrictEqual(await snapshot(), before, 'revoked mixed batch left financial effects')
  for (const r of batches.receipts) assert(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: r.stageId } })).receivedAmount) === 0, 'revoked receipt changed stage')
  for (const rf of batches.refunds) {
    const ap2 = await root.approvalRequest.findUniqueOrThrow({ where: { id: rf.approvalId } })
    assert(ap2.status === 'approved' && ap2.consumedAt === null, 'revoked refund consumed approval')
  }
  for (const s of batches.signs) assert((await root.acceptanceAct.findUniqueOrThrow({ where: { id: s.actId } })).status === 'draft', 'revoked sign changed act')
  console.log(`DLD06_REVOKED_BATCH_PASS: ${results.length} mixed commands denied after concurrent revocation; snapshot unchanged; classes=${[...new Set(results.map(r => r.cls))].join(',')}`)

  // revoked-actor outbox drain: item must stay PENDING with error and no bonus/liability side effects.
  const taskId = key('d06-outbox')
  const baseSnap = await snapshot()
  await root.financeOutbox.create({ data: { id: taskId, topic: DESIGNER_BONUS_RECONCILE_TOPIC, dedupeKey: taskId, availableAt: now, payload: { projectId, actorId: adminId, qualifiedAt: now.toISOString() } } })
  assert(JSON.stringify(await processPendingFinanceOutbox()) === JSON.stringify({ found: 1, processed: 0 }), 'outbox revoked actor was processed')
  const item = await root.financeOutbox.findUniqueOrThrow({ where: { id: taskId } })
  assert(item.status === 'PENDING' && item.attempts === 1 && (item.lastError ?? '').length > 0, 'outbox revoked item state')
  await root.financeOutbox.delete({ where: { id: taskId } })
  deepStrictEqual(await snapshot(), baseSnap, 'outbox revoked attempt changed financial snapshot')
  console.log('DLD06_OUTBOX_REVOKED_PASS: revoked actor outbox item stayed PENDING with no financial effects')

  // Scenario B: serialization with an in-flight command that already holds U0.
  await restoreAdminRole()
  const stageA = await makeReceiptStage('d06inflightA')
  const stageB = await makeReceiptStage('d06afterB')
  const keyA = key('d06-inflightA'), keyB = key('d06-afterB')
  let releaseStage!: () => void; let heldStage!: () => void
  const holdStage = new Promise<void>(r => { releaseStage = r })
  const stageHeldP = new Promise<void>(r => { heldStage = r })
  let holderPid = 0
  const holder = root.$transaction(async tx => {
    const [p] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`
    holderPid = Number(p.pid)
    await tx.$queryRaw`SELECT id FROM "ProjectPayment" WHERE id = ${stageA} FOR UPDATE`
    heldStage()
    await holdStage
  }, { timeout: 30000 })
  await stageHeldP
  const inflight = invokeReceipt(stageA, keyA)
  const deadline = Date.now() + 8000
  while (true) {
    const [b] = await root.$queryRaw<Array<{ blocked: boolean }>>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${holderPid}::int = ANY(pg_blocking_pids(pid))) AS blocked`
    if (b?.blocked) break
    assert(Date.now() < deadline, 'in-flight receipt did not block on holder row')
    await sleep(10)
  }
  const revB = root.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
    await tx.$executeRaw`DELETE FROM "UserRole" WHERE "userId" = ${adminId}`
  }, { timeout: 30000 })
  await sleep(200)
  releaseStage()
  const [inflightResult] = await Promise.all([inflight, revB, holder])
  assert((inflightResult as any).id === stageA, 'in-flight receipt result')
  assert(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: stageA } })).receivedAmount) === 1000, 'in-flight receipt did not commit once')
  const afterRev = await invokeReceipt(stageB, keyB).then(() => ({ ok: true, cls: '' }), e => ({ ok: false, cls: errorClass(e) }))
  assert(!afterRev.ok && afterRev.cls.startsWith('AUTH_'), `post-revocation receipt was not denied: ${JSON.stringify(afterRev)}`)
  assert(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: stageB } })).receivedAmount) === 0, 'post-revocation receipt changed stage')
  assert(await root.financialCommand.count({ where: { idempotencyKey: `client-payment:${stageA}:${keyA}` } }) === 1, 'in-flight receipt command count')
  assert(await root.financialCommand.count({ where: { idempotencyKey: `client-payment:${stageB}:${keyB}` } }) === 0, 'post-revocation receipt left command')
  console.log('DLD06_INFLIGHT_SERIALIZATION_PASS: command that acquired U0 before revocation committed once; next command denied with zero effects')

  // restore authority and prove the system works again
  await restoreAdminRole()
  const stageC = await makeReceiptStage('d06recoveredC')
  const keyC = key('d06-recoveredC')
  await invokeReceipt(stageC, keyC)
  assert(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: stageC } })).receivedAmount) === 1000, 'authority restore receipt failed')
  console.log('DLD06_RESTORE_PASS: restored admin role can post again')
}

async function main() {
  console.log(`DLD_START run=${RUN} pid=${process.pid} node=${process.version}`)
  validateDb()
  await setup()
  // DL-D01 first on a fresh database: per-row oracle + replay stability.
  const d01 = {
    receipts: [{ stageId: await makeReceiptStage('o1'), key: key('o1-rcpt') }, { stageId: await makeReceiptStage('o2'), key: key('o2-rcpt') }],
    refunds: [await makeRefund('o1'), await makeRefund('o2')],
    signs: [await makeSign('o1'), await makeSign('o2')],
  }
  const jobs: Array<Promise<unknown>> = [
    ...d01.receipts.map(r => invokeReceipt(r.stageId, r.key)),
    ...d01.refunds.map(r => invokeRefund(r)),
    ...d01.signs.map(s => invokeSign(s.actId)),
  ]
  const settled = await Promise.allSettled(jobs)
  assert(settled.every(x => x.status === 'fulfilled'), `D01 operations failed: ${settled.filter(x => x.status === 'rejected').map(x => errText((x as PromiseRejectedResult).reason)).join(' | ')}`)
  await oracleD01(d01)
  const beforeReplay = await snapshot()
  const replay = await Promise.allSettled([
    ...d01.receipts.map(r => invokeReceipt(r.stageId, r.key)),
    ...d01.refunds.map(r => invokeRefund(r)),
    ...d01.signs.map(s => invokeSign(s.actId)),
  ])
  assert(replay.slice(0, 4).every(x => x.status === 'fulfilled'), 'D01 receipt/refund replay failed')
  assert(replay.slice(4).every(x => x.status === 'rejected' && errorClass((x as PromiseRejectedResult).reason) === '409'), 'D01 sign replay expected 409')
  deepStrictEqual(await snapshot(), beforeReplay, 'D01 replay changed snapshot')
  await oracleD01(d01)
  console.log('DLD01_REPLAY_PASS: receipt/refund replay unchanged; duplicate sign rejected 409; oracle re-passed')

  await d02()
  await d03()
  await d06()
  console.log(`DLD_ALL_PASS run=${RUN} D01=pass D02=pass D03=pass D06=pass`)
}
main().catch(e => { console.error('DLD_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
