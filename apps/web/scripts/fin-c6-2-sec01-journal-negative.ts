/** C6-SEC-01 security defect reproduction (NOT a fix): receivedAmount decrease→increase with manual ALLOCATION journal row passes deferred guard. Also probes actual runtime role. */
import { PrismaClient } from '@prisma/client'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient()
const RUN = process.env.C6_SEC01_RUN || `c6sec01-${Date.now()}`, now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_SEC01_ASSERT: ${m}`) }
function err(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function main() {
  console.log(`FIN_C6_SEC01 START ${RUN}`)
  const id = `${RUN}-project`, stageId = `${id}-stage`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 SEC01', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6S-${RUN}`.slice(0, 120), contactId, title: 'C6 SEC01', amount: '100.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6S-${id}`, name: 'C6 SEC01 fixture', contractId, contactId, contractAmount: '100.00', updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100.00', receivedAmount: '100.00', status: 'paid', receivedAt: now, updatedAt: now } })
  assert((await root.projectPayment.findUniqueOrThrow({ where: { id: stageId } })).receivedAmount.toString() === '100', 'fixture receivedAmount100')

  // Actual target runtime role: cannot perform this direct DML because currently it has no table privileges on ProjectPayment/journal.
  let runtimeErr = ''
  try {
    await root.$transaction(async tx => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`)
      await tx.$executeRawUnsafe(`UPDATE "ProjectPayment" SET "receivedAmount" = "receivedAmount" - 10 WHERE id = $1`, stageId)
    })
  } catch (e) { runtimeErr = err(e) }
  assert(runtimeErr.includes('permission denied'), `actual crm_finance_runtime denied by missing table privilege (${runtimeErr.slice(0, 160)})`)
  console.log('C6_SEC01_ACTUAL_CRM_FINANCE_RUNTIME_DML_DENIED_PERMISSION_NO_TABLE_GRANTS_PASS')

  // Current application/owner role: reproduce the guard bypass. A decrease writes RECEIVED_DELTA; an increase writes nothing.
  // Inserting the matching ALLOCATION journal row in the same tx (what a forged ProjectPaymentRefund would insert) satisfies the deferred equality.
  await root.$transaction(async tx => {
    await tx.$executeRawUnsafe(`UPDATE "ProjectPayment" SET "receivedAmount" = "receivedAmount" - 10 WHERE id = $1`, stageId) // 100→90, journal RECEIVED_DELTA1000
    await tx.$executeRawUnsafe(`INSERT INTO "ProjectPaymentReceivedJournal"(txid,"targetPaymentId",kind,"amountKopecks") VALUES (txid_current(),$1,'ALLOCATION',1000)`, stageId)
    await tx.$executeRawUnsafe(`UPDATE "ProjectPayment" SET "receivedAmount" = "receivedAmount" + 10 WHERE id = $1`, stageId) // 90→100, no journal
  })
  const final = await root.projectPayment.findUniqueOrThrow({ where: { id: stageId } }); assert(final.receivedAmount.toString() === '100', 'after exploit receivedAmount is back to100 (not reduced)')
  const journal = await root.$queryRawUnsafe<Array<{ kind: string; amountKopecks: bigint }>>(`SELECT kind, "amountKopecks" FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1 ORDER BY id ASC`, stageId)
  assert(journal.some(j => j.kind === 'RECEIVED_DELTA' && j.amountKopecks === 1000n) && journal.some(j => j.kind === 'ALLOCATION' && j.amountKopecks === 1000n), 'journal contains equal RECEIVED_DELTA and ALLOCATION without net received reduction')
  assert(await root.$queryRawUnsafe<Array<{ count: number }>>(`SELECT count(*)::int AS count FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1`, stageId).then(r => r[0].count) === 2, 'deferred commit guard accepted tx (transaction committed)')
  console.log('C6_SEC01_OWNER_ROLE_DECREASE_WITH_ALLOCATION_THEN_INCREASE_PASSES_COMMIT_GUARD_AND_RESTORES_RECEIVEDAMOUNT_PASS')
  console.log('FIN_C6_SEC01 REPRODUCED (security defect remains OPEN; no product fix attempted)')
}
main().catch(e => { console.error('FIN_C6_SEC01 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
