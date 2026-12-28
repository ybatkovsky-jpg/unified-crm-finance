/** FIN-C.5.5.4 remediation C554-R01..R04 — RT01..RT07 realPG fresh115 on top of D01–D05 rerun. */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { currentPaymentFingerprint } from '@/lib/db/payment-fingerprint'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55SR_RUN_ID || `c55sr-${Date.now()}`
const now = new Date()
const TODAY = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const REFUND_DESC = 'C55SR supplier refund remediation'
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55SR_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
async function waitUntil(fn: () => Promise<boolean>, timeoutMs: number, label: string) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) { if (await fn()) return; await sleep(40) }
  throw new Error(`C55SR_TIMEOUT: ${label}`)
}
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }
function shiftDate(dayIso: string, deltaDays: number) {
  const d = new Date(`${dayIso}T00:00:00.000Z`); d.setUTCDate(d.getUTCDate() + deltaDays)
  return d.toISOString().slice(0, 10)
}

async function mkProject(tag: string) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55SR ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55SR-${RUN}-${tag}`.slice(0, 120), contactId, title: id, amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55SR-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  return { id }
}
let supplierId = ''
async function mkAdvance(projectId: string, amount: number, tag: string) {
  const req = await requestSupplierAdvanceApproval({ projectId, counterpartyId: supplierId, amount, description: `C55SR advance ${tag}` }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return financeSupplierCredits.createAdvance({ projectId, counterpartyId: supplierId, amount, idempotencyKey: key(`adv-${tag}`), approvalId: req.id, description: `C55SR advance ${tag}` }, adminId)
}
async function mkApprovedInvoice(projectId: string, total: string, tag: string) {
  const invoiceId = `${RUN}-${tag}-invoice`
  await root.invoice.create({ data: { id: invoiceId, number: `C55SR-${RUN}-${tag}`.slice(0, 120), projectId, supplierId, totalAmount: total, status: 'approved', updatedAt: now } })
  const row = await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
  await root.approvalRequest.create({ data: { id: `${invoiceId}-approval`, type: 'payment', entityId: invoiceId, status: 'approved', amount: total, paymentFingerprint: await currentPaymentFingerprint(root as any, row), requestedBy: adminId, decidedBy: adminId, decidedAt: now } })
  return invoiceId
}
function refundCall(creditId: string, amount: number, idemKey: string, date = TODAY) {
  return financeSupplierCredits.refundSupplierCredit(creditId, { amount, idempotencyKey: idemKey, date, description: REFUND_DESC }, adminId)
}
function refundCmdKey(creditId: string, idemKey: string) { return `supplier-refund:${creditId}:${idemKey}` }

async function u0Race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
  const gate = new PrismaClient()
  let acquiredResolve!: () => void; const acquired = new Promise<void>(r => { acquiredResolve = r })
  let releaseResolve!: () => void; const held = new Promise<void>(r => { releaseResolve = r })
  const gateTx = gate.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
    acquiredResolve(); await held
  }, { timeout: 30000, maxWait: 10000 })
  gateTx.catch(() => undefined)
  await Promise.race([acquired, sleep(5000).then(() => { throw new Error('C55SR_TIMEOUT: U0 gate not acquired') })])
  const waiters = async () => (await root.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE l.locktype='advisory' AND NOT l.granted AND a.datname=current_database()`))[0]?.n ?? 0
  await waitUntil(async () => (await waiters()) === 0, 3000, 'no waiters at start')
  let p1: Promise<any> | null = null, p2: Promise<any> | null = null
  try {
    p1 = Promise.resolve().then(first).then(v => ({ fulfilled: true as const, value: v }), e => ({ fulfilled: false as const, reason: e }))
    await waitUntil(async () => (await waiters()) === 1, 8000, 'first operation queued at U0')
    p2 = Promise.resolve().then(second).then(v => ({ fulfilled: true as const, value: v }), e => ({ fulfilled: false as const, reason: e }))
    await waitUntil(async () => (await waiters()) === 2, 8000, 'second operation queued at U0')
    releaseResolve()
    return await Promise.all([p1, p2]) as [{ fulfilled: boolean; value?: any; reason?: unknown }, { fulfilled: boolean; value?: any; reason?: unknown }]
  } finally {
    releaseResolve(); await Promise.allSettled([p1, p2]); await gateTx.catch(() => undefined); await gate.$disconnect().catch(() => undefined)
  }
}

