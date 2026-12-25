/** FIN-C.5.5.5C-D controlled concurrency (U0 advisory gate): refund vs receipt, refund vs OFFSET, two refunds, same approval. */
import { PrismaClient } from '@prisma/client'
import { financeCredits } from '@/lib/db/finance-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55CD_CONC_RUN_ID || `c55cdc-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55CD_CONC_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

async function mkProject(tag: string, contract: string, stages: Array<{ id: string; amount: string }>) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55CD ${tag}`, bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55CD-${id}`.slice(0, 120), contactId, title: id, amount: contract, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55CD-${id}`, name: id, contractId, contactId, contractAmount: contract, managerId: adminId, updatedAt: now } })
  for (const s of stages) await root.projectPayment.create({ data: { id: s.id, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: s.amount, receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return { id, stageIds: stages.map(s => s.id) }
}
async function receipt(stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`rcpt-${tag}`), description: `C55CD receipt ${tag}` }, adminId)
}
async function approvePlan(input: { projectId: string; amount: number; creditId?: string; creditRefund?: number; releases?: Array<{ stageId: string; amountKopecks: number }>; directRefunds?: Array<{ stageId: string; amountKopecks: number }>; description?: string }) {
  const req = await requestClientRefundApproval({ ...input, description: input.description ?? 'C55CD concurrency' }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return req
}
async function advance(input: { amount: number; idempotencyKey: string; approvalId: string; creditId?: string; creditRefund?: number; releases?: Array<{ stageId: string; amountKopecks: number }>; directRefunds?: Array<{ stageId: string; amountKopecks: number }>; description?: string }) {
  return financeCredits.refundClientAdvance({ ...input, description: input.description ?? 'C55CD concurrency' }, adminId)
}

async function controlledPair<A, B>(first: () => Promise<A>, second: () => Promise<B>) {
  let releaseGate!: () => void
  const gateHold = new Promise<void>(r => { releaseGate = r })
  let acquired!: () => void
  const gateAcquired = new Promise<void>(r => { acquired = r })
  const gateTx = root.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('crm-user-administration'))`)
    acquired(); await gateHold
  }, { timeout: 30000, maxWait: 10000 })
  await gateAcquired
  async function waitWaiters(n: number) {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const rows = await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE l.locktype='advisory' AND NOT l.granted AND a.datname=current_database()`)
      if (Number(rows[0]?.c ?? 0) >= n) return
      await sleep(40)
    }
    throw new Error(`C55CD_CONC_ASSERT: timed out waiting for ${n} U0 waiters`)
  }
  const p1 = first(); await waitWaiters(1)
  const p2 = second(); await waitWaiters(2)
  releaseGate()
  const [r1, r2, g] = await Promise.allSettled([p1, p2, gateTx])
  assert(g.status === 'fulfilled', 'U0 gate transaction released cleanly')
  return { r1, r2 }
}

async function main() {
  console.log(`FIN_C55CD_CONC START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55CD ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55CD ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55CD income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C55CD expense', type: 'expense', isActive: true, updatedAt: now } })

  // G04 — refund vs client receipt, both controlled orders; final received60000 both times.
  for (const order of ['refund-first', 'receipt-first'] as const) {
    const p = await mkProject(`g04-${order}`, '100000.00', [{ id: `${RUN}-g04-${order}-s1`, amount: '100000.00' }]); const s1 = p.stageIds[0]
    await receipt(s1, 80000, `g04-${order}-init`)
    const req = await approvePlan({ projectId: p.id, amount: 30000, creditRefund: 0, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], description: `G04 ${order}` })
    const doRefund = () => advance({ amount: 30000, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], idempotencyKey: key(`g04-refund-${order}`), approvalId: req.id, description: `G04 ${order}` })
    const doReceipt = () => receipt(s1, 10000, `g04-${order}-second`)
    const { r1, r2 } = order === 'refund-first' ? await controlledPair(doRefund, doReceipt) : await controlledPair(doReceipt, doRefund)
    assert(r1.status === 'fulfilled' && r2.status === 'fulfilled', `G04 ${order}: both operations fulfilled (${r1.status}/${r2.status})`)
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: s1 } })
    const cov = await projectPayments.getCoverage(p.id)
    assert(pp.receivedAmount.toString() === '60000' && pp.status === 'partial' && cov.received === 60000 && await root.financeCredit.count({ where: { projectId: p.id } }) === 0, `G04 ${order}: final receivedAmount/coverage60000 partial, no credit/overcover`)
    assert(await root.projectPaymentRefund.count({ where: { projectId: p.id } }) === 1 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === 1 && await root.transaction.count({ where: { projectId: p.id, source: 'client_receipt' } }) === 2, `G04 ${order}: one refund + two receipts exactly`)
    console.log(`C55CD_G04_REFUND_VS_RECEIPT_${order.toUpperCase().replace('-', '_')}_CONTROLLED_LOCK_CONSISTENT_PASS`)
  }

  // G04 — refund vs OFFSET on same stage, both controlled orders; final coverage40000 both times.
  for (const order of ['refund-first', 'offset-first'] as const) {
    const p = await mkProject(`g04b-${order}`, '200000.00', [{ id: `${RUN}-g04b-${order}-s1`, amount: '100000.00' }, { id: `${RUN}-g04b-${order}-s2`, amount: '100000.00' }]); const [s1, s2] = p.stageIds
    await receipt(s1, 130000, `g04b-${order}-s1`); const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await receipt(s2, 40000, `g04b-${order}-s2`)
    const req = await approvePlan({ projectId: p.id, amount: 30000, creditRefund: 0, directRefunds: [{ stageId: s2, amountKopecks: 3_000_000 }], description: `G04b ${order}` })
    const doRefund = () => advance({ amount: 30000, directRefunds: [{ stageId: s2, amountKopecks: 3_000_000 }], idempotencyKey: key(`g04b-refund-${order}`), approvalId: req.id, description: `G04b ${order}` })
    const doOffset = () => financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 30000, idempotencyKey: key(`g04b-offset-${order}`) }, adminId)
    const { r1, r2 } = order === 'refund-first' ? await controlledPair(doRefund, doOffset) : await controlledPair(doOffset, doRefund)
    assert(r1.status === 'fulfilled' && r2.status === 'fulfilled', `G04b ${order}: both operations fulfilled (${r1.status}/${r2.status})`)
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })
    const cov = await projectPayments.getCoverage(p.id)
    const cr = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    const net = await root.$queryRawUnsafe<Array<{ net: bigint }>>(`SELECT COALESCE(SUM(CASE WHEN kind='RELEASE' THEN -"amountKopecks" ELSE "amountKopecks" END),0)::bigint AS net FROM "FinanceCreditMovement" WHERE "targetPaymentId"=$1 AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE')`, s2)
    assert(pp.receivedAmount.toString() === '10000' && cr.remainingKopecks === 0n && cr.status === 'CLOSED' && Number(net[0].net) === 3_000_000 && cov.received === 140000, `G04b ${order}: final received s2=10000, netApplied=30000, coverage140000, credit closed, no double spend`)
    assert(await root.projectPaymentRefund.count({ where: { projectId: p.id } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: credit.id, kind: 'OFFSET' } }) === 1, `G04b ${order}: one direct refund allocation and one OFFSET movement`)
    console.log(`C55CD_G04_REFUND_VS_OFFSET_${order.toUpperCase().replace('-', '_')}_CONTROLLED_LOCK_CONSISTENT_PASS`)
  }

  // Two controlled direct refunds (different approvals) on same stage: only one succeeds, no over-refund.
  {
    const p = await mkProject('two-refunds', '100000.00', [{ id: `${RUN}-two-refunds-s1`, amount: '100000.00' }]); const s1 = p.stageIds[0]
    await receipt(s1, 40000, 'two-refunds')
    const ra = await approvePlan({ projectId: p.id, amount: 30000, creditRefund: 0, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], description: 'two refunds A' })
    const rb = await approvePlan({ projectId: p.id, amount: 30000, creditRefund: 0, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], description: 'two refunds B' })
    const { r1, r2 } = await controlledPair(
      () => advance({ amount: 30000, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], idempotencyKey: key('two-r1'), approvalId: ra.id, description: 'two refunds A' }),
      () => advance({ amount: 30000, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], idempotencyKey: key('two-r2'), approvalId: rb.id, description: 'two refunds B' }),
    )
    const fulfilled = [r1, r2].filter(r => r.status === 'fulfilled').length, rejected = [r1, r2].filter(r => r.status === 'rejected').length
    assert(fulfilled === 1 && rejected === 1, `two controlled refunds: exactly one winner (${fulfilled}/${rejected})`)
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: s1 } })
    assert(pp.receivedAmount.toString() === '10000' && await root.projectPaymentRefund.count({ where: { projectId: p.id } }) === 1 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === 1 && await root.financeCredit.count({ where: { projectId: p.id } }) === 0, 'two controlled refunds: receivedAmount40000→10000, exactly one refund/allocation/no overdraw')
    assert(await root.financialCommand.count({ where: { projectId: p.id, status: 'IN_PROGRESS' } }) === 0, 'two controlled refunds: no IN_PROGRESS command leaked')
    console.log('C55CD_TWO_CONCURRENT_REFUNDS_CONTROLLED_U0_ONE_WINNER_NO_OVERDRAW_PASS')
  }

  // Concurrent use of the SAME approval with two different idempotency keys: only one success.
  {
    const p = await mkProject('same-approval', '100000.00', [{ id: `${RUN}-same-approval-s1`, amount: '100000.00' }]); const s1 = p.stageIds[0]
    await receipt(s1, 40000, 'same-approval')
    const req = await approvePlan({ projectId: p.id, amount: 30000, creditRefund: 0, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], description: 'same approval concurrency' })
    const { r1, r2 } = await controlledPair(
      () => advance({ amount: 30000, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], idempotencyKey: key('same-apr-a'), approvalId: req.id, description: 'same approval concurrency' }),
      () => advance({ amount: 30000, directRefunds: [{ stageId: s1, amountKopecks: 3_000_000 }], idempotencyKey: key('same-apr-b'), approvalId: req.id, description: 'same approval concurrency' }),
    )
    const fulfilled = [r1, r2].filter(r => r.status === 'fulfilled').length, rejected = [r1, r2].filter(r => r.status === 'rejected').length
    assert(fulfilled === 1 && rejected === 1, `same approval concurrent: exactly one winner (${fulfilled}/${rejected})`)
    const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: s1 } })
    assert(ap.status === 'consumed' && pp.receivedAmount.toString() === '10000' && await root.projectPaymentRefund.count({ where: { projectId: p.id } }) === 1 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === 1, 'same approval consumed once; one refund row/doc; receivedAmount40000→10000')
    assert(await root.financialCommand.count({ where: { projectId: p.id, status: 'IN_PROGRESS' } }) === 0, 'same approval concurrency: no IN_PROGRESS command leaked')
    console.log('C55CD_CONCURRENT_SAME_APPROVAL_ONE_SUCCESS_ONE_ROLLBACK_PASS')
  }

  console.log('FIN_C55CD_CONC PASS (G04 both orders + two refunds + same approval; controlled U0 gates)')
}
main().catch(e => { console.error('FIN_C55CD_CONC FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
