/** FIN-C.5.5.4 supplier unused-advance refund — real PostgreSQL matrix D01–D05 + binding/DB guards. */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { financeSupplierCredits, SUPPLIER_REFUND_CATEGORY_NAME } from '@/lib/db/finance-supplier-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { debts } from '@/lib/db/debts'
import { currentPaymentFingerprint } from '@/lib/db/payment-fingerprint'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55S_RUN_ID || `c55s-${Date.now()}`
const now = new Date()
const TODAY = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`, accountantId = `${RUN}-accountant`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55S_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }
const REFUND_DESC = 'C55S supplier refund'

async function mkProject(tag: string, withStage = false) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55S ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55S-${RUN}-${tag}`.slice(0, 120), contactId, title: id, amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55S-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  let stageId = ''
  if (withStage) {
    stageId = `${id}-stage`
    await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  }
  return { id, stageId }
}
async function mkAdvance(projectId: string, supplierId: string, amount: number, tag: string) {
  const req = await requestSupplierAdvanceApproval({ projectId, counterpartyId: supplierId, amount, description: `C55S advance ${tag}` }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return financeSupplierCredits.createAdvance({ projectId, counterpartyId: supplierId, amount, idempotencyKey: key(`adv-${tag}`), approvalId: req.id, description: `C55S advance ${tag}` }, adminId)
}
async function refund(creditId: string, amount: number, tag: string, date: string = TODAY, description = REFUND_DESC, actorId = adminId) {
  return financeSupplierCredits.refundSupplierCredit(creditId, { amount, idempotencyKey: key(tag), date, description }, actorId)
}
async function pnlCount(projectId: string) {
  return { rev: await root.revenueRecognition.count({ where: { projectId } }), cost: await root.costEvent.count({ where: { projectId } }), costRec: await root.costRecognition.count({ where: { projectId } }) }
}

async function main() {
  console.log(`FIN_C55S START ${RUN}`)
  for (const r of ['admin', 'director', 'accountant']) await root.role.create({ data: { id: `${RUN}-role-${r}`, code: r, name: `C55S ${r}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director'], [accountantId, 'accountant']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55S ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C55S income', type: 'income', isActive: true, order: 0, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C55S expense', type: 'expense', isActive: true, order: 0, updatedAt: now } })
  const supplierId = `${RUN}-supplier`
  await root.counterparty.create({ data: { id: supplierId, name: 'C55S supplier', type: 'supplier', updatedAt: now } })
  const dedicated = await root.category.findFirstOrThrow({ where: { name: SUPPLIER_REFUND_CATEGORY_NAME, type: 'income', isActive: true } })
  console.log(`C55S_DEDICATED_CATEGORY_PRESENT id=${dedicated.id}`)

  // Control scenario fixture: advance 100000 -> invoice offset 60000 -> remaining 40000 -> refund 30000 -> remaining 10000.
  const p = await mkProject('control')
  const adv = await mkAdvance(p.id, supplierId, 100000, 'control')
  const invoiceId = `${RUN}-invoice`
  await root.invoice.create({ data: { id: invoiceId, number: `C55S-INV-${RUN}`, projectId: p.id, supplierId, totalAmount: '100000.00', status: 'approved', updatedAt: now } })
  const invoiceRow = await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
  await root.approvalRequest.create({ data: { id: `${RUN}-invoice-approval`, type: 'payment', entityId: invoiceId, status: 'approved', amount: '100000.00', paymentFingerprint: await currentPaymentFingerprint(root as any, invoiceRow), requestedBy: adminId, decidedBy: adminId, decidedAt: now } })
  const planId = `${RUN}-plan`
  await root.cashFlowPayment.create({ data: { id: planId, date: now, amount: '100000.00', type: 'expense', counterpartyId: supplierId, projectId: p.id, invoiceId, description: 'C55S payoff plan', status: 'planned', updatedAt: now } })
  await financeSupplierCredits.offsetSupplierCreditToInvoice(adv.creditId, { invoiceId, amount: 60000, idempotencyKey: key('offset-60k'), description: 'C55S invoice offset' }, adminId)
  let ctrlCredit = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  assert(ctrlCredit.remainingKopecks === 4_000_000n && ctrlCredit.status === 'PARTIAL', 'control fixture: credit remaining 40000 after offset 60000')
  const ctrlBefore = { remaining: ctrlCredit.remainingKopecks, plan: await root.cashFlowPayment.findUniqueOrThrow({ where: { id: planId } }), inv: await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } }), pnl: await pnlCount(p.id) }
  assert(ctrlBefore.plan.amount.toString() === '40000' && ctrlBefore.inv.paidAt === null && ctrlBefore.pnl.rev === 0 && ctrlBefore.pnl.cost === 0, 'control before: plan 40000, invoice not paid, no P&L')

  // Missing dedicated category must refuse clearly and rollback before any successful supplier refund has referenced it.
  {
    const before = { rem: ctrlCredit.remainingKopecks, tx: await root.transaction.count({ where: { projectId: p.id } }), docs: await root.financeCashDocument.count({ where: { projectId: p.id } }), mv: await root.financeCreditMovement.count({ where: { creditId: adv.creditId } }), plan: await root.cashFlowPayment.findUniqueOrThrow({ where: { id: planId } }) }
    await root.category.update({ where: { id: dedicated.id }, data: { isActive: false, updatedAt: now } })
    const err = await caught(() => refund(adv.creditId, 30000, 'nocat'))
    assert(err.includes('Возврат от поставщика'), `missing category: clear ConflictError expected (got ${err})`)
    const after = { rem: (await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })).remainingKopecks, tx: await root.transaction.count({ where: { projectId: p.id } }), docs: await root.financeCashDocument.count({ where: { projectId: p.id } }), mv: await root.financeCreditMovement.count({ where: { creditId: adv.creditId } }), plan: await root.cashFlowPayment.findUniqueOrThrow({ where: { id: planId } }) }
    assert(after.rem === before.rem && after.tx === before.tx && after.docs === before.docs && after.mv === before.mv && after.plan.amount.toString() === before.plan.amount.toString(), 'missing category: full rollback, no rows changed')
    await root.category.update({ where: { id: dedicated.id }, data: { isActive: true, updatedAt: now } })
    console.log('C55S_D02_MISSING_SUPPLIER_REFUND_CATEGORY_REFUSED_FULL_ROLLBACK_PASS')
  }

  // Control refund 30000.
  const controlKey = key('control-refund')
  const dateIso = `${TODAY}T00:00:00.000Z`
  const res = await financeSupplierCredits.refundSupplierCredit(adv.creditId, { amount: 30000, idempotencyKey: controlKey, date: TODAY, description: REFUND_DESC }, adminId)
  assert(res.replay === false && res.creditRemainingKopecks === '1000000' && res.date === dateIso, 'control refund result remaining10000 + date echoed')
  const txIn = await root.transaction.findUniqueOrThrow({ where: { id: res.transactionId } })
  const docIn = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: res.transactionId } })
  const mvIn = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: res.movementId } })
  const cmdIn = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: txIn.externalId! } })
  ctrlCredit = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  assert(txIn.type === 'income' && txIn.source === 'supplier_refund' && txIn.status === 'confirmed' && txIn.deletedAt === null && Number(txIn.amount) === 30000 && txIn.projectId === p.id && txIn.counterpartyId === supplierId && txIn.invoiceId === null && txIn.categoryId === dedicated.id && txIn.date.toISOString() === dateIso, 'D01 income Transaction supplier_refund 30000, actual date, dedicated category, no invoice')
  assert(docIn.kind === 'SUPPLIER_REFUND' && docIn.amountKopecks === 3_000_000n && docIn.projectId === p.id && docIn.counterpartyId === supplierId && docIn.commandKey === txIn.externalId && docIn.businessDate.toISOString().slice(0, 10) === vladistokDate(now), 'D01 SUPPLIER_REFUND doc exact+period')
  assert(mvIn.kind === 'REFUND' && mvIn.amountKopecks === 3_000_000n && mvIn.cashDocumentId === docIn.id && mvIn.creditId === adv.creditId && mvIn.targetType === null && mvIn.targetInvoiceId === null && mvIn.targetPaymentId === null && mvIn.commandKey === txIn.externalId && mvIn.businessDate.toISOString().slice(0, 10) === vladistokDate(now), 'D01 REFUND movement exact no target')
  assert(ctrlCredit.remainingKopecks === 1_000_000n && ctrlCredit.status === 'PARTIAL' && ctrlCredit.originalKopecks === 10_000_000n, 'D01 credit remaining 10000 PARTIAL')
  assert(cmdIn.commandType === 'SUPPLIER_REFUND' && cmdIn.status === 'POSTED' && cmdIn.resultKind === 'SUPPLIER_REFUND' && cmdIn.resultId === mvIn.id && (cmdIn.resultJson as any).movementId === mvIn.id && (cmdIn.resultJson as any).transactionId === txIn.id && (cmdIn.resultJson as any).cashDocumentId === docIn.id && (cmdIn.resultJson as any).creditId === adv.creditId && (cmdIn.resultJson as any).creditRemainingKopecks === '1000000', 'D01 FinancialCommand SUPPLIER_REFUND POSTED linked to real rows')
  // offsets/invoice/plan untouched; no P&L / no double income
  const offsetsSum = await root.financeCreditMovement.aggregate({ where: { creditId: adv.creditId, kind: 'OFFSET' }, _sum: { amountKopecks: true } })
  const planAfter = await root.cashFlowPayment.findUniqueOrThrow({ where: { id: planId } })
  const invAfter = await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
  const pnlAfter = await pnlCount(p.id)
  assert(offsetsSum._sum.amountKopecks === 6_000_000n && planAfter.amount.toString() === '40000' && planAfter.status === 'planned' && invAfter.paidAt === null && invAfter.totalAmount.toString() === '100000', 'D03/D05 offset60000, invoice paidAt null, plan40000 unchanged by refund')
  assert(pnlAfter.rev === 0 && pnlAfter.cost === 0 && pnlAfter.costRec === 0, 'D05 refund creates no revenue/cost recognition')
  const advanceExpense = await root.transaction.aggregate({ where: { projectId: p.id, source: 'supplier_advance', type: 'expense', status: 'confirmed', deletedAt: null }, _sum: { amount: true } })
  const refundIncome = await root.transaction.aggregate({ where: { projectId: p.id, source: 'supplier_refund', type: 'income', status: 'confirmed', deletedAt: null }, _sum: { amount: true } })
  assert(Number(advanceExpense._sum.amount) === 100000 && Number(refundIncome._sum.amount) === 30000 && Math.round((Number(advanceExpense._sum.amount) - Number(refundIncome._sum.amount)) * 100) === 7_000_000, 'D05 paid100000 − refunded30000 = net cash expense70000')
  const summary = await debts.getSummary(adminId, false), payable = summary.payables.find((x: any) => x.refId === invoiceId)
  assert(!!payable && payable.amount === 40000 && !summary.invoicePaymentMismatches.some((m: any) => m.refId === invoiceId), 'D05 supplier invoice debt remains 40000 after refund (no change)')
  console.log('C55S_D01_CONTROL_ADVANCE100_OFFSET60_REFUND30_REMAIN10_NET70_PASS')
  console.log('C55S_D03_D05_INVOICE_OFFSET_PLAN_DEBT_UNCHANGED_NO_REVENUE_COST_PASS')

  // D01-partial on a fresh advance (no invoice): 50000 -> refund 20000 -> remaining 30000, no P&L.
  {
    const q = await mkProject('d01-partial'); const a = await mkAdvance(q.id, supplierId, 50000, 'd01-partial')
    const pnlBefore = await pnlCount(q.id)
    const out = await refund(a.creditId, 20000, 'd01')
    const c = await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })
    const t = await root.transaction.findUniqueOrThrow({ where: { id: out.transactionId } })
    const d = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: out.transactionId } })
    const m = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: out.movementId } })
    assert(c.remainingKopecks === 3_000_000n && c.status === 'PARTIAL' && t.source === 'supplier_refund' && t.type === 'income' && Number(t.amount) === 20000 && d.kind === 'SUPPLIER_REFUND' && d.amountKopecks === 2_000_000n && m.kind === 'REFUND' && m.amountKopecks === 2_000_000n, 'D01 partial refund 20000 of 50000 -> remaining30000, one income/doc/movement')
    const pnlAfter = await pnlCount(q.id)
    assert(same(pnlBefore, pnlAfter), 'D01 partial refund leaves revenue/cost unchanged (all zero)')
    // original advance cash doc/transaction unchanged
    const srcDoc = await root.financeCashDocument.findUniqueOrThrow({ where: { id: c.sourceCashDocumentId } })
    const srcTx = await root.transaction.findUniqueOrThrow({ where: { id: srcDoc.transactionId } })
    assert(srcDoc.kind === 'SUPPLIER_ADVANCE' && srcDoc.amountKopecks === 5_000_000n && srcTx.source === 'supplier_advance' && srcTx.type === 'expense' && Number(srcTx.amount) === 50000, 'D01 original advance doc/transaction preserved')
    console.log('C55S_D01_PARTIAL_REFUND_ORIGINAL_DOCS_PRESERVED_PASS')
  }

  // D02 negatives: over-refund, wrong kind, invalid amounts/dates, wrong project scope, deleted supplier.
  {
    const q = await mkProject('d02'); const a = await mkAdvance(q.id, supplierId, 20000, 'd02')
    let creditNow = await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })
    const beforeRows = await root.financeCashDocument.count({ where: { projectId: q.id } })
    let err = await caught(() => refund(a.creditId, 20001, 'd02-over'))
    assert(err.length > 0 && (await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })).remainingKopecks === creditNow.remainingKopecks && await root.financeCashDocument.count({ where: { projectId: q.id } }) === beforeRows, 'D02 over-refund denied, no rows')
    for (const bad of [0, -10, 0.001, Number.NaN]) assert((await caught(() => refund(a.creditId, bad as number, 'd02-bad'))).length > 0, `D02 invalid amount ${bad} denied`)
    err = await caught(() => refund(a.creditId, 100, 'd02-nodate', ''))
    assert(err.length > 0 && err.includes('фактического поступления'), 'D02 missing actual receipt date denied')
    err = await caught(() => refund(a.creditId, 100, 'd02-baddate', 'not-a-date'))
    assert(err.length > 0 && err.includes('фактического поступления'), 'D02 invalid actual receipt date denied')
    // wrong kind: client overpayment credit cannot be supplier refund
    const cp = await mkProject('d02-client', true)
    await projectPayments.recordPayment(cp.stageId, { amount: 120000, paymentMethod: 'bank', idempotencyKey: key('d02-client-receipt'), description: 'C55S client receipt' }, adminId)
    const clientCredit = await root.financeCredit.findFirstOrThrow({ where: { projectId: cp.id, kind: 'CLIENT_OVERPAYMENT' } })
    err = await caught(() => refund(clientCredit.id, 1000, 'd02-wrongkind'))
    assert(err.length > 0 && (await root.financeCredit.findUniqueOrThrow({ where: { id: clientCredit.id } })).remainingKopecks === 2_000_000n, 'D02 CLIENT_OVERPAYMENT credit cannot be supplier refund')
    // wrong project / wrong supplier context must match the credit's own immutable scope
    err = await caught(() => financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 100, idempotencyKey: key('d02-wrongproject'), date: TODAY, description: REFUND_DESC, projectId: `${RUN}-other-project` }, adminId))
    assert(err.includes('другому проекту') && (await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })).remainingKopecks === creditNow.remainingKopecks, 'D02 wrong project context denied')
    err = await caught(() => financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 100, idempotencyKey: key('d02-wrongsupplier'), date: TODAY, description: REFUND_DESC, projectId: q.id, counterpartyId: `${RUN}-other-supplier` }, adminId))
    assert(err.includes('другому поставщику') && (await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })).remainingKopecks === creditNow.remainingKopecks, 'D02 wrong supplier context denied')
    // wrong/deleted supplier
    const s2 = `${RUN}-supplier2`; await root.counterparty.create({ data: { id: s2, name: 'C55S supplier2', type: 'supplier', updatedAt: now } })
    const q2 = await mkProject('d02-supplier2'); const a2 = await mkAdvance(q2.id, s2, 5000, 'd02-s2')
    await root.counterparty.update({ where: { id: s2 }, data: { deletedAt: now, updatedAt: now } })
    err = await caught(() => refund(a2.creditId, 1000, 'd02-deletedsupplier'))
    assert(err.length > 0 && err.includes('Поставщик'), 'D02 deleted/wrong supplier denied')
    console.log('C55S_D02_OVER_REFUND_INVALID_AMOUNTS_DATES_WRONG_KIND_SCOPE_SUPPLIER_DENIED_PASS')
  }

  // D02-forge — direct DML bypassing the service is rejected by deferred supplier-refund guard; whole tx rolls back.
  {
    const cases: Array<{ label: string; wrongMovement?: boolean; wrongAmount?: boolean; wrongCategory?: boolean; wrongSource?: boolean; marker: string }> = [
      { label: 'movement-id', wrongMovement: true, marker: 'C55S_D02_DIRECT_DML_WRONG_MOVEMENT_RESULT_DENIED_PASS' },
      { label: 'amount', wrongAmount: true, marker: 'C55S_D02_DIRECT_DML_WRONG_AMOUNT_RESULT_DENIED_PASS' },
      { label: 'source-doc', wrongSource: true, marker: 'C55S_D02_DIRECT_DML_WRONG_SOURCE_RESULT_DENIED_PASS' },
      { label: 'category', wrongCategory: true, marker: 'C55S_D02_DIRECT_DML_WRONG_CATEGORY_DENIED_PASS' },
    ]
    const genericIncome = await root.category.findFirstOrThrow({ where: { name: 'C55S income', type: 'income' } })
    for (const c of cases) {
      const q = await mkProject(`forge-${c.label}`); const a = await mkAdvance(q.id, supplierId, 20000, `forge-${c.label}`)
      const credit = await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })
      let err = ''
      try { await forgeSupplierRefund({ projectId: q.id, creditId: a.creditId, creditCounterpartyId: supplierId, sourceCashDocumentId: credit.sourceCashDocumentId, amountKopecks: 1_000_000, categoryId: c.wrongCategory ? genericIncome.id : dedicated.id, ...c }) } catch (e) { err = errText(e) }
      assert(err.includes('SUPPLIER_REFUND_'), `D02 forge ${c.label}: deferred guard denied (got ${err.slice(0, 220)})`)
      const cAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })
      assert(cAfter.remainingKopecks === 2_000_000n && cAfter.status === 'OPEN' && await root.financeCashDocument.count({ where: { projectId: q.id } }) === 1 && await root.transaction.count({ where: { projectId: q.id } }) === 1, `D02 forge ${c.label}: rolled back to only the original advance`)
      console.log(c.marker)
    }
  }

  // D04 — closed period full rollback -> reopen; replay same ids; same key changed payload denied; fresh authority required.
  {
    const q = await mkProject('d04'); const a = await mkAdvance(q.id, supplierId, 50000, 'd04')
    const period = vladivostokBusinessPeriod(now).periodKey
    const closed = await periodCloses.close({ period, note: 'C55S D04 closed' }, adminId)
    const k = key('d04')
    let err = await caught(() => financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 10000, idempotencyKey: k, date: TODAY, description: REFUND_DESC }, adminId))
    assert(err.length > 0 && (await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })).remainingKopecks === 5_000_000n && await root.transaction.count({ where: { projectId: q.id } }) === 1 && await root.financeCashDocument.count({ where: { projectId: q.id } }) === 1, 'D04 closed period rollback: credit and cash rows unchanged')
    await periodCloses.reopen(closed.period.id, { reason: 'C55S D04 reopen' }, adminId)
    const r1 = await financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 10000, idempotencyKey: k, date: TODAY, description: REFUND_DESC }, adminId)
    assert(r1.replay === false && r1.creditRemainingKopecks === '4000000', 'D04 reopen same payload posts')
    const replay = await financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 10000, idempotencyKey: k, date: TODAY, description: REFUND_DESC }, adminId)
    assert(replay.replay === true && replay.transactionId === r1.transactionId && replay.movementId === r1.movementId && replay.creditRemainingKopecks === '4000000', 'D04 replay returns saved ids')
    assert(await root.transaction.count({ where: { projectId: q.id } }) === 2 && await root.financeCreditMovement.count({ where: { creditId: a.creditId, kind: 'REFUND' } }) === 1, 'D04 replay no new rows')
    err = await caught(() => financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 11000, idempotencyKey: k, date: TODAY, description: REFUND_DESC }, adminId))
    assert(err.length > 0, 'D04 changed amount same key denied')
    const k2 = key('d04-role')
    await root.userRole.deleteMany({ where: { userId: adminId } })
    err = await caught(() => financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 1000, idempotencyKey: k2, date: TODAY, description: REFUND_DESC }, adminId))
    assert(err.length > 0 && (await root.financeCredit.findUniqueOrThrow({ where: { id: a.creditId } })).remainingKopecks === 4_000_000n, 'D04 revoked role blocked')
    await root.userRole.create({ data: { userId: adminId, roleId: `${RUN}-role-admin` } })
    const r2 = await financeSupplierCredits.refundSupplierCredit(a.creditId, { amount: 1000, idempotencyKey: k2, date: TODAY, description: REFUND_DESC }, adminId)
    assert(r2.replay === false && r2.creditRemainingKopecks === '3900000', 'D04 restored role executes')
    console.log('C55S_D04_CLOSED_PERIOD_ROLLBACK_REOPEN_REPLAY_CHANGED_FRESH_AUTHORITY_PASS')
  }

  console.log('FIN_C55S_DB PASS')
}
function vladistokDate(d: Date) { return vladivostokBusinessPeriod(d).businessDate.toISOString().slice(0, 10) }
function same(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b) }

async function forgeSupplierRefund(o: { projectId: string; creditId: string; creditCounterpartyId: string; sourceCashDocumentId: string; amountKopecks: number; categoryId: string; wrongMovement?: boolean; wrongAmount?: boolean; wrongSource?: boolean }) {
  const ts = new Date(), period = vladivostokBusinessPeriod(ts)
  const commandKey = `supplier-refund-forge:${o.creditId}:${key('forge')}`, txId = randomUUID(), docId = randomUUID(), mvId = randomUUID()
  await root.$transaction(async tx => {
    const credit = await tx.financeCredit.findUniqueOrThrow({ where: { id: o.creditId } })
    await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'SUPPLIER_REFUND', actorId: adminId, scopeKind: 'PROJECT', scopeId: o.projectId, projectId: o.projectId, requestHash: 'f'.repeat(64) } })
    await tx.transaction.create({ data: { id: txId, projectId: o.projectId, counterpartyId: o.creditCounterpartyId, categoryId: o.categoryId, createdBy: adminId, date: ts, amount: o.amountKopecks / 100, type: 'income', status: 'confirmed', source: 'supplier_refund', externalId: commandKey, description: 'C55S forged refund', updatedAt: ts } })
    await tx.financeCashDocument.create({ data: { id: docId, transactionId: txId, kind: 'SUPPLIER_REFUND', projectId: o.projectId, counterpartyId: o.creditCounterpartyId, amountKopecks: BigInt(o.amountKopecks), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: adminId } })
    await tx.financeCreditMovement.create({ data: { id: mvId, creditId: o.creditId, kind: 'REFUND', amountKopecks: BigInt(o.amountKopecks), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: adminId } })
    const rem = credit.remainingKopecks - BigInt(o.amountKopecks)
    await tx.financeCredit.update({ where: { id: o.creditId }, data: { remainingKopecks: rem, status: rem === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: ts } })
    const result: any = { transactionId: txId, cashDocumentId: docId, movementId: mvId, creditId: o.creditId, amountKopecks: o.amountKopecks, creditRemainingKopecks: rem.toString(), sourceCashDocumentId: o.sourceCashDocumentId, date: ts.toISOString() }
    if (o.wrongMovement) result.movementId = randomUUID()
    if (o.wrongAmount) result.amountKopecks = o.amountKopecks + 1
    if (o.wrongSource) result.sourceCashDocumentId = randomUUID()
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: ts, resultKind: 'SUPPLIER_REFUND', resultId: mvId, resultJson: result } })
  }, { timeout: 20000 })
}

main().catch(e => { console.error('FIN_C55S_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