async function raceTwoRefunds(order: 'A' | 'B') {
  const tag = `rt01${order}`
  const p = await mkProject(tag); const adv = await mkAdvance(p.id, 40000, tag)
  const k1 = key(`${tag}-refund-one`), k2 = key(`${tag}-refund-two`)
  const [r1, r2] = await u0Race(() => refundCall(adv.creditId, 30000, k1), () => refundCall(adv.creditId, 30000, k2))
  assert(r1.fulfilled === true && r2.fulfilled === false, `${tag}: first queued refund must win, second rejected (got ${r1.fulfilled}/${r2.fulfilled}; ${errText((r2 as any).reason)})`)
  assert(errText((r2 as any).reason).length > 0, `${tag}: loser has a controlled rejection`)
  const c = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  assert(c.remainingKopecks === 1_000_000n && c.status === 'PARTIAL', `${tag}: remaining 10000 PARTIAL`)
  assert(await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 1 && await root.financeCashDocument.count({ where: { projectId: p.id, kind: 'SUPPLIER_REFUND' } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'REFUND' } }) === 1, `${tag}: exactly one refund tx/doc/movement`)
  assert(await root.financialCommand.count({ where: { projectId: p.id, commandType: 'SUPPLIER_REFUND' } }) === 1 && (await root.financialCommand.findUnique({ where: { idempotencyKey: refundCmdKey(adv.creditId, k1) } })) !== null && (await root.financialCommand.findUnique({ where: { idempotencyKey: refundCmdKey(adv.creditId, k2) } })) === null, `${tag}: winner has command POSTED, loser has no command (no partial rows)`)
  console.log(`C55SR_RT01${order}_CONCURRENT_TWO_REFUNDS_FIRST_QUEUED_WINS_SECOND_REJECTED_REMAIN10K_PASS`)
}

async function raceRefundOffset(order: 'A' | 'B') {
  const tag = `rt02${order}`
  const p = await mkProject(tag); const adv = await mkAdvance(p.id, 40000, tag); const invoiceId = await mkApprovedInvoice(p.id, '40000.00', tag)
  const rk = key(`${tag}-refund`), ok = key(`${tag}-offset`)
  const refundOp = () => refundCall(adv.creditId, 30000, rk)
  const offsetOp = () => financeSupplierCredits.offsetSupplierCreditToInvoice(adv.creditId, { invoiceId, amount: 30000, idempotencyKey: ok, description: `C55SR ${tag} offset` }, adminId)
  // Order A: refund first in U0 FIFO; Order B: OFFSET first. Both are queued behind a U0 gate.
  const [r1, r2] = order === 'A' ? await u0Race(refundOp, offsetOp) : await u0Race(offsetOp, refundOp)
  const refundRes = order === 'A' ? r1 : r2, offsetRes = order === 'A' ? r2 : r1
  const winnerRes = order === 'A' ? refundRes : offsetRes
  const loserRes = order === 'A' ? offsetRes : refundRes
  assert(winnerRes.fulfilled === true && loserRes.fulfilled === false, `${tag}: first queued (${order === 'A' ? 'refund' : 'offset'}) must win and second must be rejected (${winnerRes.fulfilled}/${loserRes.fulfilled}; ${errText((loserRes as any).reason)})`)
  const c = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  assert(c.remainingKopecks === 1_000_000n && c.status === 'PARTIAL', `${tag}: remaining 10000 PARTIAL after one operation`)
  const inv = await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
  assert(inv.paidAt === null && inv.totalAmount.toString() === '40000', `${tag}: invoice state with one 30000 offset/refund stays unpaid total40000`)
  if (order === 'A') {
    assert(await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 1 && await root.financeCashDocument.count({ where: { projectId: p.id, kind: 'SUPPLIER_REFUND' } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'REFUND' } }) === 1, `${tag}: refund winner has exactly one refund tx/doc/movement`)
    assert(await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'OFFSET' } }) === 0 && await root.financialCommand.count({ where: { projectId: p.id, commandType: 'FINANCE_CREDIT_OFFSET' } }) === 0, `${tag}: loser OFFSET has no movement/command/partial rows`)
    assert(await root.financialCommand.count({ where: { projectId: p.id, commandType: 'SUPPLIER_REFUND' } }) === 1, `${tag}: one SUPPLIER_REFUND command`)
  } else {
    assert(await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 0 && await root.financeCashDocument.count({ where: { projectId: p.id, kind: 'SUPPLIER_REFUND' } }) === 0 && await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'REFUND' } }) === 0, `${tag}: loser refund has no tx/doc/movement`)
    assert(await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'OFFSET' } }) === 1 && await root.financialCommand.count({ where: { projectId: p.id, commandType: 'FINANCE_CREDIT_OFFSET' } }) === 1 && await root.financialCommand.count({ where: { projectId: p.id, commandType: 'SUPPLIER_REFUND' } }) === 0, `${tag}: OFFSET winner has one movement/command; no SUPPLIER_REFUND command`)
    assert((await root.financialCommand.findUnique({ where: { idempotencyKey: refundCmdKey(adv.creditId, rk) } })) === null, `${tag}: loser refund claim rolled back entirely`)
  }
  console.log(`C55SR_RT02${order}_CONCURRENT_REFUND_VS_OFFSET_FIRST_QUEUED_${order === 'A' ? 'REFUND' : 'OFFSET'}_WINS_REMAIN10K_PASS`)
}

