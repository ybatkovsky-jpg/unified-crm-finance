/** FIN-C.5.3 client receipts / allocation / credits / offsets. Real disposable PostgreSQL. */
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { projectPayments } from '@/lib/db/project-payments'
import { financeCredits } from '@/lib/db/finance-credits'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.C53_RUN_ID || `c53-${Date.now()}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C53_ASSERT: ${m}`) }
const now = new Date(), actorId = `${RUN}-admin`
async function fixture(tag: string, contract: string, stages: Array<[string, string]>) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: id, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C53-${id}`, contactId, title: id, amount: contract, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C53-${id}`, name: id, contractId, contactId, contractAmount: contract, managerId: actorId, updatedAt: now } })
  const ids: string[] = []
  for (const [stageId, planned] of stages) { ids.push(stageId); await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: planned, receivedAmount: '0.00', status: 'planned', updatedAt: now } }) }
  return { id, stages: ids }
}
const snapshot = async (projectId: string) => ({ tx: await root.transaction.count({ where: { projectId } }), rev: await root.revenueRecognition.count({ where: { projectId } }), cost: await root.costEvent.count({ where: { projectId } }), docs: await root.financeCashDocument.count({ where: { projectId } }), credits: await root.financeCredit.findMany({ where: { projectId }, orderBy: { id: 'asc' } }) })
async function main() {
  console.log(`FIN_C53 START ${RUN}`)
  await root.user.create({ data: { id: actorId, email: `${RUN}@invalid`, name: 'C53 admin', passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role`, code: 'admin', name: 'C53 admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actorId, roleId: `${RUN}-role` } })
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C53 income', type: 'income', isActive: true, updatedAt: now } })
  // T01 ordinary partial payment: explicit doc, no credit, applied only.
  const p1 = await fixture('t01', '5000.00', [[`${RUN}-t01-stage`, '5000.00']]); const k1 = `${RUN}-t01-payment-key`
  let st = await projectPayments.recordPayment(p1.stages[0], { amount: 1000, paymentMethod: 'bank', idempotencyKey: k1, description: 'T01 partial' }, actorId)
  let tx1 = await root.transaction.findFirstOrThrow({ where: { projectId: p1.id } }), doc1 = await root.financeCashDocument.findFirstOrThrow({ where: { transactionId: tx1.id } })
  assert(st.receivedAmount.toString() === '1000' && st.status === 'partial' && tx1.source === 'client_receipt' && tx1.externalId === `${'client-payment'}:${p1.stages[0]}:${k1}` && doc1.kind === 'CLIENT_RECEIPT' && doc1.amountKopecks === 100_000n && (await root.financeCredit.count({ where: { projectId: p1.id } })) === 0, 'T01 ordinary partial explicit cash doc no credit')
  console.log('C53_T01_ORDINARY_PARTIAL_PASS')
  // T02 full payment.
  const p2 = await fixture('t02', '5000.00', [[`${RUN}-t02-stage`, '5000.00']]);
  st = await projectPayments.recordPayment(p2.stages[0], { amount: 5000, paymentMethod: 'bank', idempotencyKey: `${RUN}-t02-payment-key` }, actorId)
  assert(st.receivedAmount.toString() === '5000' && st.status === 'paid' && await root.financeCredit.count({ where: { projectId: p2.id } }) === 0, 'T02 full payment paid no credit')
  console.log('C53_T02_FULL_PAYMENT_PASS')
  // T03 control500/550, replay and changed payload.
  const p3 = await fixture('t03', '5000.00', [[`${RUN}-t03-stage`, '5000.00']]); const k3 = `${RUN}-t03-control-key`
  const before3 = await snapshot(p3.id)
  st = await projectPayments.recordPayment(p3.stages[0], { amount: 5500, paymentMethod: 'bank', idempotencyKey: k3, description: 'T03 overpayment' }, actorId)
  const after3 = await snapshot(p3.id), tx3 = await root.transaction.findFirstOrThrow({ where: { projectId: p3.id } }), doc3 = await root.financeCashDocument.findFirstOrThrow({ where: { transactionId: tx3.id } })
  assert(st.receivedAmount.toString() === '5000' && st.status === 'paid' && tx3.amount.toString() === '5500' && doc3.amountKopecks === 550_000n && after3.docs === 1 && after3.credits.length === 1, 'T03 receipt550k applied500k explicit doc one credit')
  const credit3 = after3.credits[0]; assert(credit3.kind === 'CLIENT_OVERPAYMENT' && credit3.originalKopecks === 50_000n && credit3.remainingKopecks === 50_000n && credit3.status === 'OPEN' && credit3.sourceCashDocumentId === doc3.id, 'T03 credit exactly excess50k')
  const replay = await projectPayments.recordPayment(p3.stages[0], { amount: 5500, paymentMethod: 'bank', idempotencyKey: k3, description: 'T03 overpayment' }, actorId)
  assert(replay.receivedAmount.toString() === '5000' && await root.transaction.count({ where: { projectId: p3.id } }) === 1 && await root.financeCredit.count({ where: { projectId: p3.id } }) === 1 && await root.financialCommand.count({ where: { projectId: p3.id, commandType: 'CLIENT_RECEIPT' } }) === 1, 'T08 same key replay returns same state no duplicate')
  let conflict = ''; try { await projectPayments.recordPayment(p3.stages[0], { amount: 5400, paymentMethod: 'bank', idempotencyKey: k3, description: 'changed' }, actorId) } catch (e) { conflict = String(e) }
  assert(conflict.length > 0 && await root.transaction.count({ where: { projectId: p3.id } }) === 1, 'T08 changed payload same key rejected no change')
  assert(before3.rev === after3.rev && before3.cost === after3.cost, 'T11 no revenue/cost from receipt')
  console.log('C53_T03_OVERPAYMENT_SPLIT_PASS')
  console.log('C53_T08_REPLAY_AND_CHANGED_PAYLOAD_PASS')
  console.log('C53_T11_NO_PNL_MUTATION_PASS')
  // T04 unapplied advance within contract: stage planned2000, receive3000 -> applied2000 credit1000.
  const p4 = await fixture('t04', '5000.00', [[`${RUN}-t04-stage`, '2000.00']]);
  st = await projectPayments.recordPayment(p4.stages[0], { amount: 3000, paymentMethod: 'bank', idempotencyKey: `${RUN}-t04-advance-key` }, actorId)
  const c4 = await root.financeCredit.findFirstOrThrow({ where: { projectId: p4.id } })
  assert(st.receivedAmount.toString() === '2000' && st.status === 'paid' && c4.originalKopecks === 100_000n && c4.remainingKopecks === 100_000n, 'T04 unallocated in-contract advance1000 credit')
  console.log('C53_T04_UNALLOCATED_IN_CONTRACT_ADVANCE_PASS')
  // T05/T06 offset500 to future stage1000 => no new Transaction; direct500 completes.
  const future = `${RUN}-t03-future`; await root.projectPayment.create({ data: { id: future, projectId: p3.id, paymentType: 'other', plannedPercent: 0, plannedAmount: '1000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  const txBefore5 = await snapshot(p3.id), off = await financeCredits.offsetClientCreditToStage(credit3.id, { stageId: future, amount: 500, idempotencyKey: `${RUN}-t05-offset-key`, description: 'T05 offset' }, actorId)
  const after5 = await snapshot(p3.id), stage5 = await root.projectPayment.findUniqueOrThrow({ where: { id: future } })
  assert(off.creditRemainingKopecks === '0' && after5.tx === txBefore5.tx && after5.rev === txBefore5.rev && after5.cost === txBefore5.cost && after5.credits[0].remainingKopecks === 0n && after5.credits[0].status === 'CLOSED' && stage5.receivedAmount.toString() === '0' && await root.financeCreditMovement.count({ where: { creditId: credit3.id, kind: 'OFFSET' } }) === 1, 'T05 offset no cash/no PNL and cash received unchanged')
  const offReplay = await financeCredits.offsetClientCreditToStage(credit3.id, { stageId: future, amount: 500, idempotencyKey: `${RUN}-t05-offset-key`, description: 'T05 offset' }, actorId)
  assert(offReplay.replay === true && offReplay.movementId === off.movementId && await root.financeCreditMovement.count({ where: { creditId: credit3.id } }) === 1, 'T08 offset replay same movement')
  console.log('C53_T05_OFFSET_NO_CASH_PASS')
  st = await projectPayments.recordPayment(future, { amount: 500, paymentMethod: 'bank', idempotencyKey: `${RUN}-t06-direct-after-offset-key` }, actorId)
  assert(st.receivedAmount.toString() === '500' && st.status === 'paid', 'T06 direct500 after offset500 completes stage1000')
  let covered = ''; try { await projectPayments.recordPayment(future, { amount: 100, paymentMethod: 'bank', idempotencyKey: `${RUN}-t06-overpay-after-offset-key` }, actorId) } catch (e) { covered = String(e) }
  assert(covered.length > 0 && await root.transaction.count({ where: { projectId: p3.id } }) === 2, 'T06 another direct payment after offset+direct covered denied no new transaction')
  console.log('C53_T06_DIRECT_AFTER_OFFSET_AND_CAPACITY_PASS')
  // T09 revoked actor cannot record or offset, no rows.
  const p9 = await fixture('t09', '5000.00', [[`${RUN}-t09-stage`, '5000.00']]); const k9 = `${RUN}-t09-payment-key`
  await root.user.update({ where: { id: actorId }, data: { isActive: false } })
  let denied = ''; try { await projectPayments.recordPayment(p9.stages[0], { amount: 5000, idempotencyKey: k9 }, actorId) } catch (e) { denied = String(e) }
  assert(denied.length > 0 && await root.transaction.count({ where: { projectId: p9.id } }) === 0 && await root.financeCashDocument.count({ where: { projectId: p9.id } }) === 0, 'T09 revoked actor denied no cash rows')
  await root.user.update({ where: { id: actorId }, data: { isActive: true } })
  console.log('C53_T09_REVOKED_AUTHORITY_PASS')
  console.log('FIN_C53_DB PASS')
}
main().catch(e => { console.error('FIN_C53 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
