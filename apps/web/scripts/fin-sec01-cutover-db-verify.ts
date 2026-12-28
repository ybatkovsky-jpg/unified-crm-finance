/** Test transactional cutover, writer drain, and actual table/advisory waiters. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const txOptions = { timeout: 15000, maxWait: 10000 }

function barrier() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function observeLock(queryFragment: string) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const row = await db.$queryRaw<{ blocked: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE ${'%' + queryFragment + '%'}) AS blocked`
    if (row[0].blocked) return true
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return false
}

async function counts() {
  return (await db.$queryRaw<{ marker: bigint; boundary: bigint; acl: boolean }[]>`
    SELECT (SELECT count(*) FROM crm_finance_guard.receipt_cutover) AS marker,
      (SELECT count(*) FROM crm_finance_guard.received_boundary) AS boundary,
      has_function_privilege('crm_finance_runtime','crm_finance_guard.post_manual_receipt(text,text,text)','EXECUTE') AS acl`)[0]
}

async function main() {
  const userId = randomUUID(), projectId = randomUUID(), stageId = randomUUID(), now = new Date()
  await db.user.create({ data: { id: userId, email: 'cutover@invalid', name: 'Cutover test', passwordHash: 'no-login', updatedAt: now } })
  await db.project.create({ data: { id: projectId, name: 'Cutover test', externalNumber: projectId, managerId: userId, updatedAt: now } })
  await db.projectPayment.create({ data: { id: stageId, projectId, paymentType: 'other', plannedPercent: 1,
    plannedAmount: 100, receivedAmount: 75, status: 'partial', updatedAt: now } })
  const legacyLock = barrier(), releaseLegacy = barrier()
  const nonAdvisoryWriter = db.$transaction(async tx => {
    await tx.$executeRawUnsafe('LOCK TABLE "ProjectPayment" IN ROW EXCLUSIVE MODE')
    legacyLock.release()
    await releaseLegacy.wait
  }, txOptions)
  await legacyLock.wait
  try {
    await assert.rejects(db.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()'), /lock timeout/)
    assert.deepEqual(await counts(), { marker: 0n, boundary: 0n, acl: false })
  } finally { releaseLegacy.release(); await nonAdvisoryWriter }

  // A pre-cutover financial writer commits first and contributes to opening.
  const writerLocked = barrier(), commitWriter = barrier()
  const writer = db.$transaction(async tx => {
    await tx.projectPayment.update({ where: { id: stageId }, data: { receivedAmount: 80 } })
    writerLocked.release()
    await commitWriter.wait
  }, txOptions)
  await writerLocked.wait
  const active = barrier(), commitCutover = barrier()
  const migration = db.$transaction(async tx => {
    await tx.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')
    active.release()
    await commitCutover.wait
  }, txOptions)
  assert.equal(await observeLock('activate_receipt_cutover'), true)
  commitWriter.release()
  await writer
  await active.wait
  // A SQL writer with no advisory lock, and an advisory writer, wait behind
  // the cutover. Neither can modify the newly protected amount afterward.
  const tableWaiter = assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe('LOCK TABLE "ProjectPayment" IN ROW EXCLUSIVE MODE')
    await tx.projectPayment.update({ where: { id: stageId }, data: { receivedAmount: 81 } })
  }, txOptions), /RECEIPT_STAGE_DELTA_UNAUTHORIZED/)
  const advisoryWaiter = assert.rejects(db.$transaction(async tx => {
    await tx.$queryRawUnsafe('SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)')
    await tx.projectPayment.update({ where: { id: stageId }, data: { receivedAmount: 79 } })
  }, txOptions), /REFUND_STAGE_DELTA_UNAUTHORIZED/)
  const tableBlocked = await observeLock('LOCK TABLE "ProjectPayment" IN ROW EXCLUSIVE MODE')
  const advisoryBlocked = await observeLock('pg_advisory_xact_lock_shared(19261216,45)')
  commitCutover.release()
  await Promise.all([migration,tableWaiter,advisoryWaiter])
  assert(tableBlocked && advisoryBlocked)
  assert.deepEqual(await counts(), { marker: 1n, boundary: 1n, acl: true })
  const integrity = await db.$queryRaw<{ opening_kopecks: bigint; reconciled: boolean; historical_unverified: boolean }[]>`
    SELECT opening_kopecks,reconciled,historical_unverified FROM crm_finance_guard.stage_received_integrity WHERE stage_id=${stageId}`
  assert.deepEqual(integrity[0], { opening_kopecks: 8000n, reconciled: true, historical_unverified: true })
  assert.equal(Number((await db.projectPayment.findUniqueOrThrow({ where: { id: stageId } })).receivedAmount), 80)
  console.log('SEC01 cutover PASS: non-advisory writer lock timeout rollback, pre-cutover writer included in opening, table and advisory waiters denied after activation')
}
main().catch(error => {
  console.error('SEC01 cutover verification failed:', error instanceof Error ? error.name : 'unknown')
  process.exitCode = 1
}).finally(() => db.$disconnect())
