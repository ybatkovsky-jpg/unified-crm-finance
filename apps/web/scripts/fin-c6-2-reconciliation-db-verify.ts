/** FIN-C.6.2 real-PG integration: all INV-01..INV-10 paths, read-only snapshot, refund integrityUnverified semantics. */
import { PrismaClient } from '@prisma/client'
import { disconnectPrisma } from '@/lib/db/prisma'
import { getReconciliation } from '@/lib/db/finance-reconciliation'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { financeCredits } from '@/lib/db/finance-credits'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { financeCost } from '@/lib/db/finance-cost'
import { assertNoUnverifiedPass } from '@/lib/finance/reconciliation'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient()
const RUN = process.env.C6_RECON_RUN || `c6recon-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const actor = { id: adminId, email: `${adminId}@invalid`, name: 'C6 reconciliation admin', roleCodes: ['admin'] as const, isActive: true } as any
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_RECON_ASSERT: ${m}`) }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-key` }
type F = Awaited<ReturnType<typeof getReconciliation>> extends infer R ? R extends { findings: infer X } ? X extends any[] ? X[number] : never : never : never
function one(r: NonNullable<Awaited<ReturnType<typeof getReconciliation>>>, code: string): F { const x = r.findings.filter(f => f.code === code); assert(x.length === 1, `${code} expected exactly one finding, got ${x.length}`); return x[0] }
function status(r: NonNullable<Awaited<ReturnType<typeof getReconciliation>>>, code: string, expected: string) { const f = one(r, code); assert(f.status === expected, `${code} status ${expected}, got ${f.status} ${JSON.stringify(f.reason ?? {})}`); return f }

async function main() {
  console.log(`FIN_C6_RECON START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C6 ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C6 ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C6 income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C6 expense', type: 'expense', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C6 Recon', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6-${RUN}`.slice(0, 120), contactId, title: 'C6 recon', amount: '600000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6-${id}`, name: 'C6 reconciliation project', contractId, contactId, contractAmount: '600000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '600000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await root.designerBonus.create({ data: { id: `${id}-bonus`, projectId: id, designerId: adminId, percent: 0.1, amount: '60000.00', status: 'pending', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 650000, paymentMethod: 'bank', idempotencyKey: key('receipt'), description: 'C6 receipt 650000' }, adminId)
  const act = await acceptanceActs.create(id, {}, actor)
  const ob = await financeRecognition.createObligation(id, { code: `C6-OB-${RUN}`.slice(0, 100), amountKopecks: '60000000' }, actor)
  await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '60000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  // RT01/RT02: independent COGS row in the previous calendar month; revenue is in the current month.
  const alloc = await root.acceptanceAllocation.findFirstOrThrow({ where: { acceptanceActId: act.data.id } })
  const nowV = vladivostokBusinessPeriod(now).businessDate
  const prevDate = new Date(Date.UTC(nowV.getUTCFullYear(), nowV.getUTCMonth() - 1, 15)).toISOString().slice(0, 10)
  await financeCost.recordCost(id, key('cost-previous-month'), { allocationId: alloc.id, costClass: 'OTHER_APPROVED', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-cost-prev`, amountKopecks: '6000000', businessDate: prevDate }, actor)
  const warehouseItemId = `${RUN}-item`
  await root.warehouseItem.create({ data: { id: warehouseItemId, name: 'C6 item', article: RUN.slice(0, 40), quantity: 100, reservedQty: 0, availableQty: 100, updatedAt: now } })
  await root.$transaction(tx => initializeInventoryValuation(tx as any, { warehouseItemId, actorId: adminId, entryKey: `${RUN}-opening-0001`, quantityMicros: 100_000_000n, valueKopecks: 5_000_000n }))
  const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: id, kind: 'CLIENT_OVERPAYMENT' } })
  assert(credit.originalKopecks === 5_000_000n && credit.remainingKopecks === 5_000_000n && credit.status === 'OPEN', 'fixture credit overpayment50000 OPEN')
  const liability = await root.performerLiability.findFirst({ where: { costEvent: { projectId: id } } })
  assert(!!liability, 'fixture sign auto-earned PerformerLiability for designer bonus')

  const beforeCounts = {
    tx: await root.transaction.count(), credit: await root.financeCredit.count(), mv: await root.financeCreditMovement.count(),
    audit: await root.auditLog.count(), commands: await root.financialCommand.count(), outbox: await root.financeOutbox.count(),
  }
  const initial = await getReconciliation({})
  assert(!!initial && initial.scope.kind === 'COMPANY', 'company reconciliation result')
  assert(initial!.snapshot.isolation === 'RepeatableRead' && initial!.snapshot.readOnly === true, 'snapshot metadata')
  assert(initial!.findings.length === 10, `10 INV codes, got ${initial!.findings.length}`)
  assert(status(initial!, 'INV-01', 'INSUFFICIENT_DATA').integrityUnverified === false, 'INV-01 missing approved opening is INSUFFICIENT_DATA, not zero/PASS')
  assert(status(initial!, 'INV-02', 'PASS').differenceKopecks === '0', 'INV-02 gross profit reconciles')
  assert(status(initial!, 'INV-03', 'PASS').expectedKopecks === '65000000', 'INV-03 gross client receipts650000')
  status(initial!, 'INV-04', 'PASS')
  assert(status(initial!, 'INV-05', 'PASS').actualKopecks === '5000000', 'INV-05 credit remaining50000')
  assert(status(initial!, 'INV-06', 'PASS').actualKopecks === '5000000', 'INV-06 opening stock value50000 counted once')
  const inv6 = one(initial!, 'INV-06'); assert(inv6.expectedQuantityMicros === '100000000' && inv6.actualQuantityMicros === '100000000' && inv6.differenceQuantityMicros === '0', 'INV-06 quantity micros are separate from money fields and reconcile')
  status(initial!, 'INV-07', 'NOT_APPLICABLE')
  assert(status(initial!, 'INV-08', 'PASS').actualKopecks === '6000000', 'INV-08 designer liability60000 equals ACCRUE ledger')
  assert(status(initial!, 'INV-09', 'PASS').integrityUnverified === false, 'INV-09 stage650000/planned600000 paid, no refund history')
  status(initial!, 'INV-10', 'NOT_APPLICABLE')
  assert(initial!.summary.pass === 7 && initial!.summary.insufficientData === 1 && initial!.summary.notApplicable === 2, `initial summary ${JSON.stringify(initial!.summary)}`)
  assertNoUnverifiedPass(initial!.findings)
  // Historical slice: no false PASS/VIOLATION against cumulative/current projections (C62-R01/R03/R08).
  const curMonth = vladivostokBusinessPeriod(new Date()).periodKey
  const hist = await getReconciliation({ projectId: id, period: curMonth })
  assert(status(hist!, 'INV-02', 'HISTORICAL_LIMITATION').actualKopecks === null && one(hist!, 'INV-02').differenceKopecks === null, 'INV-02 period historical => HISTORICAL_LIMITATION actual=null')
  assert(status(hist!, 'INV-03', 'HISTORICAL_LIMITATION').actualKopecks === null && status(hist!, 'INV-04', 'HISTORICAL_LIMITATION').actualKopecks === null, 'INV-03/04 historical actual=null, never actual=expected')
  assert(status(hist!, 'INV-05', 'HISTORICAL_LIMITATION').actualKopecks === null, 'INV-05 historical does not compare stored current remaining')
  status(hist!, 'INV-09', 'HISTORICAL_LIMITATION')
  const pagedA = await getReconciliation({ limit: 2, offset: 0 }), pagedB = await getReconciliation({ limit: 2, offset: 0 })
  assert(pagedA!.findings.length === 2 && pagedA!.pagination.totalFindings === 10 && pagedA!.summary.pass + pagedA!.summary.violation + pagedA!.summary.historicalLimitation + pagedA!.summary.insufficientData + pagedA!.summary.notApplicable === 2, 'limit/offset page: summary of page, totalFindings full')
  assert(pagedA!.totalSummary.pass === 7 && pagedA!.totalSummary.notApplicable === 2, 'totalSummary describes full report')
  assert(JSON.stringify(pagedA!.findings.map(f => f.code)) === JSON.stringify(pagedB!.findings.map(f => f.code)), 'deterministic finding ordering for identical snapshot')
  let futureErr = ''; try { await getReconciliation({ asOf: '2999-01-01' }) } catch (e) { futureErr = e instanceof Error ? e.message : String(e) }
  assert(futureErr.includes('будущ'), 'future asOf rejected')
  let beforePeriodErr = ''; try { await getReconciliation({ period: curMonth, asOf: '2020-01-01' }) } catch (e) { beforePeriodErr = e instanceof Error ? e.message : String(e) }
  assert(beforePeriodErr.includes('раньше'), 'asOf before period start rejected')

  // Read-only: no writes in all checked financial/audit/outbox tables.
  const afterCounts = {
    tx: await root.transaction.count(), credit: await root.financeCredit.count(), mv: await root.financeCreditMovement.count(),
    audit: await root.auditLog.count(), commands: await root.financialCommand.count(), outbox: await root.financeOutbox.count(),
  }
  assert(JSON.stringify(beforeCounts) === JSON.stringify(afterCounts), 'reconciliation performed no writes (counts unchanged)')

  // Direct client refund5000 creates real refund history: INV-09 and INV-10 must NOT PASS while C6-SEC-01 is open.
  const req = await requestClientRefundApproval({ projectId: id, amount: 5000, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 500_000 }], description: 'C6 refund5000' }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  await financeCredits.refundClientAdvance({ amount: 5000, directRefunds: [{ stageId, amountKopecks: 500_000 }], idempotencyKey: key('refund'), approvalId: req.id, description: 'C6 refund5000' }, adminId)
  const after = await getReconciliation({ projectId: id })
  assert(!!after && after.scope.kind === 'PROJECT', 'project reconciliation result')
  assert(status(after!, 'INV-03', 'PASS').expectedKopecks === '64500000', 'INV-03 net client receipts645000 after refund5000')
  status(after!, 'INV-04', 'PASS')
  status(after!, 'INV-02', 'PASS')
  status(after!, 'INV-05', 'PASS')
  const inv9 = one(after!, 'INV-09'); assert(inv9.status === 'HISTORICAL_LIMITATION' && inv9.integrityUnverified === true, `INV-09 after refund history must be HISTORICAL_LIMITATION unverified, got ${inv9.status}`)
  const inv10 = one(after!, 'INV-10'); assert(inv10.status === 'HISTORICAL_LIMITATION' && inv10.integrityUnverified === true && inv10.differenceKopecks === '0', 'INV-10 after refund doc: sum matches but integrityUnverified and no PASS')
  assert(inv9.registryRefs.some(r => r.registry === 'ProjectPaymentRefund') && inv10.registryRefs.some(r => r.registry === 'FinanceCashDocument'), 'findings contain concrete registry refs')
  assertNoUnverifiedPass(after!.findings)
  assert(one(after!, 'INV-01').status === 'NOT_APPLICABLE' && one(after!, 'INV-06').status === 'NOT_APPLICABLE', 'project scope marks company-only INV-01/INV-06 not applicable')

  let invalid = ''; try { await getReconciliation({ period: '2026-13' }) } catch (e) { invalid = e instanceof Error ? e.message : String(e) }
  assert(invalid.includes('ГГГГ-ММ'), 'invalid period rejected')
  // RT02: monthly negative cash turnover caused by a refund in a later month is not itself a VIOLATION.
  const id2 = `${RUN}-project-rt02`, contractId2 = `${id2}-contract`, stageId2 = `${id2}-stage`
  await root.contract.create({ data: { id: contractId2, number: `C6RT02-${RUN}`.slice(0, 120), contactId, title: 'C6 RT02', amount: '10000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: id2, externalNumber: `C6RT02-${id2}`, name: 'C6 RT02 refund in later month', contractId: contractId2, contactId, contractAmount: '10000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId2, projectId: id2, paymentType: 'other', plannedPercent: 0, plannedAmount: '10000.00', receivedAmount: '5000.00', status: 'partial', receivedAt: null, updatedAt: now } })
  const req2 = await requestClientRefundApproval({ projectId: id2, amount: 1000, creditRefund: 0, directRefunds: [{ stageId: stageId2, amountKopecks: 100_000 }], description: 'C6 RT02 later-month refund' }, adminId)
  await decideFinancialApproval(req2.id, 'approved', dirId)
  await financeCredits.refundClientAdvance({ amount: 1000, directRefunds: [{ stageId: stageId2, amountKopecks: 100_000 }], idempotencyKey: key('rt02-refund'), approvalId: req2.id, description: 'C6 RT02 later-month refund' }, adminId)
  const rt02Month = await getReconciliation({ projectId: id2, period: curMonth }), rt02All = await getReconciliation({ projectId: id2 })
  assert(status(rt02Month!, 'INV-03', 'HISTORICAL_LIMITATION').actualKopecks === null && one(rt02Month!, 'INV-03').expectedKopecks === '-100000', 'RT02 monthly negative turnover is HISTORICAL_LIMITATION, not VIOLATION')
  assert(status(rt02All!, 'INV-03', 'VIOLATION').expectedKopecks === '-100000', 'RT02 all-time refunds exceed receipts is still VIOLATION')
  console.log('C6_RECON_INITIAL_ALL_10_INV_CODES_HAPPY_PATHS_READ_ONLY_SNAPSHOT_PASS')
  console.log('C6_RECON_REFUND_HISTORY_INV09_INV10_HISTORICAL_LIMITATION_INTEGRITY_UNVERIFIED_PASS')
  console.log('FIN_C6_RECON PASS')
}
main().catch(e => { console.error('FIN_C6_RECON FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
