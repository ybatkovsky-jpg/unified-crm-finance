/** FIN-D.3B-01 real PostgreSQL cost correction and mixed execution verification. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { financeCost } from '@/lib/db/finance-cost'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { periodCloses } from '@/lib/db/period-closes'
import { disconnectPrisma, prisma } from '@/lib/db/prisma'
import { createD3AEnv, executeClaim, expectReject, financeCounts, makeClaimSettlement, makeProjectFixture, type D3AEnv, type ProjectFixture } from './d3a-verify-helpers'

const database = new URL(process.env.ROOT_DATABASE_URL ?? process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname))
const db = new PrismaClient({ datasourceUrl: database.toString() })
const key = (prefix: string) => `d3b-${prefix}-${randomUUID().replaceAll('-', '').slice(0, 20)}`

async function supplierRefund(env: D3AEnv, project: ProjectFixture, amount: number) {
  const supplier = await db.counterparty.create({ data: { id: randomUUID(), name: 'Поставщик проверки', type: 'supplier', updatedAt: new Date() } })
  const description = 'Возмещение поставщика по рекламации'
  const advance = await requestSupplierAdvanceApproval({ projectId: project.project.id, counterpartyId: supplier.id, amount: amount * 2, description }, env.userIds.admin)
  await decideFinancialApproval(advance.id, 'approved', env.userIds.director)
  const credit = await financeSupplierCredits.createAdvance({ projectId: project.project.id, counterpartyId: supplier.id, amount: amount * 2,
    idempotencyKey: key('advance'), approvalId: advance.id, description }, env.userIds.admin)
  const refund = await financeSupplierCredits.refundSupplierCredit(credit.creditId, { amount, idempotencyKey: key('refund'), date: project.businessDate, description }, env.userIds.admin)
  return { documentId: refund.cashDocumentId, creditId: credit.creditId }
}

function costLine(originalId: string, documentId: string, amount: bigint) {
  return { kind: 'COST_CORRECTION' as const, amountKopecks: amount, binding: { originalCostRecognitionId: originalId, compensationCashDocumentId: documentId } }
}

async function cashCounts() {
  return { transactions: await db.transaction.count(), documents: await db.financeCashDocument.count(), credits: await db.financeCredit.count(), movements: await db.financeCreditMovement.count(), wip: await db.workshopWipMovement.count(), stock: await db.inventoryValuationLedger.count() }
}

async function main() {
  const env = await createD3AEnv(db)
  const mode = process.argv[2]
  if (mode === 'runtime') {
    assert(process.env.ROOT_DATABASE_URL, 'runtime mode requires owner fixture connection')
    const [identity] = await prisma.$queryRaw<Array<{ superuser: boolean; member: boolean }>>`
      SELECT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser,
        pg_has_role(current_user,'crm_finance_runtime','MEMBER') AS member`
    assert.deepEqual(identity, { superuser: false, member: true })
    await assert.rejects(prisma.$queryRaw`SELECT * FROM crm_finance_guard.claim_settlement_authority LIMIT 1`, /permission denied/i)
    const project = await db.project.findFirstOrThrow({ where: { externalNumber: { startsWith: 'D3B-RUNTIME-' } } })
    const proposal = await db.claimSettlement.findFirstOrThrow({ where: { Claim: { projectId: project.id }, status: 'APPROVED' } })
    const proposalLines = await db.claimSettlementLine.findMany({ where: { settlementId: proposal.id } })
    const costLineRow = proposalLines.find(line => line.lineKind === 'COST_CORRECTION')
    assert(costLineRow, 'runtime fixture must contain a COST_CORRECTION line')
    const costBinding = costLineRow.binding as Record<string, string>
    const originalCost = await db.costRecognition.findUniqueOrThrow({ where: { id: costBinding.originalCostRecognitionId } })

    // B01-08: direct raw SQL under the restricted runtime cannot rewrite recognized costs/cash.
    for (const sql of [
      `UPDATE "CostRecognition" SET "amountKopecks"="amountKopecks" WHERE false`,
      `UPDATE "CostEvent" SET "amountKopecks"="amountKopecks" WHERE false`,
      `UPDATE "FinanceCashDocument" SET "amountKopecks"="amountKopecks" WHERE false`,
    ]) await assert.rejects(prisma.$executeRawUnsafe(sql), /permission denied/i)

    // B01-08: a raw COST_CORRECTION without the named authority is rejected by the domain guard.
    const forgedKey = `claim-settlement-execute:${proposal.id}:d3b-runtime-forged-${randomUUID().slice(0, 8)}`
    const rawBefore = await financeCounts(db)
    const rawBusinessDate = originalCost.businessDate.toISOString().slice(0, 10)
    const rawInsert = `INSERT INTO "CostRecognition" (id,"costEventId","projectId","allocationId","costClass","location","revenueRecognitionId","amountKopecks","entryType","correctionOfId","claimSettlementLineId","compensationCashDocumentId","businessDate","periodKey","commandKey","entryKey")
      VALUES ('${randomUUID()}','${originalCost.costEventId}','${originalCost.projectId}',${originalCost.allocationId ? `'${originalCost.allocationId}'` : 'NULL'},'${originalCost.costClass}','${originalCost.location}',${originalCost.revenueRecognitionId ? `'${originalCost.revenueRecognitionId}'` : 'NULL'},${(-costLineRow.amountKopecks).toString()},'CORRECTION','${originalCost.id}','${costLineRow.id}','${costBinding.compensationCashDocumentId}','${rawBusinessDate}'::date,'${originalCost.periodKey}','${forgedKey}','${forgedKey}:raw')`
    await assert.rejects(prisma.$transaction(async tx => { await tx.$executeRawUnsafe(rawInsert) }),
      /CLAIM_CORRECTION_|CLAIM_FINANCIAL_EXECUTION_|CLAIM_EXECUTION_|permission denied/i, 'raw runtime cost correction')
    const rawAfter = await financeCounts(db)
    for (const field of Object.keys(rawBefore)) assert.equal(rawAfter[field], rawBefore[field], `raw runtime insert must not change ${field}`)
    assert.equal(await db.costRecognition.count({ where: { commandKey: forgedKey } }), 0)
    console.log('D3B_B01_08_RUNTIME_RAW_DENIED_PASS')

    const result = await executeClaim(env, { claimId: proposal.claimId, settlementId: proposal.id })
    assert.equal(result.data.settlement.status, 'EXECUTED'); assert.equal(result.data.effects.length, 2)
    assert(result.data.effects.some(effect => effect.kind === 'COST_CORRECTION'))
    assert(result.data.effects.some(effect => effect.kind === 'REVENUE_CORRECTION'))
    console.log('D3B_COST_RESTRICTED_RUNTIME_PASS')
    return
  }
  await db.category.create({ data: { id: randomUUID(), name: `D3B expense ${env.run}`, type: 'expense', isActive: true, updatedAt: new Date() } })
  const project = await makeProjectFixture(db, env)
  const refund = await supplierRefund(env, project, 30000)
  const original = await db.costRecognition.findUniqueOrThrow({ where: { id: project.originalCostRecognitionId } })
  const originalEvent = await db.costEvent.findUniqueOrThrow({ where: { id: project.originalCostEventId } })
  const compensation = await db.financeCashDocument.findUniqueOrThrow({ where: { id: refund.documentId } })
  const claim = await makeClaimSettlement(db, env, project, { lines: [costLine(original.id, refund.documentId, 3_000_000n)] })
  const before = await cashCounts(), beforeCounts = await financeCounts(db)
  const executed = await executeClaim(env, claim)
  assert.equal(executed.data.settlement.status, 'EXECUTED'); assert.equal(executed.data.effects.length, 1)
  assert.equal(executed.data.effects[0].kind, 'COST_CORRECTION')
  const correction = await db.costRecognition.findUniqueOrThrow({ where: { id: executed.data.effects[0].costRecognitionId! } })
  assert.equal(correction.amountKopecks, -3_000_000n); assert.equal(correction.correctionOfId, original.id); assert.equal(correction.compensationCashDocumentId, compensation.id)
  assert.deepEqual(await db.costRecognition.findUniqueOrThrow({ where: { id: original.id } }), original)
  assert.deepEqual(await db.costEvent.findUniqueOrThrow({ where: { id: originalEvent.id } }), originalEvent)
  assert.deepEqual(await db.financeCashDocument.findUniqueOrThrow({ where: { id: compensation.id } }), compensation)
  const result = await getProjectFinancialResult(project.project.id)
  assert.equal(result?.recognizedRevenueKopecks, '50000000'); assert.equal(result?.recognizedCostKopecks, '21000000'); assert.equal(result?.grossProfitKopecks, '29000000'); assert.equal(result?.grossMarginBasisPoints, '5800')
  assert.deepEqual(await cashCounts(), before)
  const replay = await executeClaim(env, claim, { key: executed.key })
  assert.equal(replay.replayed, true); assert.equal(replay.data.effects[0].id, executed.data.effects[0].id)
  assert.equal(Number((await financeCounts(db)).cost_recognitions), Number(beforeCounts.cost_recognitions) + 1)
  await expectReject(financeCost.reverseCostEvent(originalEvent.id, key('reverse'), { reasonCode: 'test' }, { id: env.userIds.admin }), /частично скорректирована/)
  console.log('D3B_B01_01_COST_ORACLE_AND_REPLAY_PASS')

  const mixedProject = await makeProjectFixture(db, env)
  const mixedRefund = await supplierRefund(env, mixedProject, 30000)
  const mixed = await makeClaimSettlement(db, env, mixedProject, { lines: [
    { kind: 'REVENUE_CORRECTION', amountKopecks: 5_000_000n, binding: { originalRevenueRecognitionId: mixedProject.originalRevenueId } },
    costLine(mixedProject.originalCostRecognitionId, mixedRefund.documentId, 2_000_000n),
  ] })
  if (mode === 'runtime-seed') {
    await db.project.update({ where: { id: mixedProject.project.id }, data: { externalNumber: `D3B-RUNTIME-${env.run}` } })
    console.log('D3B_RUNTIME_FIXTURE_READY'); return
  }
  const mixedResult = await executeClaim(env, mixed)
  assert.equal(mixedResult.data.effects.length, 2)
  assert.deepEqual(new Set(mixedResult.data.effects.map(effect => effect.kind)), new Set(['COST_CORRECTION', 'REVENUE_CORRECTION']))
  const financial = await getProjectFinancialResult(mixedProject.project.id)
  assert.equal(financial?.recognizedRevenueKopecks, '45000000'); assert.equal(financial?.recognizedCostKopecks, '22000000'); assert.equal(financial?.grossProfitKopecks, '23000000')
  console.log('D3B_B01_07_MIXED_ATOMIC_PASS')

  const raceProject = await makeProjectFixture(db, env)
  const raceRefund = await supplierRefund(env, raceProject, 30000)
  const secondOriginal = await financeCost.recordCost(raceProject.project.id, key('other-cost'), {
    allocationId: raceProject.allocation.id, costClass: 'OTHER_APPROVED', sourceType: 'OTHER_APPROVED', sourceId: key('actual'), amountKopecks: '5000000',
  }, { id: env.userIds.admin })
  const first = await makeClaimSettlement(db, env, raceProject, { lines: [costLine(raceProject.originalCostRecognitionId, raceRefund.documentId, 2_000_000n)] })
  const second = await makeClaimSettlement(db, env, raceProject, { lines: [costLine(secondOriginal.data.recognitions[0].id, raceRefund.documentId, 2_000_000n)] })
  const results = await Promise.allSettled([executeClaim(env, first), executeClaim(env, second, { actorName: 'accountant2' })])
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(await db.costRecognition.count({ where: { compensationCashDocumentId: raceRefund.documentId } }), 1)
  assert.equal((await db.costRecognition.aggregate({ where: { compensationCashDocumentId: raceRefund.documentId }, _sum: { amountKopecks: true } }))._sum.amountKopecks, -2_000_000n)
  console.log('D3B_B01_03_04_COMPENSATION_RACE_PASS')
  const originalRace = await makeProjectFixture(db, env, { costKopecks: 2_500_000n })
  const originalRefund1 = await supplierRefund(env, originalRace, 20000), originalRefund2 = await supplierRefund(env, originalRace, 20000)
  const originalFirst = await makeClaimSettlement(db, env, originalRace, { lines: [costLine(originalRace.originalCostRecognitionId, originalRefund1.documentId, 2_000_000n)] })
  const originalSecond = await makeClaimSettlement(db, env, originalRace, { lines: [costLine(originalRace.originalCostRecognitionId, originalRefund2.documentId, 2_000_000n)] })
  const originalRaceResults = await Promise.allSettled([executeClaim(env, originalFirst), executeClaim(env, originalSecond, { actorName: 'accountant2' })])
  assert.equal(originalRaceResults.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal((await db.costRecognition.aggregate({ where: { correctionOfId: originalRace.originalCostRecognitionId }, _sum: { amountKopecks: true } }))._sum.amountKopecks, -2_000_000n)
  console.log('D3B_B01_03_ORIGINAL_RACE_PASS')

  const reversalProject = await makeProjectFixture(db, env)
  const reversalRefund = await supplierRefund(env, reversalProject, 10000)
  const reversalClaim = await makeClaimSettlement(db, env, reversalProject, { lines: [costLine(reversalProject.originalCostRecognitionId, reversalRefund.documentId, 1_000_000n)] })
  const reversalRace = await Promise.allSettled([executeClaim(env, reversalClaim), financeCost.reverseCostEvent(reversalProject.originalCostEventId, key('reverse-race'), { reasonCode: 'test' }, { id: env.userIds.admin })])
  assert.equal(reversalRace.filter(row => row.status === 'fulfilled').length, 1)
  const correctionCount = await db.costRecognition.count({ where: { correctionOfId: reversalProject.originalCostRecognitionId } })
  const reversalCount = await db.costRecognition.count({ where: { reversalOfId: reversalProject.originalCostRecognitionId } })
  assert.equal(correctionCount + reversalCount, 1)
  console.log('D3B_B01_05_REVERSE_RACE_PASS')

  const wipProject = await makeProjectFixture(db, env, { revenueKopecks: 100_000n, costKopecks: 100n })
  const draft = await db.acceptanceAct.create({ data: { id: randomUUID(), projectId: wipProject.project.id, number: 2, status: 'draft', updatedAt: new Date() } })
  const obligation = await db.contractObligation.create({ data: { id: randomUUID(), projectId: wipProject.project.id, contractId: wipProject.contract.id, code: key('wip-ob'), amountKopecks: 10_000_000n } })
  const allocation = await db.acceptanceAllocation.create({ data: { id: randomUUID(), acceptanceActId: draft.id, obligationId: obligation.id, amountKopecks: 10_000_000n } })
  const wipCost = await financeCost.recordCost(wipProject.project.id, key('wip-cost'), { allocationId: allocation.id, costClass: 'OTHER_APPROVED', sourceType: 'OTHER_APPROVED', sourceId: key('actual'), amountKopecks: '10000000' }, { id: env.userIds.admin })
  const wipRefund = await supplierRefund(env, wipProject, 30000)
  const wipClaim = await makeClaimSettlement(db, env, wipProject, { lines: [costLine(wipCost.data.recognitions[0].id, wipRefund.documentId, 3_000_000n)] })
  await executeClaim(env, wipClaim)
  const wipBefore = await getProjectFinancialResult(wipProject.project.id)
  assert.equal(wipBefore?.wipKopecks, '7000000')
  await acceptanceActs.sign(draft.id, {}, env.users.admin)
  const wipAfter = await getProjectFinancialResult(wipProject.project.id)
  assert.equal(wipAfter?.wipKopecks, '0'); assert.equal(wipAfter?.recognizedCostKopecks, '7000100')
  console.log('D3B_B01_02_WIP_RESIDUAL_RELEASE_PASS')
  const release = await db.costRecognition.findFirstOrThrow({ where: { costEventId: wipCost.data.event.id, location: 'COGS', entryType: 'ORIGINAL' } })
  const releaseRefund = await supplierRefund(env, wipProject, 10000)
  const releaseClaim = await makeClaimSettlement(db, env, wipProject, { lines: [costLine(release.id, releaseRefund.documentId, 1_000_000n)] })
  await executeClaim(env, releaseClaim)
  assert(release.revenueRecognitionId)
  await expectReject(financeRecognition.reverseRevenue(release.revenueRecognitionId, key('reverse-release'), { reasonCode: 'test' }, { id: env.userIds.admin }), /частично скорректированы/)
  console.log('D3B_B01_05_RELEASE_REVERSE_DENIED_PASS')

  const staleProject = await makeProjectFixture(db, env)
  const staleRefund = await supplierRefund(env, staleProject, 30000)
  const stale = await makeClaimSettlement(db, env, staleProject, { lines: [
    { kind: 'REVENUE_CORRECTION', amountKopecks: 1_000_000n, binding: { originalRevenueRecognitionId: staleProject.originalRevenueId } },
    costLine(staleProject.originalCostRecognitionId, staleRefund.documentId, 2_000_000n),
  ] })
  const consuming = await makeClaimSettlement(db, env, staleProject, { lines: [costLine(staleProject.originalCostRecognitionId, staleRefund.documentId, 2_000_000n)] })
  await executeClaim(env, consuming)
  const staleBefore = await financeCounts(db)
  await expectReject(executeClaim(env, stale), /лимит|целостности|урегулирование/i)
  assert.deepEqual(await financeCounts(db), staleBefore)
  console.log('D3B_B01_07_MIXED_STALE_ROLLBACK_PASS')
  const tamperProject = await makeProjectFixture(db, env)
  const tamperRefund = await supplierRefund(env, tamperProject, 10000)
  const tamper = await makeClaimSettlement(db, env, tamperProject, { lines: [
    { kind: 'REVENUE_CORRECTION', amountKopecks: 100n, binding: { originalRevenueRecognitionId: tamperProject.originalRevenueId } },
    costLine(tamperProject.originalCostRecognitionId, tamperRefund.documentId, 1_000_000n),
  ] })
  await db.$executeRawUnsafe(`CREATE FUNCTION public.d3b_test_corrupt_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.payload->>'settlementId'='${tamper.settlementId}' THEN NEW.payload:=jsonb_set(NEW.payload,'{costCorrectionIds}','[]'::jsonb); END IF; RETURN NEW; END $$`)
  await db.$executeRawUnsafe('CREATE TRIGGER d3b_test_corrupt_outbox BEFORE INSERT ON public."FinanceOutbox" FOR EACH ROW EXECUTE FUNCTION public.d3b_test_corrupt_outbox()')
  try {
    const tamperBefore = await financeCounts(db)
    await expectReject(executeClaim(env, tamper), /целостности|урегулирование/i)
    assert.deepEqual(await financeCounts(db), tamperBefore)
    assert.equal((await db.claimSettlement.findUniqueOrThrow({ where: { id: tamper.settlementId } })).status, 'APPROVED')
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER d3b_test_corrupt_outbox ON public."FinanceOutbox"')
    await db.$executeRawUnsafe('DROP FUNCTION public.d3b_test_corrupt_outbox()')
  }
  console.log('D3B_B01_07_DEFERRED_COST_IDS_ROLLBACK_PASS')

  const unsupported = await makeClaimSettlement(db, env, staleProject, { lines: [
    { kind: 'REVENUE_CORRECTION', amountKopecks: 100n, binding: { originalRevenueRecognitionId: staleProject.originalRevenueId } },
    { kind: 'ADDITIONAL_MATERIAL', amountKopecks: 100n, binding: { sourceMode: 'CLAIM_COST' } },
  ] })
  const unsupportedBefore = await financeCounts(db)
  await expectReject(executeClaim(env, unsupported), /неподдерживаемые|урегулирование/i)
  assert.deepEqual(await financeCounts(db), unsupportedBefore)
  console.log('D3B_B01_10_UNSUPPORTED_ATOMIC_DENIAL_PASS')
  const closedProject = await makeProjectFixture(db, env)
  const closedRefund = await supplierRefund(env, closedProject, 10000)
  const closedClaim = await makeClaimSettlement(db, env, closedProject, { lines: [costLine(closedProject.originalCostRecognitionId, closedRefund.documentId, 1_000_000n)] })
  const closed = await periodCloses.close({ period: closedProject.periodKey }, env.userIds.director)
  const closedBefore = await financeCounts(db)
  await expectReject(executeClaim(env, closedClaim), /период.*закрыт|CRM_PERIOD_CLOSED/i)
  assert.deepEqual(await financeCounts(db), closedBefore)
  await periodCloses.reopen(closed.period.id, { reason: 'Проверка отката' }, env.userIds.director)
  console.log('D3B_B01_06_CLOSED_PERIOD_ROLLBACK_PASS')

  // B01-04: sharing one supplier refund across originals is limited to the kopeck.
  {
    const limitProject = await makeProjectFixture(db, env)
    const limitRefund = await supplierRefund(env, limitProject, 30000)
    const secondOriginal = await financeCost.recordCost(limitProject.project.id, key('limit-cost'), {
      allocationId: limitProject.allocation.id, costClass: 'OTHER_APPROVED', sourceType: 'OTHER_APPROVED',
      sourceId: key('limit-source'), amountKopecks: '5000000',
    }, { id: env.userIds.admin })
    const firstClaim = await makeClaimSettlement(db, env, limitProject, { lines: [costLine(limitProject.originalCostRecognitionId, limitRefund.documentId, 2_000_000n)] })
    const staleClaim = await makeClaimSettlement(db, env, limitProject, { lines: [costLine(secondOriginal.data.recognitions[0].id, limitRefund.documentId, 2_000_000n)] })
    const exactClaim = await makeClaimSettlement(db, env, limitProject, { lines: [costLine(secondOriginal.data.recognitions[0].id, limitRefund.documentId, 1_000_000n)] })
    await executeClaim(env, firstClaim)
    // staleClaim was valid when approved; after firstClaim it exceeds the document by 1_000_000 kopeck.
    const overBefore = await financeCounts(db)
    await expectReject(executeClaim(env, staleClaim, { actorName: 'accountant2' }), /лимит|целостности|урегулирование/i, 'stale compensation proposal')
    assert.deepEqual(await financeCounts(db), overBefore)
    assert.equal((await db.claimSettlement.findUniqueOrThrow({ where: { id: staleClaim.settlementId } })).status, 'APPROVED')
    const exact = await executeClaim(env, exactClaim)
    assert.equal(exact.data.settlement.status, 'EXECUTED')
    assert.equal((await db.costRecognition.aggregate({ where: { compensationCashDocumentId: limitRefund.documentId }, _sum: { amountKopecks: true } }))._sum.amountKopecks, -3_000_000n)
    // One kopeck over the now-exhausted document is rejected already by the proposal guard.
    await expectReject(makeClaimSettlement(db, env, limitProject, { lines: [costLine(secondOriginal.data.recognitions[0].id, limitRefund.documentId, 1n)] }),
      /CLAIM_CORRECTION_PROPOSAL_LIMIT_EXCEEDED/, 'compensation proposal limit +1 kopeck')
    console.log('D3B_B01_04_COMPENSATION_EXACT_LIMIT_PASS')
  }

  // B01-08: a committed (stale) authority row cannot authorize a direct cost correction.
  {
    const forgedProject = await makeProjectFixture(db, env)
    const forgedRefund = await supplierRefund(env, forgedProject, 10000)
    const forgedClaim = await makeClaimSettlement(db, env, forgedProject, { lines: [costLine(forgedProject.originalCostRecognitionId, forgedRefund.documentId, 1_000_000n)] })
    const settlement = await db.claimSettlement.findUniqueOrThrow({ where: { id: forgedClaim.settlementId } })
    const settlementLine = await db.claimSettlementLine.findFirstOrThrow({ where: { settlementId: forgedClaim.settlementId } })
    const original = await db.costRecognition.findUniqueOrThrow({ where: { id: forgedProject.originalCostRecognitionId } })
    const forgedKey = `claim-settlement-execute:${forgedClaim.settlementId}:d3b-forged-${randomUUID().slice(0, 8)}`
    const grant = await env.signGrant({ actorName: 'accountant', aud: 'claim_settlement_execute_rpc', operationHash: 'e'.repeat(64) })
    const hash = 'd'.repeat(64)
    await db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO crm_finance_guard.claim_settlement_authority
        (id,grant_jti,settlement_id,claim_id,project_id,command_key,actor_id,session_hash,snapshot_hash,
         expected_version,business_date,request_hash,created_txid,created_at,grant_consumed_at,grant_consumed_txid)
        VALUES (${randomUUID()}::uuid,${grant.jti}::uuid,${forgedClaim.settlementId},${forgedClaim.claimId},${forgedProject.project.id},
          ${forgedKey},${env.userIds.accountant},${'c'.repeat(64)},${settlement.requestHash},2,${forgedProject.businessDate}::date,
          ${hash},txid_current(),now(),now(),txid_current())`
    })
    const forgedBefore = await financeCounts(db)
    await expectReject(db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "FinancialCommand"
        ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","createdAt","updatedAt")
        VALUES (${forgedKey},'CLAIM_SETTLEMENT_EXECUTE',${env.userIds.accountant},'PROJECT',${forgedClaim.settlementId},
          ${forgedProject.project.id},${hash},(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'))`
      await tx.$executeRawUnsafe(`INSERT INTO "CostRecognition" (id,"costEventId","projectId","allocationId","costClass","location","revenueRecognitionId","amountKopecks","entryType","correctionOfId","claimSettlementLineId","compensationCashDocumentId","businessDate","periodKey","commandKey","entryKey")
        VALUES ('${randomUUID()}','${original.costEventId}','${original.projectId}',${original.allocationId ? `'${original.allocationId}'` : 'NULL'},'${original.costClass}','${original.location}',${original.revenueRecognitionId ? `'${original.revenueRecognitionId}'` : 'NULL'},${(-settlementLine.amountKopecks).toString()},'CORRECTION','${original.id}','${settlementLine.id}','${forgedRefund.documentId}','${forgedProject.businessDate}'::date,'${forgedProject.periodKey}','${forgedKey}','${forgedKey}:forged')`)
    }), /CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED|CLAIM_CORRECTION_/, 'stale authority for cost correction')
    const forgedAfter = await financeCounts(db)
    for (const field of Object.keys(forgedBefore)) assert.equal(forgedAfter[field], forgedBefore[field], `stale authority must not change ${field}`)
    assert.equal(await db.costRecognition.count({ where: { commandKey: forgedKey } }), 0)
    console.log('D3B_B01_08_STALE_AUTHORITY_COST_PASS')
  }

  // B01-09: historical REVENUE-only rows without costCorrectionIds still reconcile and replay.
  {
    const legacyProject = await makeProjectFixture(db, env)
    const legacy = await makeClaimSettlement(db, env, legacyProject, { lines: [
      { kind: 'REVENUE_CORRECTION', amountKopecks: 1_000_000n, binding: { originalRevenueRecognitionId: legacyProject.originalRevenueId } },
    ] })
    const legacyExec = await executeClaim(env, legacy)
    const legacyKey = `claim-settlement-execute:${legacy.settlementId}:${legacyExec.key}`
    await db.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'")
      await tx.$executeRaw`UPDATE "FinancialCommand" SET "resultJson" = "resultJson" - 'costCorrectionIds' WHERE "idempotencyKey"=${legacyKey}`
      await tx.$executeRaw`UPDATE "ClaimEvent" SET payload = payload - 'costCorrectionIds' WHERE "claimId"=${legacy.claimId} AND "eventType"='SETTLEMENT_EXECUTED'`
      await tx.$executeRaw`UPDATE "FinanceOutbox" SET payload = payload - 'costCorrectionIds' WHERE "dedupeKey"=${`claim-settlement-executed:${legacy.settlementId}`}`
    })
    const legacyBefore = await financeCounts(db)
    const legacyReplay = await executeClaim(env, legacy, { key: legacyExec.key })
    assert.equal(legacyReplay.replayed, true)
    assert.equal(legacyReplay.data.effects[0].id, legacyExec.data.effects[0].id)
    const legacyAfter = await financeCounts(db)
    for (const field of Object.keys(legacyBefore)) {
      if (field === 'consumed_grants') continue
      assert.equal(legacyAfter[field], legacyBefore[field], `legacy replay must not change ${field}`)
    }
    const legacyCommand = await db.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: legacyKey } })
    assert.equal(Object.hasOwn(legacyCommand.resultJson as object, 'costCorrectionIds'), false, 'historical resultJson is not rewritten')
    console.log('D3B_B01_09_LEGACY_REVENUE_REPLAY_PASS')
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : 'D3B verification failed'); process.exitCode = 1 })
  .finally(async () => { await db.$disconnect(); await disconnectPrisma() })