async function main() {
  console.log(`FIN_C55SR START ${RUN} today=${TODAY}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55SR ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55SR ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C55SR expense', type: 'expense', isActive: true, order: 0, updatedAt: now } })
  supplierId = `${RUN}-supplier`
  await root.counterparty.create({ data: { id: supplierId, name: 'C55SR supplier', type: 'supplier', updatedAt: now } })
  const dedicated = await root.category.findFirstOrThrow({ where: { name: 'Возврат от поставщика', type: 'income', isActive: true } })

  // RT01A/B — two controlled orders for two concurrent refunds of 30000 against remaining 40000.
  console.log('C55SR_RT01A_START'); await raceTwoRefunds('A')
  console.log('C55SR_RT01B_START'); await raceTwoRefunds('B')

  // RT02A/B — two controlled orders for refund 30000 vs OFFSET 30000 against remaining 40000.
  console.log('C55SR_RT02A_START'); await raceRefundOffset('A')
  console.log('C55SR_RT02B_START'); await raceRefundOffset('B')

  // RT03 — future date and nonexistent calendar date are rejected strictly (no normalization); no rows.
  {
    const p = await mkProject('rt03'); const adv = await mkAdvance(p.id, 20000, 'rt03'); const before = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
    const tomorrow = shiftDate(TODAY, 1), feb30 = '2026-02-30', badMonth = '2026-13-01'
    let err = await caught(() => refundCall(adv.creditId, 1000, key('rt03-future'), tomorrow))
    assert(err.includes('будущ') && await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } }).then(c => c.remainingKopecks === before.remainingKopecks), `RT03 future date rejected (${err})`)
    err = await caught(() => refundCall(adv.creditId, 1000, key('rt03-feb30'), feb30))
    assert(err.includes('фактического поступления') && await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 0, `RT03 nonexistent 2026-02-30 rejected without normalization (${err})`)
    err = await caught(() => refundCall(adv.creditId, 1000, key('rt03-badmonth'), badMonth))
    assert(err.length > 0 && await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 0, 'RT03 invalid month rejected')
    err = await caught(() => refundCall(adv.creditId, 1000, key('rt03-datetime'), `${TODAY}T12:00:00.000Z`))
    assert(err.length > 0, 'RT03 non-calendar datetime format is not accepted as business date')
    assert(await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } }).then(c => c.remainingKopecks === before.remainingKopecks) && await root.financeCashDocument.count({ where: { projectId: p.id, kind: 'SUPPLIER_REFUND' } }) === 0, 'RT03 invalid dates created no rows')
    console.log('C55SR_RT03_FUTURE_NONEXISTENT_DATE_REJECTED_STRICT_CALENDAR_NO_NORMALIZATION_PASS')
  }

  // RT04 — UTC+10 day/month boundary: explicit business date at month end is stored with that date and its month period.
  {
    const p = await mkProject('rt04'); const adv = await mkAdvance(p.id, 20000, 'rt04')
    const [y, m] = TODAY.split('-').map(Number)
    const prevMonthEnd = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10) // last day of previous month
    const prevPeriod = prevMonthEnd.slice(0, 7), prevIso = `${prevMonthEnd}T00:00:00.000Z`
    const res = await refundCall(adv.creditId, 5000, key('rt04'), prevMonthEnd)
    const tx = await root.transaction.findUniqueOrThrow({ where: { id: res.transactionId } })
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: tx.id } })
    const mv = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: res.movementId } })
    assert(res.date === prevIso && tx.date.toISOString() === prevIso && doc.businessDate.toISOString().slice(0, 10) === prevMonthEnd && doc.periodKey === prevPeriod && mv.businessDate.toISOString().slice(0, 10) === prevMonthEnd && mv.periodKey === prevPeriod, `RT04 month-boundary date ${prevMonthEnd} -> period ${prevPeriod} via Vladivostok guard (got ${res.date}/${doc.businessDate.toISOString()}/${doc.periodKey})`)
    assert(await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } }).then(c => c.remainingKopecks === 1_500_000n), 'RT04 prior-month boundary refund posted and reduced credit')
    console.log(`C55SR_RT04_UTC10_MONTH_BOUNDARY_BUSINESS_DATE_PERIOD_PASS date=${prevMonthEnd} period=${prevPeriod}`)

    // RT04b — historical date falling into a CLOSED period (previous month) must roll back completely.
    const pClosed = await mkProject('rt04-closed'); const advClosed = await mkAdvance(pClosed.id, 20000, 'rt04-closed')
    const closedHist = await periodCloses.close({ period: prevPeriod, note: 'C55SR RT04 historical period closed' }, adminId)
    const errClosed = await caught(() => refundCall(advClosed.creditId, 1000, key('rt04-closed-hist'), prevMonthEnd))
    assert(errClosed.length > 0, `RT04b historical date ${prevMonthEnd} in closed period ${prevPeriod} rejected (${errClosed.slice(0, 120)})`)
    assert(await root.financeCredit.findUniqueOrThrow({ where: { id: advClosed.creditId } }).then(c => c.remainingKopecks === 2_000_000n) && await root.transaction.count({ where: { projectId: pClosed.id, source: 'supplier_refund' } }) === 0 && await root.financeCashDocument.count({ where: { projectId: pClosed.id, kind: 'SUPPLIER_REFUND' } }) === 0, 'RT04b closed historical period rollback: credit unchanged, no refund rows')
    await periodCloses.reopen(closedHist.period.id, { reason: 'C55SR RT04 reopen historical period' }, adminId)
    const okClosed = await refundCall(advClosed.creditId, 1000, key('rt04-closed-hist-reopened'), prevMonthEnd)
    assert(okClosed.replay === false && okClosed.creditRemainingKopecks === '1900000', 'RT04b after reopening historical period the same date posts')
    console.log('C55SR_RT04B_HISTORICAL_DATE_CLOSED_PERIOD_ROLLBACK_REOPEN_PASS')
  }

  // RT05 — direct DML with substituted resultJson.date must be denied by deferred guard (NULL-safe Transaction.date comparison).
  {
    const p = await mkProject('rt05'); const adv = await mkAdvance(p.id, 20000, 'rt05')
    let err = ''
    try { await forgeSupplierRefundWrongDate({ projectId: p.id, creditId: adv.creditId, creditCounterpartyId: supplierId, sourceCashDocumentId: (await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })).sourceCashDocumentId, amountKopecks: 1_000_000, categoryId: dedicated.id }) } catch (e) { err = errText(e) }
    assert(err.includes('SUPPLIER_REFUND_RESULT_MISMATCH'), `RT05 forged resultJson.date denied (got ${err.slice(0, 220)})`)
    const c = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
    assert(c.remainingKopecks === 2_000_000n && c.status === 'OPEN' && await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 0 && await root.financeCashDocument.count({ where: { projectId: p.id, kind: 'SUPPLIER_REFUND' } }) === 0, 'RT05 forged transaction rolled back entirely')
    console.log('C55SR_RT05_DIRECT_DML_WRONG_RESULT_DATE_DENIED_PASS')
  }

  // RT06 — full remaining refund closes advance; new-key refund denied; replay initial command returns saved result; OFFSET/source unchanged.
  {
    const p = await mkProject('rt06'); const adv = await mkAdvance(p.id, 50000, 'rt06'); const invoiceId = await mkApprovedInvoice(p.id, '50000.00', 'rt06')
    await financeSupplierCredits.offsetSupplierCreditToInvoice(adv.creditId, { invoiceId, amount: 10000, idempotencyKey: key('rt06-offset'), description: 'C55SR rt06 offset' }, adminId)
    let c = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
    assert(c.remainingKopecks === 4_000_000n && c.status === 'PARTIAL', 'RT06 before full refund: remaining 40000 after offset10000')
    const advDocBefore = await root.financeCashDocument.findUniqueOrThrow({ where: { id: c.sourceCashDocumentId } })
    const advTxBefore = await root.transaction.findUniqueOrThrow({ where: { id: advDocBefore.transactionId } })
    const k = key('rt06-full')
    const res = await refundCall(adv.creditId, 40000, k)
    c = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
    assert(res.replay === false && res.creditRemainingKopecks === '0' && c.remainingKopecks === 0n && c.status === 'CLOSED', 'RT06 full remaining refund -> remaining0 CLOSED')
    assert(await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'OFFSET' } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'REFUND' } }) === 1, 'RT06 one historical OFFSET + one REFUND movement')
    const advDocAfter = await root.financeCashDocument.findUniqueOrThrow({ where: { id: c.sourceCashDocumentId } }); const advTxAfter = await root.transaction.findUniqueOrThrow({ where: { id: advDocBefore.transactionId } })
    assert(advDocAfter.amountKopecks === advDocBefore.amountKopecks && advDocAfter.kind === 'SUPPLIER_ADVANCE' && advTxAfter.amount.toString() === advTxBefore.amount.toString() && advTxAfter.source === 'supplier_advance' && advTxAfter.status === 'confirmed', 'RT06 original advance Transaction/doc unchanged')
    const replay = await refundCall(adv.creditId, 40000, k)
    assert(replay.replay === true && replay.transactionId === res.transactionId && replay.movementId === res.movementId && replay.creditRemainingKopecks === '0', 'RT06 replay of full refund returns saved result')
    assert(await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'REFUND' } }) === 1, 'RT06 replay created no new rows')
    const err = await caught(() => refundCall(adv.creditId, 1, key('rt06-newkey')))
    assert(err.length > 0, 'RT06 new-key refund on CLOSED advance rejected')
    const cAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
    assert(cAfter.remainingKopecks === 0n && cAfter.status === 'CLOSED' && await root.transaction.count({ where: { projectId: p.id, source: 'supplier_refund' } }) === 1, 'RT06 closed credit remains closed after rejected new-key attempt, no partial rows')
    const inv = await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
    assert(inv.paidAt === null && await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'OFFSET' } }) === 1, 'RT06 invoice/historical OFFSET unchanged by full refund')
    console.log('C55SR_RT06_FULL_REMAINING_REFUND_CLOSED_REPLAY_NEW_KEY_DENIED_HISTORY_PRESERVED_PASS')
  }

  console.log('FIN_C55SR_DB PASS')
}

async function forgeSupplierRefundWrongDate(o: { projectId: string; creditId: string; creditCounterpartyId: string; sourceCashDocumentId: string; amountKopecks: number; categoryId: string }) {
  const period = vladivostokBusinessPeriod(new Date(`${TODAY}T00:00:00.000Z`))
  const txDate = new Date(`${TODAY}T00:00:00.000Z`)
  const commandKey = `supplier-refund-forge:${o.creditId}:${key('forge-date')}`, txId = randomUUID(), docId = randomUUID(), mvId = randomUUID()
  await root.$transaction(async tx => {
    const credit = await tx.financeCredit.findUniqueOrThrow({ where: { id: o.creditId } })
    await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'SUPPLIER_REFUND', actorId: adminId, scopeKind: 'PROJECT', scopeId: o.projectId, projectId: o.projectId, requestHash: 'f'.repeat(64) } })
    await tx.transaction.create({ data: { id: txId, projectId: o.projectId, counterpartyId: o.creditCounterpartyId, categoryId: o.categoryId, createdBy: adminId, date: txDate, amount: o.amountKopecks / 100, type: 'income', status: 'confirmed', source: 'supplier_refund', externalId: commandKey, description: 'C55SR forged date refund', updatedAt: txDate } })
    await tx.financeCashDocument.create({ data: { id: docId, transactionId: txId, kind: 'SUPPLIER_REFUND', projectId: o.projectId, counterpartyId: o.creditCounterpartyId, amountKopecks: BigInt(o.amountKopecks), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: adminId } })
    await tx.financeCreditMovement.create({ data: { id: mvId, creditId: o.creditId, kind: 'REFUND', amountKopecks: BigInt(o.amountKopecks), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: adminId } })
    const rem = credit.remainingKopecks - BigInt(o.amountKopecks)
    await tx.financeCredit.update({ where: { id: o.creditId }, data: { remainingKopecks: rem, status: rem === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: txDate } })
    const result: any = { transactionId: txId, cashDocumentId: docId, movementId: mvId, creditId: o.creditId, amountKopecks: o.amountKopecks, creditRemainingKopecks: rem.toString(), sourceCashDocumentId: o.sourceCashDocumentId, date: '2026-01-01T00:00:00.000Z' }
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: txDate, resultKind: 'SUPPLIER_REFUND', resultId: mvId, resultJson: result } })
  }, { timeout: 20000 })
}

main().catch(e => { console.error('FIN_C55SR_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
