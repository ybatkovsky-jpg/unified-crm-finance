import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { initializeInventoryValuation, postInventoryIssue } from '@/lib/db/inventory-valuation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { productionContext } from '@/lib/db/production-history'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient()
const phase = process.env.UPGRADE_PHASE
const snapshotFile: string = process.env.UPGRADE_SNAPSHOT || ''
const run = process.env.UPGRADE_RUN || `b4u9899-${Date.now()}`
if (!snapshotFile) throw new Error('UPGRADE_SNAPSHOT is required')
const now = new Date(), period = vladivostokBusinessPeriod(now), M = 1_000_000n
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`B4_UPGRADE_9899_ASSERT: ${m}`) }
function errText(e: unknown) { return String((e as { message?: string })?.message || e) }
async function migrationCount() {
  const rows = await root.$queryRawUnsafe<Array<{ count: number }>>('SELECT count(*)::int AS count FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')
  return rows[0].count
}
async function tableCounts() {
  const tables = await root.$queryRawUnsafe<Array<{ tablename: string }>>(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`)
  const counts: Record<string, string> = {}
  for (const { tablename } of tables) {
    const quoted = `"${tablename.replaceAll('"', '""')}"`
    const rows = await root.$queryRawUnsafe<Array<{ count: string }>>(`SELECT count(*)::text AS count FROM ${quoted}`)
    counts[tablename] = rows[0].count
  }
  return counts
}

