/** FIN-C.5.2 PostgreSQL foundation invariants on disposable DB. No finance services implemented yet. */
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(), RUN = process.env.C5_RUN_ID || `c5-${Date.now()}`, now = new Date()
const actorId = `${RUN}-admin`, projectId = `${RUN}-project`, catIncome = `${RUN}-income`, catExpense = `${RUN}-expense`, stageId = `${RUN}-stage`, supplierId = `${RUN}-supplier`
const period = '2026-12'; const businessDate = new Date('2026-12-24T00:00:00Z'); const stamp = now.toISOString()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C5_FOUNDATION_ASSERT: ${m}`) }
const er = (e: any) => String(e?.message || e).replace(/\s+/g, ' ').slice(0, 700)
let seq = 0; const key = (tag: string) => `${RUN}-${tag}-${++seq}`
async function posted(tx: any, commandKey: string, type: string, fn: () => Promise<string>) {
  await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: type, actorId, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash: `hash:${commandKey}` } })
  const resultId = await fn()
  await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: type, resultId, resultJson: { test: true } } })
}
async function main() {
  console.log(`FIN_C5_FOUNDATION START ${RUN} BUSINESS_DATE ${businessDate.toISOString().slice(0,10)} PERIOD ${period}`)
  await root.user.create({ data: { id: actorId, email: `${RUN}@invalid`, name: 'C5 foundation', passwordHash: 'not-login', updatedAt: now } })
  await root.category.create({ data: { id: catIncome, name: 'C5 income', type: 'income', updatedAt: now } })
  await root.category.create({ data: { id: catExpense, name: 'C5 expense', type: 'expense', updatedAt: now } })
  await root.counterparty.create({ data: { id: supplierId, name: 'C5 supplier', type: 'supplier', updatedAt: now } })
  const contactId = `${RUN}-contact`, contractId = `${RUN}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C5 client', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C5-${RUN}`, contactId, title: 'C5', amount: '5000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `C5-${RUN}`, name: 'C5 foundation', contractId, contactId, contractAmount: '5000.00', managerId: actorId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId, paymentType: 'final', plannedPercent: 1, plannedAmount: '5000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })

  const receiptTx = `${RUN}-receipt-tx`, receiptKey = key('cash-client-receipt'), docId = `${RUN}-cash-client-receipt`, creditId = `${RUN}-credit-client`, creditKey = key('credit-client')
  await root.$transaction(async tx => posted(tx, receiptKey, 'CLIENT_RECEIPT', async () => {
    await tx.transaction.create({ data: { id: receiptTx, projectId, categoryId: catIncome, createdBy: actorId, date: new Date('2026-12-24T03:00:00Z'), amount: '5500.00', type: 'income', status: 'confirmed', source: 'client_receipt', externalId: receiptKey, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: docId, transactionId: receiptTx, kind: 'CLIENT_RECEIPT', projectId, amountKopecks: 550_000n, businessDate, periodKey: period, commandKey: receiptKey, createdBy: actorId } })
    return docId
  }))
  assert((await root.financeCashDocument.findUniqueOrThrow({ where: { id: docId } })).amountKopecks === 550_000n, 'typed client receipt document matches Transaction')
  console.log('C5_FOUNDATION_VALID_TYPED_RECEIPT_PASS')

  await root.$transaction(async tx => posted(tx, creditKey, 'FINANCE_CREDIT_CREATE', async () => {
    await tx.financeCredit.create({ data: { id: creditId, kind: 'CLIENT_OVERPAYMENT', projectId, originalKopecks: 50_000n, remainingKopecks: 50_000n, status: 'OPEN', sourceCashDocumentId: docId, commandKey: creditKey, createdBy: actorId, updatedAt: now } })
    return creditId
  }))
  console.log('C5_FOUNDATION_VALID_CLIENT_OVERSIGN_CREDIT_PASS')

  const mov1 = `${RUN}-mov-offset-1`, offKey = key('offset-1')
  await root.$transaction(async tx => posted(tx, offKey, 'FINANCE_CREDIT_OFFSET', async () => {
    await tx.financeCreditMovement.create({ data: { id: mov1, creditId, kind: 'OFFSET', amountKopecks: 20_000n, targetType: 'PAYMENT_STAGE', targetPaymentId: stageId, businessDate, periodKey: period, commandKey: offKey, createdBy: actorId } })
    await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: 30_000n, status: 'PARTIAL', updatedAt: now } })
    return mov1
  }))
  assert((await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === 30_000n, 'valid partial OFFSET balance30k')
  console.log('C5_FOUNDATION_VALID_OFFSET_AND_BALANCE_PASS')

  let err = ''
  try { await root.$transaction(async tx => { await tx.transaction.create({ data: { id: `${RUN}-orphan`, projectId, categoryId: catIncome, createdBy: actorId, date: new Date('2026-12-24T03:00:00Z'), amount: '1.00', type: 'income', status: 'confirmed', source: 'client_receipt', externalId: `${RUN}-orphan-key`, updatedAt: now } }) }) } catch (e) { err = er(e) }
  assert(err.includes('FIN_CASH_DOCUMENT_REQUIRED') && await root.transaction.findUnique({ where: { id: `${RUN}-orphan` } }) === null, `reverse deferred invariant rejects typed cash without document (${err})`)
  console.log('C5_FOUNDATION_REVERSE_TYPED_CASH_REQUIRES_DOCUMENT_PASS')

  let over = ''
  try { await root.$transaction(async tx => { await tx.financeCreditMovement.create({ data: { id: `${RUN}-overdraw`, creditId, kind: 'OFFSET', amountKopecks: 40_000n, targetType: 'PAYMENT_STAGE', targetPaymentId: stageId, businessDate, periodKey: period, commandKey: offKey, createdBy: actorId } }) }) } catch (e) { over = er(e) }
  assert(over.includes('FIN_CREDIT_INSUFFICIENT') && await root.financeCreditMovement.findUnique({ where: { id: `${RUN}-overdraw` } }) === null && (await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === 30_000n, `movement above remaining rejected no change (${over})`)
  console.log('C5_FOUNDATION_OVERDRAW_REJECTED_PASS')

  let tamper = ''
  try { await root.$transaction(async tx => { await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: 0n, status: 'CLOSED', updatedAt: now } }) }) } catch (e) { tamper = er(e) }
  assert(tamper.includes('FIN_CREDIT_BALANCE_MISMATCH') && (await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === 30_000n, `direct remaining tamper rejected at deferred commit (${tamper})`)
  console.log('C5_FOUNDATION_DEFERRED_BALANCE_TAMPER_REJECTED_PASS')

  let immCash = '', immCredit = '', immMov = ''
  try { await root.$executeRawUnsafe(`UPDATE "FinanceCashDocument" SET "amountKopecks"=1 WHERE id='${docId}'`) } catch (e) { immCash = er(e) }
  try { await root.$executeRawUnsafe(`UPDATE "FinanceCredit" SET "originalKopecks"=1 WHERE id='${creditId}'`) } catch (e) { immCredit = er(e) }
  try { await root.$executeRawUnsafe(`UPDATE "FinanceCreditMovement" SET "amountKopecks"=1 WHERE id='${mov1}'`) } catch (e) { immMov = er(e) }
  assert(immCash.includes('FIN_CASH_DOCUMENT_IMMUTABLE') && immCredit.includes('FIN_CREDIT_IMMUTABLE') && immMov.includes('FIN_CREDIT_MOVEMENT_IMMUTABLE'), `cash document, credit source fields and movement history immutable: ${immCash} | ${immCredit} | ${immMov}`)
  console.log('C5_FOUNDATION_IMMUTABILITY_PASS')

  // Valid supplier advance then partial supplier refund, no invoice/accrual touched by raw foundation writes.
  const advTx = `${RUN}-adv-tx`, advKey = key('supplier-adv'), advDoc = `${RUN}-adv-doc`, advCredit = `${RUN}-adv-credit`, advCreditKey = key('adv-credit')
  await root.$transaction(async tx => posted(tx, advKey, 'SUPPLIER_ADVANCE', async () => {
    await tx.transaction.create({ data: { id: advTx, projectId, counterpartyId: supplierId, categoryId: catExpense, createdBy: actorId, date: new Date('2026-12-24T04:00:00Z'), amount: '50000.00', type: 'expense', status: 'confirmed', source: 'supplier_advance', externalId: advKey, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: advDoc, transactionId: advTx, kind: 'SUPPLIER_ADVANCE', projectId, counterpartyId: supplierId, amountKopecks: 5_000_000n, businessDate, periodKey: period, commandKey: advKey, createdBy: actorId } })
    await tx.financeCredit.create({ data: { id: advCredit, kind: 'SUPPLIER_ADVANCE', projectId, counterpartyId: supplierId, originalKopecks: 5_000_000n, remainingKopecks: 5_000_000n, status: 'OPEN', sourceCashDocumentId: advDoc, commandKey: advKey, createdBy: actorId, updatedAt: now } })
    return advDoc
  }))
  const refTx = `${RUN}-ref-tx`, refKey = key('supplier-refund'), refDoc = `${RUN}-ref-doc`
  await root.$transaction(async tx => posted(tx, refKey, 'SUPPLIER_REFUND', async () => {
    await tx.transaction.create({ data: { id: refTx, projectId, counterpartyId: supplierId, categoryId: catIncome, createdBy: actorId, date: new Date('2026-12-24T05:00:00Z'), amount: '20000.00', type: 'income', status: 'confirmed', source: 'supplier_refund', externalId: refKey, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: refDoc, transactionId: refTx, kind: 'SUPPLIER_REFUND', projectId, counterpartyId: supplierId, amountKopecks: 2_000_000n, businessDate, periodKey: period, commandKey: refKey, createdBy: actorId } })
    await tx.financeCreditMovement.create({ data: { id: `${RUN}-adv-refund-mov`, creditId: advCredit, kind: 'REFUND', amountKopecks: 2_000_000n, cashDocumentId: refDoc, businessDate, periodKey: period, commandKey: refKey, createdBy: actorId } })
    await tx.financeCredit.update({ where: { id: advCredit }, data: { remainingKopecks: 3_000_000n, status: 'PARTIAL', updatedAt: now } })
    return refDoc
  }))
  assert((await root.financeCredit.findUniqueOrThrow({ where: { id: advCredit } })).remainingKopecks === 3_000_000n, 'supplier advance refund reduces available credit only')
  console.log('C5_FOUNDATION_SUPPLIER_ADVANCE_PARTIAL_REFUND_PASS')
  console.log('FIN_C5_FOUNDATION_DB PASS')
}
main().catch(e => { console.error('FIN_C5_FOUNDATION FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
