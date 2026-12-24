import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { warehouse } from '@/lib/db/warehouse'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { productionContext } from '@/lib/db/production-history'
import { lockProductionRow } from '@/lib/db/production-lifecycle'
import { lockBomRows } from '@/lib/db/bom-guard'
import { lockProjectRow } from '@/lib/db/project-open'
import { ConflictError } from '@/lib/db/errors'

const root = new PrismaClient()
const phase = process.env.UPGRADE_PHASE
const snapshotFile: string = process.env.UPGRADE_SNAPSHOT || ''
const run = process.env.UPGRADE_RUN || `b3u9798-${Date.now()}`
if (!snapshotFile) throw new Error('UPGRADE_SNAPSHOT is required')
const now = new Date()
const M = 1_000_000n
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`B3_UPGRADE_9798_ASSERT: ${m}`) }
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
  assert(await migrationCount() === 97, 'filled upgrade baseline must have exactly 97 applied migrations')
  const ids = {
    actor: `${run}-actor`, role: `${run}-role`, userRole: `${run}-user-role`,
    contact: `${run}-contact`, contract: `${run}-contract`, contract2: `${run}-contract2`, project: `${run}-project`, project2: `${run}-project2`,
    bom: `${run}-bom`, part: `${run}-part`, altPart: `${run}-alt-part`, stock: `${run}-stock`, altStock: `${run}-alt-stock`, production: `${run}-production`, altProduction: `${run}-alt-production`,
    reservation: `${run}-reservation`, issueKey: `${run}-A-upgrade-97-98-0001`, issue: `${run}-historical-issue`, wip: `${run}-historical-wip`, ledger: `${run}-historical-ledger`, valuation: `${run}-valuation`,
  }
  await root.$transaction(async tx => {
    await tx.user.create({ data: { id: ids.actor, email: `${run}@invalid`, name: 'B3 upgrade97 actor', passwordHash: 'not-login', updatedAt: now } })
    await tx.role.create({ data: { id: ids.role, code: 'admin', name: 'Admin', updatedAt: now } })
    await tx.userRole.create({ data: { userId: ids.actor, roleId: ids.role } })
    await tx.contact.create({ data: { id: ids.contact, type: 'company', companyName: 'B3 upgrade97 customer', updatedAt: now } })
    await tx.contract.create({ data: { id: ids.contract, number: `B3U9798-${run}`.slice(0, 80), contactId: ids.contact, title: 'B3 upgrade97', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
    await tx.contract.create({ data: { id: ids.contract2, number: `B3U9798-2-${run}`.slice(0, 80), contactId: ids.contact, title: 'B3 upgrade97 2', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
    for (const [id, suffix, rowContractId] of [[ids.project, '1', ids.contract], [ids.project2, '2', ids.contract2]] as const) {
      await tx.project.create({ data: { id, externalNumber: `B3U9798-${suffix}-${run}`.slice(0, 80), name: `B3 upgrade97 project ${suffix}`, contractId: rowContractId, contactId: ids.contact, contractAmount: '100000.00', managerId: ids.actor, updatedAt: now } })
    }
    await tx.bOM.create({ data: { id: ids.bom, projectId: ids.project, status: 'draft', updatedAt: now } })
    const name = `B3 upgrade97 material ${run}`.slice(0, 120), article = `B3U9798-${run}`.slice(0, 80)
    await tx.bOMItem.create({ data: { id: ids.part, bomId: ids.bom, rowNumber: 1, name, article, quantity: 2, unit: 'шт', price: 999, isFromWarehouse: true, updatedAt: now } })
    await tx.bOMItem.create({ data: { id: ids.altPart, bomId: ids.bom, rowNumber: 2, name: `Alt ${name}`.slice(0, 120), article: `B3U9798-alt-${run}`.slice(0, 80), quantity: 1, unit: 'шт', price: 1, isFromWarehouse: false, updatedAt: now } })
    await tx.warehouseItem.create({ data: { id: ids.stock, name, article, unit: 'шт', quantity: 2, reservedQty: 0, availableQty: 2, updatedAt: now } })
    await tx.warehouseItem.create({ data: { id: ids.altStock, name: `Alt stock ${name}`.slice(0, 120), unit: 'шт', quantity: 0, reservedQty: 0, availableQty: 0, updatedAt: now } })
  })
  await root.$transaction(tx => initializeInventoryValuation(tx as any, { warehouseItemId: ids.stock, actorId: ids.actor, entryKey: `${run}-opening`, quantityMicros: 2n * M, valueKopecks: 200_000n, businessDate: now }))
  for (const [id, withAllocation] of [[ids.production, true], [ids.altProduction, false]] as const) {
    await root.$transaction(async tx => {
      await productionContext(tx as any, ids.actor, 'create')
      await tx.production.create({ data: { id, projectId: ids.project, title: `B3 upgrade97 ${id}`, status: withAllocation ? 'planning' : 'active', materialMode: 'our_materials', materialsReceivedAt: now, progress: 0, updatedAt: now } })
      if (withAllocation) {
        await tx.productionMaterialAllocation.create({ data: { productionId: id, bomItemId: ids.part, quantityMicros: 2n * M, createdBy: ids.actor, updatedBy: ids.actor } })
        await productionContext(tx as any, ids.actor, 'update')
        await tx.production.update({ where: { id }, data: { status: 'active', updatedAt: now } })
      }
    })
  }
  await root.$transaction(async tx => {
    await tx.warehouseReservation.create({ data: { id: ids.reservation, warehouseItemId: ids.stock, bomItemId: ids.part, projectId: ids.project, productionId: ids.production, source: 'production', quantity: 1, remaining: 0, createdBy: ids.actor, reason: 'B3 upgrade97 reserve' } })
    await warehouse.applyTransaction(ids.stock, { type: 'reserve', quantity: 1, bomItemId: ids.part, reservationId: ids.reservation, notes: 'B3 upgrade97 reserve' }, tx as any)
    await tx.warehouseReservation.update({ where: { id: ids.reservation }, data: { remaining: 1 } })
  })
  const issued = await root.$transaction(async tx => warehouse.applyTransaction(
    ids.stock, { type: 'out', quantity: 1, bomItemId: ids.part, productionId: ids.production, notes: 'B3 upgrade97 historical WIP issue' },
    tx as any, undefined, undefined, undefined, {
      actorId: ids.actor, idempotencyKey: ids.issueKey,
      authorizeObject: async authTx => {
        await lockProductionRow(authTx, ids.production)
        await lockBomRows(authTx, ids.bom)
        await lockProjectRow(authTx, ids.project)
      },
    },
  ))
  ids.issue = issued.transaction.id
  const wip = await root.workshopWipMovement.findUniqueOrThrow({ where: { warehouseTransactionId: ids.issue } })
  ids.wip = wip.id
  const ledger = await root.inventoryValuationLedger.findUniqueOrThrow({ where: { warehouseTransactionId: ids.issue } })
  assert(wip.quantityMicros === M && wip.valueKopecks === 100_000n && wip.inventoryValuationLedgerId === ledger.id, 'historical WIP source exists before migration98')
  ids.ledger = ledger.id
  ids.valuation = ledger.valuationId
  const counts = await tableCounts()
  writeFileSync(snapshotFile, JSON.stringify({ run, ids, counts, wip: { id: wip.id, quantityMicros: wip.quantityMicros.toString(), valueKopecks: wip.valueKopecks.toString(), ledgerId: ledger.id } }, null, 2))
  console.log(JSON.stringify({ phase: 'before', migrations: 97, tables: Object.keys(counts).length, wipRows: counts.WorkshopWipMovement, historicalIssue: ids.issue }))
  console.log('B3_UPGRADE_97_HISTORICAL_WIP_READY')
}

async function after() {
  const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8')) as { run: string; ids: Record<string, string>; counts: Record<string, string>; wip: { id: string; quantityMicros: string; valueKopecks: string; ledgerId: string } }
  assert(await migrationCount() === 98, 'upgrade must end with exactly 98 applied migrations')
  const counts = await tableCounts()
  for (const [table, beforeCount] of Object.entries(snapshot.counts)) {
    if (table === '_prisma_migrations') continue
    assert(table in counts && counts[table] === beforeCount, `pre-upgrade table/count preserved: ${table} (${beforeCount})`)
  }
  const wip = await root.workshopWipMovement.findUniqueOrThrow({ where: { id: snapshot.wip.id } })
  assert(wip.quantityMicros === BigInt(snapshot.wip.quantityMicros) && wip.valueKopecks === BigInt(snapshot.wip.valueKopecks) && wip.inventoryValuationLedgerId === snapshot.wip.ledgerId, 'historical WIP row preserved untouched')
  const wt = await root.warehouseTransaction.findUniqueOrThrow({ where: { id: snapshot.ids.issue } })
  const valuation = await root.inventoryValuation.findUniqueOrThrow({ where: { id: snapshot.ids.valuation } })
  assert(wt.quantity === 1 && wt.warehouseItemId === snapshot.ids.stock && valuation.warehouseItemId === snapshot.ids.stock, 'historical WarehouseTransaction and InventoryValuation preserved')

  let quantityErr = ''
  try { await root.warehouseTransaction.update({ where: { id: wt.id }, data: { quantity: 2 } }) } catch (error) { quantityErr = errText(error) }
  assert(quantityErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE'), `post-upgrade quantity update rejected (${quantityErr})`)
  let attributionErr = ''
  try { await root.warehouseTransaction.update({ where: { id: wt.id }, data: { productionId: snapshot.ids.altProduction } }) } catch (error) { attributionErr = errText(error) }
  assert(attributionErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE'), `post-upgrade attribution update rejected (${attributionErr})`)
  let valuationErr = ''
  try { await root.inventoryValuation.update({ where: { id: valuation.id }, data: { warehouseItemId: snapshot.ids.altStock } }) } catch (error) { valuationErr = errText(error) }
  assert(valuationErr.includes('FIN_INVENTORY_VALUATION_IDENTITY_IMMUTABLE'), `post-upgrade valuation identity update rejected (${valuationErr})`)
  const wtAfter = await root.warehouseTransaction.findUniqueOrThrow({ where: { id: wt.id } })
  const valuationAfter = await root.inventoryValuation.findUniqueOrThrow({ where: { id: valuation.id } })
  assert(wtAfter.quantity === 1 && wtAfter.productionId === snapshot.ids.production && valuationAfter.warehouseItemId === snapshot.ids.stock, 'rejected post-upgrade updates leave historical records unchanged')
  console.log(JSON.stringify({ phase: 'after', migrations: 98, preservedTables: Object.keys(snapshot.counts).length - 1, wipRows: counts.WorkshopWipMovement, guardsOnHistoricalRows: true }))
  console.log('FINAL06_FILLED_UPGRADE_97_98_PRESERVED_AND_GUARDS_ACTIVE_PASS')
  console.log('FIN_B3_UPGRADE_97_98 PASS')
}

const runPhase = phase === 'before' ? before : phase === 'after' ? after : null
if (!runPhase) throw new Error('UPGRADE_PHASE must be before or after')
runPhase().catch(error => { console.error('FIN_B3_UPGRADE_97_98 FAIL', error?.stack || error); process.exitCode = 1 }).finally(async () => {
  await root.$disconnect().catch(() => {})
  await disconnectPrisma().catch(() => {})
})
