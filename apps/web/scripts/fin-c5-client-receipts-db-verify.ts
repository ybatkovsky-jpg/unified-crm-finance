/** FIN-C.5.3 client receipts / allocation / credits / offsets. Real disposable PostgreSQL. */
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { projectPayments } from '@/lib/db/project-payments'
import { financeCredits } from '@/lib/db/finance-credits'
import { disconnectPrisma } from '@/lib/db/prisma'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { receivablePositions } from '@/lib/db/receivable-positions'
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
  assert(off.creditRemainingKopecks === '0' && after5.tx === txBefore5.tx && after5.rev === txBefore5.rev && after5.cost === txBefore5.cost && after5.credits[0].remainingKopecks === 0n && after5.credits[0].status === 'CLOSED' && stage5.receivedAmount.toString() === '0' && stage5.status === 'partial' && await root.financeCreditMovement.count({ where: { creditId: credit3.id, kind: 'OFFSET' } }) === 1, 'T05 partial offset marks partial, no cash/no PNL and cash received unchanged')
  const offReplay = await financeCredits.offsetClientCreditToStage(credit3.id, { stageId: future, amount: 500, idempotencyKey: `${RUN}-t05-offset-key`, description: 'T05 offset' }, actorId)
  assert(offReplay.replay === true && offReplay.movementId === off.movementId && await root.financeCreditMovement.count({ where: { creditId: credit3.id } }) === 1, 'T08 offset replay same movement')
  console.log('C53_T05_OFFSET_NO_CASH_PASS')
  st = await projectPayments.recordPayment(future, { amount: 500, paymentMethod: 'bank', idempotencyKey: `${RUN}-t06-direct-after-offset-key` }, actorId)
  assert(st.receivedAmount.toString() === '500' && st.status === 'paid', 'T06 direct500 after offset500 completes stage1000')
  const pure = await projectPayments.recordPayment(future, { amount: 100, paymentMethod: 'bank', idempotencyKey: `${RUN}-t06-pure-overpay-after-covered-key` }, actorId)
  const pureCredits = await root.financeCredit.findMany({ where: { projectId: p3.id, status: 'OPEN' } })
  assert(pure.receivedAmount.toString() === '500' && pure.status === 'paid' && pureCredits.length === 1 && pureCredits[0].originalKopecks === 10_000n && pureCredits[0].remainingKopecks === 10_000n && await root.transaction.count({ where: { projectId: p3.id } }) === 3, 'T06 covered stage accepts pure excess100 as credit without changing stage cash/terms')
  console.log('C53_T06_DIRECT_AFTER_OFFSET_AND_PURE_OVERPAYMENT_PASS')
  // T09 revoked actor cannot record or offset, no rows.
  const p9 = await fixture('t09', '5000.00', [[`${RUN}-t09-stage`, '5000.00']]); const k9 = `${RUN}-t09-payment-key`
  await root.user.update({ where: { id: actorId }, data: { isActive: false } })
  let denied = ''; try { await projectPayments.recordPayment(p9.stages[0], { amount: 5000, idempotencyKey: k9 }, actorId) } catch (e) { denied = String(e) }
  assert(denied.length > 0 && await root.transaction.count({ where: { projectId: p9.id } }) === 0 && await root.financeCashDocument.count({ where: { projectId: p9.id } }) === 0, 'T09 revoked actor denied no cash rows')
  await root.user.update({ where: { id: actorId }, data: { isActive: true } })
  console.log('C53_T09_REVOKED_AUTHORITY_PASS')
  // T07 concurrent direct payment and credit offset on same future stage (F3 serializes; both valid).
  const p7 = await fixture('t07', '5000.00', [[`${RUN}-t07-a`, '3000.00'], [`${RUN}-t07-b`, '2000.00']])
  await projectPayments.recordPayment(p7.stages[0], { amount: 3500, paymentMethod: 'bank', idempotencyKey: `${RUN}-t07-seed-key` }, actorId)
  const c7 = await root.financeCredit.findFirstOrThrow({ where: { projectId: p7.id } })
  const race7 = await Promise.allSettled([
    projectPayments.recordPayment(p7.stages[1], { amount: 1500, paymentMethod: 'bank', idempotencyKey: `${RUN}-t07-direct-key` }, actorId),
    financeCredits.offsetClientCreditToStage(c7.id, { stageId: p7.stages[1], amount: 500, idempotencyKey: `${RUN}-t07-offset-key` }, actorId),
  ])
  const stage7 = await root.projectPayment.findUniqueOrThrow({ where: { id: p7.stages[1] } }), c7after = await root.financeCredit.findUniqueOrThrow({ where: { id: c7.id } })
  const used7 = await root.financeCreditMovement.aggregate({ where: { targetPaymentId: p7.stages[1] }, _sum: { amountKopecks: true } })
  assert(race7.every(r => r.status === 'fulfilled') && stage7.receivedAmount.toString() === '1500' && stage7.status === 'paid' && c7after.remainingKopecks === 0n && c7after.status === 'CLOSED' && used7._sum.amountKopecks === 50_000n && await root.transaction.count({ where: { projectId: p7.id } }) === 2, `T07 concurrent direct1500+offset500 settle stage2000 without double cash ${race7.map(r => r.status).join('/')}`)
  console.log('C53_T07_CONCURRENT_DIRECT_AND_OFFSET_PASS')
  // T10 closed period rejects whole receipt command and rolls back all rows.
  const p10 = await fixture('t10', '5000.00', [[`${RUN}-t10-stage`, '5000.00']]); const pre10 = (await snapshot(p10.id)).tx
  const period10 = vladivostokBusinessPeriod(now).periodKey
  const cp10 = await root.periodClose.upsert({ where: { period: period10 }, update: { isClosed: true, closedAt: now, closedBy: actorId }, create: { id: `${RUN}-t10-close`, period: period10, isClosed: true, closedAt: now, closedBy: actorId, updatedAt: now } })
  let closedErr = ''; try { await projectPayments.recordPayment(p10.stages[0], { amount: 5000, paymentMethod: 'bank', idempotencyKey: `${RUN}-t10-closed-key` }, actorId) } catch (e) { closedErr = String(e) }
  assert(closedErr.length > 0 && await root.transaction.count({ where: { projectId: p10.id } }) === pre10 && await root.financeCashDocument.count({ where: { projectId: p10.id } }) === 0 && await root.financialCommand.count({ where: { projectId: p10.id } }) === 0 && (await root.projectPayment.findUniqueOrThrow({ where: { id: p10.stages[0] } })).receivedAmount.toString() === '0', 'T10 closed period full rollback')
  await periodCloses.reopen(cp10.id, { reason: 'C53 T10 cleanup' }, actorId)
  console.log('C53_T10_CLOSED_PERIOD_FULL_ROLLBACK_PASS')
  // T12 legacy manual payment remains unchanged and same-key replay returns it without duplicate.
  const p12 = await fixture('t12', '5000.00', [[`${RUN}-t12-stage`, '5000.00']]); const legacyTx = `${RUN}-t12-legacy-tx`, legacyKey = `${RUN}-t12-legacy-key`
  await root.transaction.create({ data: { id: legacyTx, projectId: p12.id, categoryId: `${RUN}-income`, createdBy: actorId, date: now, amount: '5000.00', type: 'income', status: 'confirmed', source: 'manual', externalId: `client-payment:${p12.stages[0]}:${legacyKey}`, paymentType: 'other', updatedAt: now } })
  await root.projectPayment.update({ where: { id: p12.stages[0] }, data: { receivedAmount: '5000.00', transactionId: legacyTx, status: 'paid', receivedAt: now } })
  const old12 = await root.transaction.findUniqueOrThrow({ where: { id: legacyTx } })
  st = await projectPayments.recordPayment(p12.stages[0], { amount: 5000, paymentMethod: 'bank', idempotencyKey: legacyKey }, actorId)
  assert(st.transactionId === legacyTx && (await root.transaction.findUniqueOrThrow({ where: { id: legacyTx } })).source === 'manual' && await root.transaction.count({ where: { projectId: p12.id } }) === 1 && await root.financeCashDocument.count({ where: { projectId: p12.id } }) === 0 && (await root.transaction.findUniqueOrThrow({ where: { id: legacyTx } })).externalId === old12.externalId, 'T12 legacy manual untouched, replay no duplicate/reclassification')
  console.log('C53_T12_LEGACY_PAYMENT_COMPATIBLE_NO_RECLASSIFICATION_PASS')
  // T13 receipt may earn once; offset creates no cash/no second bonus accrual.
  const p13 = await fixture('t13', '100000.00', [[`${RUN}-t13-stage`, '100000.00']])
  const actorObj: any = { id: actorId, email: `${RUN}@invalid`, name: 'C53 admin', roleCodes: ['admin'], isActive: true }
  const a13 = await acceptanceActs.create(p13.id, {}, actorObj), ob13 = await financeRecognition.createObligation(p13.id, { code: `OB-${p13.id}`, amountKopecks: '10000000' }, actorObj)
  await financeRecognition.createAllocation(p13.id, { acceptanceActId: a13.data.id, obligationId: ob13.id, amountKopecks: '10000000' }, actorObj)
  await acceptanceActs.sign(a13.data.id, {}, actorObj)
  await root.designerBonus.create({ data: { id: `${RUN}-t13-bonus`, projectId: p13.id, designerId: actorId, percent: 0.1, amount: '100.00', status: 'pending', updatedAt: now } })
  await projectPayments.recordPayment(p13.stages[0], { amount: 110000, paymentMethod: 'bank', idempotencyKey: `${RUN}-t13-overpay-key` }, actorId)
  const bonusBefore = await root.costEvent.findMany({ where: { projectId: p13.id, sourceType: 'DESIGNER_BONUS_EARNED' } }), c13 = await root.financeCredit.findFirstOrThrow({ where: { projectId: p13.id } })
  const future13 = `${RUN}-t13-future`; await root.projectPayment.create({ data: { id: future13, projectId: p13.id, paymentType: 'other', plannedPercent: 0, plannedAmount: '20000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  assert(bonusBefore.length === 1, 'T13 receipt earned exactly one bonus accrual')
  await financeCredits.offsetClientCreditToStage(c13.id, { stageId: future13, amount: 1000, idempotencyKey: `${RUN}-t13-offset-key` }, actorId)
  assert((await root.costEvent.count({ where: { projectId: p13.id, sourceType: 'DESIGNER_BONUS_EARNED' } })) === bonusBefore.length && await root.transaction.count({ where: { projectId: p13.id } }) === 1 && await root.designerBonusQualification.count({ where: { projectId: p13.id } }) === 1, 'T13 offset no new Transaction/no repeated bonus accrual')
  console.log('C53_T13_OFFSET_NO_REPEATED_BONUS_ACCRUAL_PASS')
  const cov7 = await projectPayments.getCoverage(p7.id)
  assert(cov7.total === 5000 && cov7.received === 5000 && cov7.percent === 100 && cov7.fullyPaid === true, `RT02 coverage includes cash1500+offset500 =>100%, got ${JSON.stringify(cov7)}`)
  console.log('C53_RT02_COVERAGE_DIRECT_PLUS_OFFSET_100_PERCENT_PASS')
  const pos7 = await receivablePositions.getProjectPosition(p7.id)
  const posB7 = pos7?.schedule.find(s => s.id === p7.stages[1])
  assert(!!pos7 && !!posB7 && posB7.offsetKopecks === '50000' && posB7.outstandingKopecks === '0' && posB7.bucket === 'paid' && pos7.contractualOverdueKopecks === '0' && pos7.dueTodayKopecks === '0', 'RT03 C4 subtracts offset, covered stage paid and no false overdue')
  console.log('C53_RT03_C4_OFFSET_COVERAGE_NO_FALSE_OVERDUE_PASS')
  let updErr: any = null; try { await projectPayments.update(p7.stages[1], { plannedAmount: 2500 }) } catch (e) { updErr = e }
  const bAfter = await root.projectPayment.findUniqueOrThrow({ where: { id: p7.stages[1] } })
  assert(!!updErr && bAfter.plannedAmount.toString() === '2000' && bAfter.paymentType === 'other', 'RT04 stage amount/type change denied after offset')
  let delErr: any = null; try { await projectPayments.delete(p7.stages[1]) } catch (e) { delErr = e }
  assert(!!delErr && delErr.constructor?.name === 'ConflictError' && await root.projectPayment.count({ where: { id: p7.stages[1] } }) === 1, `RT05 delete stage with offset controlled ConflictError got ${delErr?.constructor?.name}: ${delErr?.message}`)
  console.log('C53_RT04_RT05_STAGE_TERMS_PROTECTED_AND_DELETE_DOMAIN_ERROR_PASS')
  const p38=await fixture('rt08-key', '5000.00', [[`${RUN}-rt08-stage`, '1000.00']]); let noKey=''
  try{await projectPayments.recordPayment(p38.stages[0], {amount:1100,paymentMethod:'bank'}, actorId)}catch(e){noKey=String(e)}
  assert(noKey.length>0 && await root.transaction.count({where:{projectId:p38.id}})===0 && await root.financeCashDocument.count({where:{projectId:p38.id}})===0 && await root.financialCommand.count({where:{projectId:p38.id}})===0, 'RT08 excess receipt without idempotency key denied before rows')
  await projectPayments.recordPayment(p38.stages[0], {amount:1100,paymentMethod:'bank',idempotencyKey:`${RUN}-rt08-keyed-overpay`}, actorId)
  let pureNoKey=''
  try{await projectPayments.recordPayment(p38.stages[0], {amount:50,paymentMethod:'bank'}, actorId)}catch(e){pureNoKey=String(e)}
  assert(pureNoKey.length>0 && await root.transaction.count({where:{projectId:p38.id}})===1 && await root.financeCredit.count({where:{projectId:p38.id}})===1, 'RT08 pure overpayment of already covered stage also requires key')
  console.log('C53_RT08_EXCESS_ALWAYS_REQUIRES_IDEMPOTENCY_KEY_PASS')
  const pd7=await fixture('rt07-delete', '5000.00', [[`${RUN}-rt07-a`, '3000.00'], [`${RUN}-rt07-target`, '2000.00']])
  await projectPayments.recordPayment(pd7.stages[0], {amount:3500,paymentMethod:'bank',idempotencyKey:`${RUN}-rt07-seed-key`}, actorId)
  const cd7=await root.financeCredit.findFirstOrThrow({where:{projectId:pd7.id}})
  const raceDel=await Promise.allSettled([projectPayments.delete(pd7.stages[1]), financeCredits.offsetClientCreditToStage(cd7.id,{stageId:pd7.stages[1],amount:500,idempotencyKey:`${RUN}-rt07-offset-key`},actorId)])
  const stageRemains=await root.projectPayment.count({where:{id:pd7.stages[1]}}), moves=await root.financeCreditMovement.count({where:{creditId:cd7.id}})
  const okDelete=raceDel[0].status==='fulfilled'&&stageRemains===0&&moves===0, okOffset=raceDel[1].status==='fulfilled'&&stageRemains===1&&moves===1
  assert((okDelete||okOffset)&&raceDel.filter(r=>r.status==='fulfilled').length===1, `RT07 concurrent delete+offset atomic one winner outcomes=${raceDel.map(r=>r.status).join('/')} stage=${stageRemains} moves=${moves}`)
  console.log(`C53_RT07_CONCURRENT_DELETE_OFFSET_ATOMIC_PASS winner=${okOffset?'offset':'delete'}`)
  // RT01 fresh authority on replay: remove actor's role after original command; replay must not disclose stored result.
  await root.userRole.deleteMany({ where: { userId: actorId } })
  let replayDenied = ''; const txBeforeReplay = await root.transaction.count({ where: { projectId: p1.id } })
  try { await projectPayments.recordPayment(p1.stages[0], { amount: 1000, paymentMethod: 'bank', idempotencyKey: k1, description: 'T01 partial' }, actorId) } catch (e) { replayDenied = String(e) }
  assert(replayDenied.length > 0 && await root.transaction.count({ where: { projectId: p1.id } }) === txBeforeReplay && await root.financialCommand.count({ where: { projectId: p1.id } }) === 1, 'RT01 replay denied after fresh authority revoked, no rows/leak')
  console.log('C53_RT01_REPLAY_FRESH_AUTHORITY_REQUIRED_PASS')
  console.log('FIN_C53_DB PASS')
}
main().catch(e => { console.error('FIN_C53 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
