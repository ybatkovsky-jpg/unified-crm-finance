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
  await root.role.create({ data: { id: RUN + '-admin-role', code: 'admin', name: 'Test admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actorId, roleId: RUN + '-admin-role' } })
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
  // C52-RT01: refund cash document without REFUND movement rejected at COMMIT.
  let e1 = ''; const badRefKey = key('bad-refund'), badRefTx = `${RUN}-bad-refund-tx`
  try { await root.$transaction(async tx => posted(tx, badRefKey, 'SUPPLIER_REFUND', async () => {
    await tx.transaction.create({ data: { id: badRefTx, projectId, counterpartyId: supplierId, categoryId: catIncome, createdBy: actorId, date: new Date('2026-12-24T05:00:00Z'), amount: '1.00', type: 'income', status: 'confirmed', source: 'supplier_refund', externalId: badRefKey, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: `${RUN}-bad-refund-doc`, transactionId: badRefTx, kind: 'SUPPLIER_REFUND', projectId, counterpartyId: supplierId, amountKopecks: 100n, businessDate, periodKey: period, commandKey: badRefKey, createdBy: actorId } })
    return badRefTx
  })) } catch (e) { e1 = er(e) }
  assert(e1.includes('FIN_REFUND_MOVEMENT_REQUIRED') && await root.transaction.findUnique({ where: { id: badRefTx } }) === null, `RT01 refund without movement commit denied (${e1})`)
  console.log('C5_2_RT01_REFUND_WITHOUT_MOVEMENT_DENIED_PASS')
  // RT02/03: supplier advance without exact-amount credit rejected.
  let e2 = ''; const badAdvKey = key('bad-adv-no-credit')
  try { await root.$transaction(async tx => posted(tx, badAdvKey, 'SUPPLIER_ADVANCE', async () => {
    const id = `${RUN}-bad-adv-tx`, k = badAdvKey
    await tx.transaction.create({ data: { id, projectId, counterpartyId: supplierId, categoryId: catExpense, createdBy: actorId, date: new Date('2026-12-24T04:00:00Z'), amount: '2.00', type: 'expense', status: 'confirmed', source: 'supplier_advance', externalId: k, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: `${RUN}-bad-adv-doc`, transactionId: id, kind: 'SUPPLIER_ADVANCE', projectId, counterpartyId: supplierId, amountKopecks: 200n, businessDate, periodKey: period, commandKey: k, createdBy: actorId } })
    return id
  })) } catch (e) { e2 = er(e) }
  assert(e2.includes('FIN_SUPPLIER_ADVANCE_CREDIT_REQUIRED') && await root.transaction.findUnique({ where: { id: `${RUN}-bad-adv-tx` } }) === null, `RT02 supplier advance without credit denied (${e2})`)
  console.log('C5_2_RT02_ADVANCE_WITHOUT_CREDIT_DENIED_PASS')
  let e3 = ''; const badAdvSmallKey = key('bad-adv-small')
  try { await root.$transaction(async tx => posted(tx, badAdvSmallKey, 'SUPPLIER_ADVANCE', async () => {
    const id = `${RUN}-bad-adv-small-tx`, k = badAdvSmallKey
    await tx.transaction.create({ data: { id, projectId, counterpartyId: supplierId, categoryId: catExpense, createdBy: actorId, date: new Date('2026-12-24T04:00:00Z'), amount: '5.00', type: 'expense', status: 'confirmed', source: 'supplier_advance', externalId: k, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: `${RUN}-bad-adv-small-doc`, transactionId: id, kind: 'SUPPLIER_ADVANCE', projectId, counterpartyId: supplierId, amountKopecks: 500n, businessDate, periodKey: period, commandKey: k, createdBy: actorId } })
    await tx.financeCredit.create({ data: { id: `${RUN}-bad-small-credit`, kind: 'SUPPLIER_ADVANCE', projectId, counterpartyId: supplierId, originalKopecks: 300n, remainingKopecks: 300n, status: 'OPEN', sourceCashDocumentId: `${RUN}-bad-adv-small-doc`, commandKey: k, createdBy: actorId, updatedAt: now } })
    return id
  })) } catch (e) { e3 = er(e) }
  assert(e3.length > 0 && await root.financeCredit.findUnique({ where: { id: `${RUN}-bad-small-credit` } }) === null && await root.financeCashDocument.findUnique({ where: { id: `${RUN}-bad-adv-small-doc` } }) === null && await root.transaction.findUnique({ where: { id: `${RUN}-bad-adv-small-tx` } }) === null, `RT03 supplier advance/credit amount mismatch denied and fully rolled back (${e3.slice(0, 250)})`)
  console.log('C5_2_RT03_ADVANCE_CREDIT_AMOUNT_MISMATCH_DENIED_PASS')
  // RT04 linked Transaction update/delete denied (existing protect + explicit document guard).
  let e4u = '', e4d = ''
  try { await root.$executeRawUnsafe(`UPDATE "Transaction" SET amount=1 WHERE id='${receiptTx}'`) } catch (e) { e4u = er(e) }
  try { await root.$executeRawUnsafe(`DELETE FROM "Transaction" WHERE id='${receiptTx}'`) } catch (e) { e4d = er(e) }
  assert((e4u.includes('FIN_CASH_DOCUMENT_CASH_IMMUTABLE') || e4u.includes('immutable')) && (e4d.includes('FIN_CASH_DOCUMENT_CASH_IMMUTABLE') || e4d.includes('immutable')) && (await root.transaction.findUniqueOrThrow({ where: { id: receiptTx } })).amount.toString() === '5500', 'RT04 linked receipt Transaction update/delete denied')
  console.log('C5_2_RT04_LINKED_CASH_IMMUTABLE_PASS')
  // RT06/07: unapproved invoice offset and invalid date/period denied before change.
  const invId = `${RUN}-unapproved-inv`
  await root.invoice.create({ data: { id: invId, number: `C5-INV-${RUN}`, projectId, supplierId, totalAmount: '100.00', status: 'received', updatedAt: now } })
  let e6 = ''; const badOff6 = key('bad-offset-unapproved')
  try { await root.$transaction(async tx => posted(tx, badOff6, 'FINANCE_CREDIT_OFFSET', async () => {
    const m = `${RUN}-bad-offset-unapproved-mov`; await tx.financeCreditMovement.create({ data: { id: m, creditId: advCredit, kind: 'OFFSET', amountKopecks: 10_000n, targetType: 'INVOICE', targetInvoiceId: invId, businessDate, periodKey: period, commandKey: badOff6, createdBy: actorId } }); return m
  })) } catch (e) { e6 = er(e) }
  assert(e6.length > 0 && await root.financeCreditMovement.findUnique({ where: { id: `${RUN}-bad-offset-unapproved-mov` } }) === null && (await root.financeCredit.findUniqueOrThrow({ where: { id: advCredit } })).remainingKopecks === 3_000_000n, `RT06 unapproved invoice offset denied no movement/balance change (${e6.slice(0, 250)})`)
  let e7 = ''; const badOff7 = key('bad-period-offset')
  try { await root.$transaction(async tx => posted(tx, badOff7, 'FINANCE_CREDIT_OFFSET', async () => {
    const m = `${RUN}-bad-period-mov`; await tx.financeCreditMovement.create({ data: { id: m, creditId: advCredit, kind: 'OFFSET', amountKopecks: 10_000n, targetType: 'INVOICE', targetInvoiceId: invId, businessDate: new Date('2026-12-23T00:00:00Z'), periodKey: period, commandKey: badOff7, createdBy: actorId } }); return m
  })) } catch (e) { e7 = er(e) }
  assert(e7.length > 0 && await root.financeCreditMovement.findUnique({ where: { id: `${RUN}-bad-period-mov` } }) === null && (await root.financeCredit.findUniqueOrThrow({ where: { id: advCredit } })).remainingKopecks === 3_000_000n, `RT07 mismatched business date/period denied no movement/balance change (${e7.slice(0, 250)})`)
  console.log('C5_2_RT06_RT07_INVALID_TARGET_PERIOD_DENIED_PASS')
  // RT05: two concurrent offsets of25000 against remaining30000; exactly one may win, never over-use.
  const raceKey1 = key('rt05-race-a'), raceKey2 = key('rt05-race-b')
  for (const k of [raceKey1, raceKey2]) await root.$transaction(async tx => posted(tx, k, 'FINANCE_CREDIT_OFFSET', async () => 'preposted'))
  const raceAttempt = (k: string) => root.$transaction(async tx => {
    await tx.financeCreditMovement.create({ data: { id: randomUUID(), creditId, kind: 'OFFSET', amountKopecks: 25_000n, targetType: 'PAYMENT_STAGE', targetPaymentId: stageId, businessDate, periodKey: period, commandKey: k, createdBy: actorId } })
    await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: 5_000n, status: 'PARTIAL', updatedAt: now } })
  })
  const race5 = await Promise.allSettled([raceAttempt(raceKey1), raceAttempt(raceKey2)])
  const afterRace5 = await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })
  const used5 = await root.financeCreditMovement.aggregate({ where: { creditId }, _sum: { amountKopecks: true } })
  assert(race5.filter(r => r.status === 'fulfilled').length === 1 && race5.filter(r => r.status === 'rejected').length === 1 && afterRace5.remainingKopecks === 5_000n && (used5._sum.amountKopecks ?? 0n) === 45_000n, `RT05 concurrent credit use exactly one winner, no overuse outcomes=${race5.map(r => r.status).join('/')}`)
  console.log('C5_2_RT05_CONCURRENT_CREDIT_USE_NO_OVERDRAW_PASS')
  // RT08: offset concurrently with period close: atomic pair, never closed-period movement/partial balance.
  const invApproved = `${RUN}-approved-inv-race`
  await root.invoice.create({ data: { id: invApproved, number: `C5-APR-${RUN}`, projectId, supplierId, totalAmount: '1000.00', status: 'approved', updatedAt: now } })
  const racePeriodKey = key('rt08-period-offset')
  await root.$transaction(async tx => posted(tx, racePeriodKey, 'FINANCE_CREDIT_OFFSET', async () => 'preposted'))
  const [periodMove, periodClose] = await Promise.allSettled([
    root.$transaction(async tx => {
      await tx.financeCreditMovement.create({ data: { id: `${RUN}-rt08-mov`, creditId: advCredit, kind: 'OFFSET', amountKopecks: 10_000n, targetType: 'INVOICE', targetInvoiceId: invApproved, businessDate, periodKey: period, commandKey: racePeriodKey, createdBy: actorId } })
      await tx.financeCredit.update({ where: { id: advCredit }, data: { remainingKopecks: 2_990_000n, status: 'PARTIAL', updatedAt: now } })
    }),
    (async () => { const { periodCloses } = await import('@/lib/db/period-closes'); return periodCloses.close({ period, note: 'C5 RT08 period race' }, actorId) })(),
  ])
  const afterRace8 = await root.financeCredit.findUniqueOrThrow({ where: { id: advCredit } })
  const mov8 = await root.financeCreditMovement.findUnique({ where: { id: `${RUN}-rt08-mov` } })
  assert((periodMove.status === 'fulfilled' || periodClose.status === 'fulfilled') && ((afterRace8.remainingKopecks === 2_990_000n && !!mov8 && periodMove.status === 'fulfilled') || (afterRace8.remainingKopecks === 3_000_000n && !mov8 && periodMove.status === 'rejected')), `RT08 offset vs period-close atomic outcomes=${periodMove.status}/${periodClose.status}`)
  const cp = await root.periodClose.findUnique({ where: { period } }); if (cp?.isClosed) { const { periodCloses } = await import('@/lib/db/period-closes'); await periodCloses.reopen(cp.id, { reason: 'RT08 cleanup' }, actorId) }
  console.log(`C5_2_RT08_OFFSET_VS_PERIOD_CLOSE_ATOMIC_PASS outcomes=${periodMove.status}/${periodClose.status}`)
  // RT09: foreign-purpose POSTED command cannot authorize a cash document (wrong commandType).
  let e9 = ''; const badCmd = key('rt09-wrong-command'), badCmdTx = `${RUN}-rt09-tx`, badCmdDoc = `${RUN}-rt09-doc`
  try { await root.$transaction(async tx => posted(tx, badCmd, 'WRONG_TYPE_FOR_CASH_DOC', async () => {
    await tx.transaction.create({ data: { id: badCmdTx, projectId, categoryId: catIncome, createdBy: actorId, date: new Date('2026-12-24T03:00:00Z'), amount: '1.00', type: 'income', status: 'confirmed', source: 'client_receipt', externalId: badCmd, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: badCmdDoc, transactionId: badCmdTx, kind: 'CLIENT_RECEIPT', projectId, amountKopecks: 100n, businessDate, periodKey: period, commandKey: badCmd, createdBy: actorId } })
    return badCmdDoc
  })) } catch (e) { e9 = er(e) }
  assert(e9.length > 0 && await root.transaction.findUnique({ where: { id: badCmdTx } }) === null && await root.financeCashDocument.findUnique({ where: { id: badCmdDoc } }) === null, `RT09 wrong-purpose command rejected deferred and rolled back (${e9.slice(0, 250)})`)
  console.log('C5_2_RT09_FOREIGN_COMMAND_PURPOSE_DENIED_PASS')
  // R08/RT12: credit registered by accountant A, offset by accountant B is allowed (movement actor=B).
  const actorB = `${RUN}-accountant-b`, actorC = `${RUN}-accountant-c`
  for (const id of [actorB, actorC]) await root.user.create({ data: { id, email: `${id}@invalid`, name: id, passwordHash: 'not-login', updatedAt: now } })
  const key12 = key('rt12-actor-b-offset'), mov12 = `${RUN}-rt12-mov`
  await root.$transaction(async tx => {
    await tx.financialCommand.create({ data: { idempotencyKey: key12, commandType: 'FINANCE_CREDIT_OFFSET', actorId: actorB, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash: `hash:${key12}` } })
    await tx.financeCreditMovement.create({ data: { id: mov12, creditId, kind: 'OFFSET', amountKopecks: 1_000n, targetType: 'PAYMENT_STAGE', targetPaymentId: stageId, businessDate, periodKey: period, commandKey: key12, createdBy: actorB } })
    await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: 4_000n, status: 'PARTIAL', updatedAt: now } })
    await tx.financialCommand.update({ where: { idempotencyKey: key12 }, data: { status: 'POSTED', completedAt: now, resultKind: 'FINANCE_CREDIT_OFFSET', resultId: mov12, resultJson: { test: true } } })
  })
  assert((await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === 4_000n && (await root.financeCreditMovement.findUniqueOrThrow({ where: { id: mov12 } })).createdBy === actorB, 'RT12 different actor offset PASS')
  console.log('C5_2_RT12_DIFFERENT_ACTOR_OFFSET_PASS')
  // RT13: movement createdBy C cannot use B's POSTED command; deferred mismatch rolls back balance.
  const key13 = key('rt13-command-b'), mov13 = `${RUN}-rt13-mov`
  await root.$transaction(async tx => {
    await tx.financialCommand.create({ data: { idempotencyKey: key13, commandType: 'FINANCE_CREDIT_OFFSET', actorId: actorB, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash: `hash:${key13}` } })
    await tx.financialCommand.update({ where: { idempotencyKey: key13 }, data: { status: 'POSTED', completedAt: now, resultKind: 'FINANCE_CREDIT_OFFSET', resultId: 'preposted-b', resultJson: { test: true } } })
  })
  let e13 = ''
  try { await root.$transaction(async tx => {
    await tx.financeCreditMovement.create({ data: { id: mov13, creditId, kind: 'OFFSET', amountKopecks: 1_000n, targetType: 'PAYMENT_STAGE', targetPaymentId: stageId, businessDate, periodKey: period, commandKey: key13, createdBy: actorC } })
    await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: 3_000n, status: 'PARTIAL', updatedAt: now } })
  }) } catch (e) { e13 = er(e) }
  assert(e13.length > 0 && await root.financeCreditMovement.findUnique({ where: { id: mov13 } }) === null && (await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === 4_000n, `RT13 actor mismatch denied and rolled back (${e13.slice(0, 250)})`)
  console.log('C5_2_RT13_MOVEMENT_ACTOR_MISMATCH_DENIED_PASS')
  // RT14: refund movement commandKey/actor must equal its cash document command; mismatched second command denied.
  const refA = key('rt14-refund-cash-a'), refB = key('rt14-refund-move-b'), refTx14 = `${RUN}-rt14-tx`, refDoc14 = `${RUN}-rt14-doc`
  const before14 = (await root.financeCredit.findUniqueOrThrow({ where: { id: advCredit } })).remainingKopecks
  await root.$transaction(async tx => posted(tx, refB, 'SUPPLIER_REFUND', async () => 'preposted-refund-b'))
  let e14 = ''
  try { await root.$transaction(async tx => posted(tx, refA, 'SUPPLIER_REFUND', async () => {
    await tx.transaction.create({ data: { id: refTx14, projectId, counterpartyId: supplierId, categoryId: catIncome, createdBy: actorId, date: new Date('2026-12-24T05:00:00Z'), amount: '1.00', type: 'income', status: 'confirmed', source: 'supplier_refund', externalId: refA, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: refDoc14, transactionId: refTx14, kind: 'SUPPLIER_REFUND', projectId, counterpartyId: supplierId, amountKopecks: 100n, businessDate, periodKey: period, commandKey: refA, createdBy: actorId } })
    await tx.financeCreditMovement.create({ data: { id: `${RUN}-rt14-mov`, creditId: advCredit, kind: 'REFUND', amountKopecks: 100n, cashDocumentId: refDoc14, businessDate, periodKey: period, commandKey: refB, createdBy: actorId } })
    await tx.financeCredit.update({ where: { id: advCredit }, data: { remainingKopecks: before14 - 100n, status: 'PARTIAL', updatedAt: now } })
    return refDoc14
  })) } catch (e) { e14 = er(e) }
  assert(e14.length > 0 && await root.transaction.findUnique({ where: { id: refTx14 } }) === null && await root.financeCashDocument.findUnique({ where: { id: refDoc14 } }) === null && (await root.financeCredit.findUniqueOrThrow({ where: { id: advCredit } })).remainingKopecks === before14, `RT14 refund command mismatch denied and rolled back (${e14.slice(0, 250)})`)
  console.log('C5_2_RT14_REFUND_COMMAND_MISMATCH_DENIED_PASS')
  // RT15: completed command already used for an earlier movement cannot be reused for a new movement.
  const before15 = await root.financeCreditMovement.count({ where: { creditId } })
  let e15 = ''
  try { await root.financeCreditMovement.create({ data: { id: randomUUID(), creditId, kind: 'OFFSET', amountKopecks: 500n, targetType: 'PAYMENT_STAGE', targetPaymentId: stageId, businessDate, periodKey: period, commandKey: offKey, createdBy: actorId } }) } catch (e) { e15 = er(e) }
  assert(e15.length > 0 && await root.financeCreditMovement.count({ where: { creditId } }) === before15 && (await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === 4_000n, `RT15 command reuse denied by unique commandKey (${e15.slice(0, 250)})`)
  console.log('C5_2_RT15_COMPLETED_COMMAND_REUSE_DENIED_PASS')
  // RT11: two different supplier credits concurrently offset same approved invoice; target-first lock serializes capacity, no deadlock.
  const adv2Key = key('rt11-second-advance'), adv2Tx = `${RUN}-rt11-adv2-tx`, adv2Doc = `${RUN}-rt11-adv2-doc`, credit2 = `${RUN}-rt11-credit2`, inv11 = `${RUN}-rt11-invoice`
  await root.$transaction(async tx => posted(tx, adv2Key, 'SUPPLIER_ADVANCE', async () => {
    await tx.transaction.create({ data: { id: adv2Tx, projectId, counterpartyId: supplierId, categoryId: catExpense, createdBy: actorId, date: new Date('2026-12-24T04:00:00Z'), amount: '1000.00', type: 'expense', status: 'confirmed', source: 'supplier_advance', externalId: adv2Key, updatedAt: now } })
    await tx.financeCashDocument.create({ data: { id: adv2Doc, transactionId: adv2Tx, kind: 'SUPPLIER_ADVANCE', projectId, counterpartyId: supplierId, amountKopecks: 100_000n, businessDate, periodKey: period, commandKey: adv2Key, createdBy: actorId } })
    await tx.financeCredit.create({ data: { id: credit2, kind: 'SUPPLIER_ADVANCE', projectId, counterpartyId: supplierId, originalKopecks: 100_000n, remainingKopecks: 100_000n, status: 'OPEN', sourceCashDocumentId: adv2Doc, commandKey: adv2Key, createdBy: actorId, updatedAt: now } })
    return adv2Doc
  }))
  await root.invoice.create({ data: { id: inv11, number: `C5-RT11-${RUN}`, projectId, supplierId, totalAmount: '1000.00', status: 'approved', updatedAt: now } })
  const k11a = key('rt11-offset-a'), k11b = key('rt11-offset-b')
  for (const k of [k11a, k11b]) await root.$transaction(async tx => posted(tx, k, 'FINANCE_CREDIT_OFFSET', async () => 'preposted-rt11'))
  const offsetRace = (k: string, cid: string) => root.$transaction(async tx => {
    const mid = randomUUID()
    await tx.financeCreditMovement.create({ data: { id: mid, creditId: cid, kind: 'OFFSET', amountKopecks: 60_000n, targetType: 'INVOICE', targetInvoiceId: inv11, businessDate, periodKey: period, commandKey: k, createdBy: actorId } })
    await tx.financeCredit.update({ where: { id: cid }, data: { remainingKopecks: 40_000n, status: 'PARTIAL', updatedAt: now } })
  })
  const raced11 = await Promise.allSettled([offsetRace(k11a, advCredit), offsetRace(k11b, credit2)])
  const applied11 = await root.financeCreditMovement.aggregate({ where: { targetInvoiceId: inv11 }, _sum: { amountKopecks: true } })
  assert(raced11.filter(r => r.status === 'fulfilled').length === 1 && (applied11._sum.amountKopecks ?? 0n) === 60_000n, `RT11 concurrent target-locked offsets no deadlock/overapply outcomes=${raced11.map(r => r.status).join('/')}`)
  console.log('C5_2_RT11_CONCURRENT_TARGET_LOCK_NO_DEADLOCK_PASS')
  console.log('FIN_C5_FOUNDATION_DB PASS')
}
main().catch(e => { console.error('FIN_C5_FOUNDATION FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