async function before() {
  assert(await migrationCount() === 99, 'filled upgrade baseline must have exactly 99 applied migrations')
  const ids = {
    actor: `${run}-actor`, contact: `${run}-contact`, contract: `${run}-contract`, project: `${run}-project`,
    bom: `${run}-bom`, part: `${run}-part`, stock: `${run}-stock`, altStock: `${run}-alt-stock`, production: `${run}-production`, altProduction: `${run}-alt-production`,
  }
  await root.$transaction(async tx => {
    await tx.user.create({ data: { id: ids.actor, email: `${run}@invalid`, name: 'B4 upgrade98 actor', passwordHash: 'not-login', updatedAt: now } })
    await tx.contact.create({ data: { id: ids.contact, type: 'company', companyName: 'B4 upgrade98 customer', updatedAt: now } })
    await tx.contract.create({ data: { id: ids.contract, number: `B4U98-${run}`.slice(0, 80), contactId: ids.contact, title: 'B4 upgrade98', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
    await tx.project.create({ data: { id: ids.project, externalNumber: `B4U98-${run}`.slice(0, 80), name: 'B4 upgrade98 project', contractId: ids.contract, contactId: ids.contact, contractAmount: '100000.00', managerId: ids.actor, updatedAt: now } })
    await tx.bOM.create({ data: { id: ids.bom, projectId: ids.project, status: 'draft', updatedAt: now } })
    const name = `B4 upgrade98 material ${run}`.slice(0, 120), article = `B4U98-${run}`.slice(0, 80)
    await tx.bOMItem.create({ data: { id: ids.part, bomId: ids.bom, rowNumber: 1, name, article, quantity: 2, unit: 'РЎв‚¬РЎвЂљ', price: 999, isFromWarehouse: true, updatedAt: now } })
    await tx.warehouseItem.create({ data: { id: ids.stock, name, article, unit: 'РЎв‚¬РЎвЂљ', quantity: 2, reservedQty: 0, availableQty: 2, updatedAt: now } })
    await tx.warehouseItem.create({ data: { id: ids.altStock, name: `Alt ${name}`.slice(0, 120), unit: 'РЎв‚¬РЎвЂљ', quantity: 0, reservedQty: 0, availableQty: 0, updatedAt: now } })
    await productionContext(tx as any, ids.actor, 'create')
    await tx.production.create({ data: { id: ids.production, projectId: ids.project, title: 'B4 upgrade98 historical', status: 'active', materialMode: 'our_materials', materialsReceivedAt: now, progress: 0, updatedAt: now } })
    await productionContext(tx as any, ids.actor, 'create')
    await tx.production.create({ data: { id: ids.altProduction, projectId: ids.project, title: 'B4 upgrade98 alt', status: 'active', materialMode: 'our_materials', materialsReceivedAt: now, progress: 0, updatedAt: now } })
  })
  await root.$transaction(tx => initializeInventoryValuation(tx as any, { warehouseItemId: ids.stock, actorId: ids.actor, entryKey: `${run}-opening`, quantityMicros: 2n * M, valueKopecks: 200_000n, businessDate: period.businessDate }))
  let issue: { wtId: string; ledgerId: string; wipId: string }
  issue = await root.$transaction(async tx => {
    await tx.warehouseItem.update({ where: { id: ids.stock }, data: { quantity: 1, availableQty: 1, updatedAt: now } })
    const wtId = randomUUID()
    await tx.warehouseTransaction.create({ data: {
      id: wtId, warehouseItemId: ids.stock, bomItemId: ids.part, projectId: ids.project, productionId: ids.production,
      type: 'out', quantity: 1, unitCost: 999, notes: 'B4 upgrade98 existing ISSUE before migration99', createdAt: now,
    } })
    const ledger = await postInventoryIssue(tx as any, { warehouseItemId: ids.stock, warehouseTransactionId: wtId, actorId: ids.actor, entryKey: `${run}-issue-entry`, businessDate: period.businessDate })
    const wipId = randomUUID()
    await tx.$executeRawUnsafe(`INSERT INTO "WorkshopWipMovement" ("id","kind","warehouseTransactionId","inventoryValuationLedgerId","warehouseItemId","productionId","projectId","bomItemId","quantityMicros","valueKopecks","businessDate","periodKey","createdBy","createdAt") VALUES ('${wipId}','ISSUE_TO_WORKSHOP','${wtId}','${ledger.ledgerId}','${ids.stock}','${ids.production}','${ids.project}','${ids.part}',${M},100000,'${period.businessDate.toISOString().slice(0, 10)}','${period.periodKey}','${ids.actor}','${now.toISOString()}')`)
    return { wtId, ledgerId: ledger.ledgerId, wipId }
  })
  const histCmd = `${run}-historical-material-cost-command`, histEvent = `${run}-historical-material-cost-event`
  await root.$transaction(async tx => {
    await tx.financialCommand.create({ data: {
      idempotencyKey: histCmd, commandType: 'RECORD_COST', actorId: ids.actor, scopeKind: 'PROJECT', scopeId: ids.project,
      projectId: ids.project, requestHash: 'historical-material-cost', updatedAt: now,
    } })
    await tx.costEvent.create({ data: {
      id: histEvent, projectId: ids.project, allocationId: null, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION',
      sourceId: 'legacy-manual-material-before-B4', sourceRevision: 1, amountKopecks: 500n, entryType: 'ORIGINAL',
      occurredAt: now, businessDate: period.businessDate, periodKey: period.periodKey, commandKey: histCmd, entryKey: `${run}-historical-material-cost-entry`,
    } })
    await tx.financialCommand.update({ where: { idempotencyKey: histCmd }, data: {
      status: 'POSTED', completedAt: now, resultKind: 'COST_RECOGNITION', resultId: histEvent,
      resultJson: { costEventId: histEvent, costRecognitionIds: [] },
    } })
  })
  ;(ids as Record<string,string>).histEvent = histEvent
  const counts = await tableCounts()
  assert(counts.WorkshopWipMovement === '1', 'one existing WIP ISSUE row before migration99')
  writeFileSync(snapshotFile, JSON.stringify({ run, ids, issue, counts }, null, 2))
  console.log(JSON.stringify({ phase: 'before', migrations: 99, tables: Object.keys(counts).length, wipRows: counts.WorkshopWipMovement, existingIssue: issue.wtId }))
  console.log('B4_UPGRADE_99_EXISTING_ISSUE_READY')
}

async function after() {
  const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8')) as { run: string; ids: Record<string, string>; issue: { wtId: string; ledgerId: string; wipId: string }; counts: Record<string, string> }
  assert(await migrationCount() === 100, 'upgrade must end with exactly 100 applied migrations')
  const counts = await tableCounts()
  for (const [table, beforeCount] of Object.entries(snapshot.counts)) {
    if (table === '_prisma_migrations') continue
    assert(table in counts && counts[table] === beforeCount, `pre-upgrade table/count preserved: ${table} (${beforeCount})`)
  }
  assert(counts.WorkshopWipOperation === '0', 'new WorkshopWipOperation table exists and is empty after upgrade')
  const wip = await root.workshopWipMovement.findUniqueOrThrow({ where: { id: snapshot.issue.wipId } })
  assert(wip.kind === 'ISSUE_TO_WORKSHOP' && wip.quantityMicros === M && wip.valueKopecks === 100_000n && wip.warehouseTransactionId === snapshot.issue.wtId && wip.inventoryValuationLedgerId === snapshot.issue.ledgerId, 'existing ISSUE WIP row preserved')
  assert(wip.operationId === null && wip.sourceIssueMovementId === null && wip.costEventId === null, 'existing ISSUE row has NULL B4 links')
  const histCost = await root.costEvent.findUniqueOrThrow({ where: { id: snapshot.ids.histEvent } })
  assert(histCost.sourceType === 'MATERIAL_CONSUMPTION' && histCost.amountKopecks === 500n, 'historical material CostEvent preserved untouched')
  assert(await root.workshopWipMovement.count({ where: { costEventId: snapshot.ids.histEvent } }) === 0, 'upgrade does not fabricate WIP movement for historical CostEvent')
  const wt = await root.warehouseTransaction.findUniqueOrThrow({ where: { id: snapshot.issue.wtId } })
  const valuation = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: snapshot.ids.stock } })
  assert(wt.quantity === 1 && wt.productionId === snapshot.ids.production && valuation.quantityMicros === M && valuation.valueKopecks === 100_000n, 'existing warehouse issue and valuation preserved')
  let quantityErr = ''
  try { await root.warehouseTransaction.update({ where: { id: wt.id }, data: { quantity: 2 } }) } catch (error) { quantityErr = errText(error) }
  assert(quantityErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE'), `post-upgrade quantity update rejected (${quantityErr})`)
  let attributionErr = ''
  try { await root.warehouseTransaction.update({ where: { id: wt.id }, data: { productionId: snapshot.ids.altProduction } }) } catch (error) { attributionErr = errText(error) }
  assert(attributionErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE'), `post-upgrade attribution update rejected (${attributionErr})`)
  let valuationErr = ''
  try { await root.inventoryValuation.update({ where: { id: valuation.id }, data: { warehouseItemId: snapshot.ids.altStock } }) } catch (error) { valuationErr = errText(error) }
  assert(valuationErr.includes('FIN_INVENTORY_VALUATION_IDENTITY_IMMUTABLE'), `post-upgrade valuation identity update rejected (${valuationErr})`)
  const afterWip = await root.workshopWipMovement.findUniqueOrThrow({ where: { id: snapshot.issue.wipId } })
  assert(afterWip.quantityMicros === M && afterWip.valueKopecks === 100_000n, 'rejected post-upgrade mutations leave existing ISSUE row unchanged')
  console.log(JSON.stringify({ phase: 'after', migrations: 100, preservedTables: Object.keys(snapshot.counts).length - 1, existingIssueRows: counts.WorkshopWipMovement, operationRows: counts.WorkshopWipOperation }))
  console.log('B4_UPGRADE_99_ORIGINAL_100_EXISTING_ISSUE_PRESERVED_PASS')
  console.log('FIN_B4_UPGRADE_99_ORIGINAL_100 PASS')
}

const runPhase = phase === 'before' ? before : phase === 'after' ? after : null
if (!runPhase) throw new Error('UPGRADE_PHASE must be before or after')
runPhase().catch(error => { console.error('FIN_B4_UPGRADE_99_ORIGINAL_100 FAIL', error?.stack || error); process.exitCode = 1 }).finally(async () => {
  await root.$disconnect().catch(() => {})
  await disconnectPrisma().catch(() => {})
})
