/** C6-PERF-02 PERF-19 mixed load: concurrent receipt payments, approved client refunds, act signs releasing WIP→COGS. */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { financeCredits } from '@/lib/db/finance-credits'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { disconnectPrisma } from '@/lib/db/prisma'
import { periodCloses } from '@/lib/db/period-closes'
import { cashflowPayments } from '@/lib/db/cashflow-payments'
import { transactions } from '@/lib/db/transactions'
import { confirmMatch } from '@/lib/finance/matching-engine'
import { purchaseRequests } from '@/lib/db/purchase-requests'
import { exactJson } from '@/lib/api/exact-json'
import { DESIGNER_BONUS_RECONCILE_TOPIC, processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { deepStrictEqual, rejects } from 'node:assert/strict'
const root = new PrismaClient(), RUN = process.env.C6_PERF02X_RUN || `c6perf02x-${Date.now()}`, now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const actor: any = { id: adminId, email: `${adminId}@invalid`, name: 'C6 PERFX admin', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_PERF02X_ASSERT: ${m}`) }
function err(e: unknown) { return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 220) }
let seq = 0; const key = (tag: string) => `${RUN}-${tag}-${++seq}`
async function snapshot() {
  const rows = await Promise.all([
    root.projectPayment.findMany(), root.financialCommand.findMany(), root.transaction.findMany(),
    root.approvalRequest.findMany(), root.financeCashDocument.findMany(), root.projectPaymentRefund.findMany(),
    root.financeCredit.findMany(), root.financeCreditMovement.findMany(), root.auditLog.findMany(),
    root.revenueRecognition.findMany(), root.costRecognition.findMany(), root.costEvent.findMany(),
    root.acceptanceAllocation.findMany(), root.contractObligation.findMany(), root.periodClose.findMany(),
    root.cashFlowPayment.findMany(),
  ])
  return rows.map(table => table.map(row => JSON.stringify(row, (_, v) => typeof v === 'bigint' ? String(v) : v)).sort())
}

// Hold the stage first only in this test session. PostgreSQL must abort the
// application transaction, which already owns U0 and waits on our stage.
async function verifyRollback(stage: string, pay: () => Promise<unknown>) {
  const before = await snapshot()
  await root.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL deadlock_timeout = '10s'")
    await tx.$queryRaw`SELECT id FROM "ProjectPayment" WHERE id=${stage} FOR UPDATE`
    const failure = rejects(pay, /40P01|deadlock detected|P2034/)
    const deadline = Date.now() + 3000
    while (true) {
      const [row] = await tx.$queryRaw<Array<{ blocked: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`
      if (row.blocked) break
      assert(Date.now() < deadline, 'receipt did not wait for stage')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    await Promise.all([failure, tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`])
  }, { timeout: 15000 })
  deepStrictEqual(await snapshot(), before)
  console.log('DL rollback verified, retrying same key in mixed batch')
}

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '')
  assert(['127.0.0.1', 'localhost'].includes(url.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(url.pathname)
    && !url.search && !url.hash, 'requires isolated local fin_dl_test_* database')
  const [db] = await root.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`
  assert('/' + db.name === url.pathname && await root.project.count() === 0, 'expected empty test database')
  console.log(`FIN_C6_PERF02_MIXED START ${RUN}`)
  for (const [id, code] of [[adminId, 'admin'], [dirId, 'director']] as const) { await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C6 PERFX ${code}`, updatedAt: now } }); await root.user.create({ data: { id, email: `${id}@invalid`, name: `C6 PERFX ${code}`, passwordHash: 'not-login', updatedAt: now } }); await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${code}` } }) }
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C6 PERFX income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C6 PERFX expense', type: 'expense', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 PERFX', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6PX-${RUN}`.slice(0, 120), contactId, title: 'C6 PERFX', amount: '1000000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6PX-${id}`, name: 'C6 PERFX', contractId, contactId, contractAmount: '1000000.00', managerId: adminId, updatedAt: now } })
  const receiptStages: string[] = [], refundStages: string[] = [], acts: Array<{ sid: string; actId: string }> = [], refunds: Array<{ sid: string; approvalId: string; amountKopecks: number; description: string }> = []
  for (let i = 0; i < 4; i++) { const sid = `${id}-receipt-${i}`; await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } }); receiptStages.push(sid) }
  for (let i = 0; i < 4; i++) { const sid = `${id}-refund-${i}`; await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } }); await projectPayments.recordPayment(sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: key(`refund-prepay-${i}`), description: 'C6 PERFX refund prepay' }, adminId); refundStages.push(sid) }
  for (let i = 0; i < 4; i++) { const act = await acceptanceActs.createAdditional(id, `C6PX-ACT-${i}-${RUN}`.slice(0, 120), {}, actor); const ob = await financeRecognition.createObligation(id, { code: `C6PX-OB-${i}-${RUN}`.slice(0, 100), amountKopecks: '1000000' }, actor); const alloc = await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '1000000' }, actor); await financeCost.recordCost(id, key(`wip-${i}`), { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-wip-${i}`, amountKopecks: '400000' }, actor); acts.push({ sid: `${id}-sign-${i}`, actId: act.data.id }) }
  for (let i = 0; i < 4; i++) { const desc = `C6 PERFX refund ${i}`; const req = await requestClientRefundApproval({ projectId: id, amount: 1000, creditRefund: 0, directRefunds: [{ stageId: refundStages[i], amountKopecks: 100000 }], description: desc }, adminId); await decideFinancialApproval(req.id, 'approved', dirId); refunds.push({ sid: refundStages[i], approvalId: req.id, amountKopecks: 100000, description: desc }) }
  const receiptKeys = receiptStages.map((_, i) => key(`mix-receipt-${i}`))
  const refundKeys = refunds.map((_, i) => key(`mix-refund-${i}`))
  const refund = (i: number, description = refunds[i].description) => financeCredits.refundClientAdvance({
    amount: 1000, directRefunds: [{ stageId: refunds[i].sid, amountKopecks: refunds[i].amountKopecks }],
    idempotencyKey: refundKeys[i], approvalId: refunds[i].approvalId, description,
  }, adminId)
  const jobs = [
    ...receiptStages.map((sid, i) => ({ kind: 'receipt', run: () => projectPayments.recordPayment(sid, { amount: 1000, paymentMethod: 'bank', idempotencyKey: receiptKeys[i], description: 'C6 PERFX receipt' }, adminId) })),
    ...acts.map(a => ({ kind: 'sign', run: () => acceptanceActs.sign(a.actId, {}, actor) })),
    ...refunds.map((_, i) => ({ kind: 'refund', run: () => refund(i) })),
  ]
  const only = process.env.C6_PERF02X_ONLY, selected = only ? jobs.filter(j => j.kind === only) : jobs
  assert(selected.length, 'unknown job filter')
  if (!only || only === 'refund') {
    const before = await snapshot()
    await rejects(refund(0, 'changed description'), /план возврата изменились/)
    deepStrictEqual(await snapshot(), before)
    console.log('DL mismatched refund rejected, snapshot unchanged')
  }
  if (!only && process.env.C6_FORCE_DEADLOCK === '1') await verifyRollback(receiptStages[0], jobs[0].run)
  console.log(`PERF02_MIXED_JOBS receipts=${receiptStages.length} refunds=${refunds.length} sign_with_WIP=${acts.length} total=${jobs.length} only=${only || 'all'} selected=${selected.length}`)
  const t = Date.now(); const res = await Promise.allSettled(selected.map(j => { const s = Date.now(); return j.run().then(v => ({ v, s })).catch(e => { const er: any = e; er.__latency = Date.now() - s; throw er }) })); const ms = Date.now() - t
  const outcome: Record<string, { ok: number; fail: number }> = {}
  res.forEach((r, i) => { const k = selected[i].kind; outcome[k] ??= { ok: 0, fail: 0 }; if (r.status === 'fulfilled') outcome[k].ok++; else { outcome[k].fail++; console.log(`PERF02_MIXED_FAIL kind=${k} error=${err((r as PromiseRejectedResult).reason)}`) } })
  const rev = await root.revenueRecognition.aggregate({ where: { projectId: id, entryType: 'ORIGINAL' }, _sum: { amountKopecks: true } })
  const cogs = await root.costRecognition.groupBy({ by: ['location'], where: { projectId: id }, _sum: { amountKopecks: true } })
  const tx = await root.transaction.count({ where: { projectId: id, type: 'income', status: 'confirmed', deletedAt: null } })
  const refundDocs = await root.financeCashDocument.count({ where: { projectId: id, kind: 'CLIENT_REFUND' } })
  console.log(`PERF02_MIXED_RESULT elapsedMs=${ms} outcome=${JSON.stringify(outcome)} incomeTx=${tx} refundDocs=${refundDocs} revenue=${String(rev._sum.amountKopecks ?? 0n)} costByLocation=${JSON.stringify(cogs.map(c => ({ l: c.location, s: String(c._sum.amountKopecks ?? 0n) })))}`)
  assert(res.every(r => r.status === 'fulfilled'), 'one or more mixed jobs failed')
  const count = (kind: string) => outcome[kind]?.ok ?? 0
  assert(tx === 4 + count('receipt') && refundDocs === count('refund'), 'cash totals')
  assert((rev._sum.amountKopecks ?? 0n) === BigInt(count('sign')) * 1000000n, 'revenue total')
  for (const [i, sid] of receiptStages.entries()) {
    const stage = await root.projectPayment.findUniqueOrThrow({ where: { id: sid } })
    assert(stage.receivedAmount.equals(count('receipt') ? 1000 : 0), 'receipt amount ' + sid)
    if (count('refund')) {
      const r = refunds[i]
      const approval = await root.approvalRequest.findUniqueOrThrow({ where: { id: r.approvalId } })
      const link = await root.projectPaymentRefund.findMany({ where: { targetPaymentId: r.sid } })
      assert(approval.status === 'consumed' && link.length === 1 && link[0].commandKey === approval.consumedCommandKey
        && link[0].amountKopecks === 100000n, 'refund allocation ' + r.sid)
      const refunded = await root.projectPayment.findUniqueOrThrow({ where: { id: r.sid } })
      assert(refunded.receivedAmount.equals(0), 'refund stage balance')
    }
    if (count('sign')) {
      const revenue = await root.revenueRecognition.findMany({ where: { acceptanceActId: acts[i].actId } })
      assert(revenue.length === 1 && revenue[0].amountKopecks === 1000000n, 'act revenue')
      const costs = await root.costRecognition.findMany({ where: { allocationId: revenue[0].allocationId } })
      deepStrictEqual(costs.map(c => c.location + ':' + c.amountKopecks).sort(), ['COGS:400000', 'WIP:-400000', 'WIP:400000'])
    }
  }
  const posted = await snapshot()
  for (const job of selected) if (job.kind !== 'sign') await job.run()
  deepStrictEqual(await snapshot(), posted)
  const staleActor = { ...actor, id: dirId, roleCodes: ['director'] }
  await root.userRole.deleteMany({ where: { userId: dirId } })
  const denied = { statusCode: 403 }
  await rejects(financeRecognition.createObligation(id, { code: 'revoked', amountKopecks: '100' }, staleActor), denied)
  await rejects(financeRecognition.createAllocation(id, {
    acceptanceActId: acts[0].actId, obligationId: 'missing', amountKopecks: '100',
  }, staleActor), denied)
  await rejects(financeCost.recordCost(id, key('revoked-cost'), {
    allocationId: 'missing', costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED',
    sourceId: 'revoked', amountKopecks: '100',
  }, staleActor), denied)
  await rejects(financeRecognition.reverseRevenue('missing', key('revoked-rev'), { reasonCode: 'test' }, staleActor), denied)
  await rejects(financeCost.reverseCostEvent('missing', key('revoked-reverse'), { reasonCode: 'test' }, staleActor), denied)
  await rejects(periodCloses.close({ period: '2026-12' }, dirId), denied)
  await rejects(periodCloses.reopen('missing', { reason: 'test' }, dirId), denied)
  const plan = { date: now, type: 'expense' as const, amount: 100 }
  const staleCorrection = { actorId: dirId, admin: true, reason: 'role revoked' }
  await rejects(cashflowPayments.create(plan, dirId), denied)
  await rejects(cashflowPayments.update('missing', plan, dirId), denied)
  await rejects(cashflowPayments.delete('missing', dirId), denied)
  await rejects(transactions.create({ ...plan, categoryId: RUN + '-expense', createdBy: dirId }), denied)
  await rejects(transactions.update('missing', { amount: 101 }, staleCorrection), denied)
  await rejects(transactions.softDelete('missing', staleCorrection), denied)
  deepStrictEqual(await snapshot(), posted)
  const taskId = key('reconcile')
  await root.financeOutbox.create({ data: {
    id: taskId, topic: DESIGNER_BONUS_RECONCILE_TOPIC, dedupeKey: taskId, availableAt: now,
    payload: { projectId: id, actorId: dirId, qualifiedAt: now.toISOString() },
  } })
  deepStrictEqual(await processPendingFinanceOutbox(), { found: 1, processed: 0 })
  const pending = await root.financeOutbox.findUniqueOrThrow({ where: { id: taskId } })
  assert(pending.status === 'PENDING' && pending.attempts === 1 && pending.lastError?.includes('Нет прав'), 'revoked outbox actor')
  deepStrictEqual(await snapshot(), posted)
  await root.userRole.create({ data: { userId: dirId, roleId: `${RUN}-role-director` } })
  await root.financeOutbox.update({ where: { id: taskId }, data: { availableAt: now } })
  deepStrictEqual(await processPendingFinanceOutbox(), { found: 1, processed: 1 })
  deepStrictEqual(await processPendingFinanceOutbox(), { found: 0, processed: 0 })
  deepStrictEqual(await snapshot(), posted)
  console.log('DL revoked actor rejected for five postings, close/reopen and outbox. Restored actor drained once.')
  const manual = await transactions.create({ ...plan, categoryId: RUN + '-expense', createdBy: adminId })
  const beforeOverride = await snapshot()
  await rejects(transactions.softDelete(manual.id, staleCorrection), /Недоступная операция/)
  deepStrictEqual(await snapshot(), beforeOverride)
  console.log('DL manual and planned payments reject revoked roles and stale administrator override')
  const bankStage = key('bank-stage'), statement = key('statement'), bankRow = key('bank-row')
  await root.projectPayment.create({ data: {
    id:bankStage, projectId:id, paymentType:'other', plannedPercent:0,
    plannedAmount:'3.00', receivedAmount:'0.00', status:'planned', updatedAt:now,
  } })
  await root.bankStatement.create({data:{id:statement,statementDate:now,updatedAt:now}})
  await root.bankTransaction.create({data:{id:bankRow,statementId:statement,transactionDate:now,
    direction:'incoming',amount:'3.04',externalId:key('bank-external'),updatedAt:now}})
  const bankResults=await Promise.all([1,2].map(()=>confirmMatch(bankRow,{projectPaymentId:bankStage},actor)))
  assert(bankResults.filter(r=>r.replayed).length===1 && bankResults[0].transactionId===bankResults[1].transactionId,'bank replay')
  const bankDoc=await root.financeCashDocument.findUniqueOrThrow({where:{transactionId:bankResults[0].transactionId}})
  assert(bankDoc.kind==='CLIENT_RECEIPT' && bankDoc.amountKopecks===304n,'bank cash receipt')
  const bankCredit=await root.financeCredit.findFirstOrThrow({where:{sourceCashDocumentId:bankDoc.id}})
  assert(bankCredit.remainingKopecks===4n,'bank credit')
  const bankPayment=await root.projectPayment.findUniqueOrThrow({where:{id:bankStage}})
  assert(bankPayment.receivedAmount.equals(3),'bank applied amount')
  console.log('DL bank receipt 3.04 posted once: 3.00 applied, 0.04 credit')
  const supplierId=key('supplier'), bomId=key('bom'), partId=key('part')
  await root.counterparty.create({data:{id:supplierId,name:'Supplier',type:'supplier',updatedAt:now}})
  await root.bOM.create({data:{id:bomId,projectId:id,updatedAt:now}})
  await root.bOMItem.create({data:{id:partId,bomId,rowNumber:1,name:'Material',quantity:10,updatedAt:now}})
  await root.bOM.update({where:{id:bomId},data:{status:'locked'}})
  const purchaseKey=key('purchase-request'), purchaseInput={
    projectId:id,supplierId,items:[{bomItemId:partId,quantity:2.5,price:20}],
  }
  const createdPurchase=await purchaseRequests.create(purchaseInput,actor,purchaseKey)
  const replayPurchase=await purchaseRequests.create(purchaseInput,actor,purchaseKey)
  deepStrictEqual(exactJson(createdPurchase),exactJson(replayPurchase))
  const purchaseSnapshot=exactJson(createdPurchase) as { PurchaseRequestItem: Array<Record<string, unknown>> }
  assert(purchaseSnapshot.PurchaseRequestItem[0].receivedQuantityMicros==='0'
    && purchaseSnapshot.PurchaseRequestItem[0].receivedValueKopecks==='0','purchase exact integer fields')
  assert(await root.purchaseRequest.count({where:{projectId:id}})===1,'purchase replay duplicate')
  console.log('DL purchase creation and replay preserve exact integer fields')
  const managerId=key('manager'), managerRole=key('manager-role')
  await root.role.create({data:{id:managerRole,code:'manager_designer',name:'Test manager',updatedAt:now}})
  await root.user.create({data:{id:managerId,email:`${managerId}@invalid`,name:'Manager',passwordHash:'not-login',updatedAt:now}})
  await root.userRole.create({data:{userId:managerId,roleId:managerRole}})
  const manager={...actor,id:managerId,roleCodes:['manager_designer']}
  const managedProject=key('managed-project'), managedContract=key('managed-contract'), managedStage=key('managed-stage')
  await root.contract.create({data:{id:managedContract,number:managedContract,contactId,title:'Managed order',amount:'1000.00',status:'signed',signedAt:now,updatedAt:now}})
  await root.project.create({data:{id:managedProject,externalNumber:managedProject,name:'Managed order',contractId:managedContract,contactId,contractAmount:'1000.00',managerId,updatedAt:now}})
  const managedAct=await acceptanceActs.create(managedProject,{},manager)
  const managedOb=await financeRecognition.createObligation(managedProject,{code:'MANAGED',amountKopecks:'100000'},actor)
  await financeRecognition.createAllocation(managedProject,{acceptanceActId:managedAct.data.id,obligationId:managedOb.id,amountKopecks:'100000'},actor)
  const bonusId=key('manager-bonus')
  await root.designerBonus.create({data:{id:bonusId,projectId:managedProject,designerId:managerId,percent:0.1,amount:'100.00',status:'pending',updatedAt:now}})
  await root.projectPayment.create({data:{id:managedStage,projectId:managedProject,paymentType:'prepayment',plannedPercent:100,plannedAmount:'1000.00',receivedAmount:'0.00',status:'planned',updatedAt:now}})
  await projectPayments.recordPayment(managedStage,{amount:1000,idempotencyKey:key('managed-receipt')},adminId)
  assert(await root.performerLiability.count({where:{costEvent:{projectId:managedProject}}})===0,'no unearned liability')
  await root.userRole.deleteMany({where:{userId:managerId}})
  await rejects(acceptanceActs.sign(managedAct.data.id,{},manager),{status:401})
  assert((await root.acceptanceAct.findUniqueOrThrow({where:{id:managedAct.data.id}})).status==='draft','revoked signing rollback')
  await root.userRole.create({data:{userId:managerId,roleId:managerRole}})
  await rejects(acceptanceActs.sign(acts[0].actId,{},manager),{statusCode:404})
  const signature=await acceptanceActs.sign(managedAct.data.id,{},manager)
  assert(signature.signedById===managerId,'authorized project manager signature')
  const earned=await root.performerLiability.findMany({where:{costEvent:{projectId:managedProject}}})
  assert(earned.length===1 && earned[0].outstandingKopecks===10000n,'manager signature accrues one earned bonus')
  console.log('DL current manager signs own act and accrues earned bonus; revoked manager denied')
  console.log('FIN_C6_PERF02_MIXED COMPLETE per-row checks and replay PASS')
}
main().catch(e => { console.error('FIN_C6_PERF02_MIXED FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
