import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'

const root = new PrismaClient()
const phase = process.env.UPGRADE_PHASE
const snapshotPath = process.env.UPGRADE_SNAPSHOT
const run = process.env.UPGRADE_RUN || `b2upg-${Date.now()}`
if (!snapshotPath) throw new Error('UPGRADE_SNAPSHOT is required')
const snapshotFile: string = snapshotPath
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`UPGRADE ASSERT: ${m}`) }

async function migrationCount() {
  const rows = await root.$queryRawUnsafe<Array<{ count: number }>>(
    'SELECT count(*)::int AS count FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
  )
  return rows[0].count
}
async function tableCounts() {
  const tables = await root.$queryRawUnsafe<Array<{ tablename: string }>>(
    `SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`,
  )
  const counts: Record<string, string> = {}
  for (const { tablename } of tables) {
    const quoted = `"${tablename.replaceAll('"', '""')}"`
    const rows = await root.$queryRawUnsafe<Array<{ count: string }>>(`SELECT count(*)::text AS count FROM ${quoted}`)
    counts[tablename] = rows[0].count
  }
  return counts
}

async function before() {
  assert(await migrationCount() === 94, 'fresh upgrade baseline must have exactly 94 applied migrations')
  const users = await root.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id FROM "User" WHERE email='admin@local' LIMIT 1`,
  )
  assert(users[0]?.id, 'seeded admin@local user is required for filled-database upgrade')
  const adminId = users[0].id
  const ids = {
    contact: `${run}-contact`, contract: `${run}-contract`, project: `${run}-project`, supplier: `${run}-supplier`,
    bom: `${run}-bom`, part: `${run}-part`, request: `${run}-request`, item: `${run}-item`,
    stock: `${run}-stock`, movement: `${run}-movement`,
  }
  await root.$executeRaw`INSERT INTO "Contact" (id, type, "companyName", "updatedAt") VALUES (${ids.contact}, 'company', ${'B2 upgrade customer'}, ${now})`
  await root.$executeRaw`INSERT INTO "Contract" (id, number, "contactId", title, amount, status, "signedAt", "updatedAt") VALUES (${ids.contract}, ${`UPG-${run}`}, ${ids.contact}, ${'B2 upgrade contract'}, 100000, 'signed', ${now}, ${now})`
  await root.$executeRaw`INSERT INTO "Project" (id, "externalNumber", name, "contractId", "contactId", "contractAmount", "managerId", "updatedAt") VALUES (${ids.project}, ${`UPG-EXT-${run}`}, ${'B2 upgrade project'}, ${ids.contract}, ${ids.contact}, 100000, ${adminId}, ${now})`
  await root.$executeRaw`INSERT INTO "Counterparty" (id, name, type, "updatedAt") VALUES (${ids.supplier}, ${`B2 upgrade supplier ${run}`}, 'supplier', ${now})`
  await root.$executeRaw`INSERT INTO "BOM" (id, "projectId", status, "updatedAt") VALUES (${ids.bom}, ${ids.project}, 'draft', ${now})`
  await root.$executeRaw`INSERT INTO "BOMItem" (id, "bomId", "rowNumber", name, article, quantity, unit, price, "isFromWarehouse", "updatedAt") VALUES (${ids.part}, ${ids.bom}, 1, ${`B2 upgrade material ${run}`}, ${`UPG-ART-${run}`}, 100, 'шт', 20, true, ${now})`
  await root.$executeRaw`INSERT INTO "PurchaseRequest" (id, number, "projectId", "supplierId", status, "updatedAt") VALUES (${ids.request}, ${`UPG-PR-${run}`}, ${ids.project}, ${ids.supplier}, 'sent', ${now})`
  // At schema 94 this table has no receipt accounting columns yet.
  await root.$executeRaw`INSERT INTO "PurchaseRequestItem" (id, "requestId", "bomItemId", quantity, "itemStatus", price) VALUES (${ids.item}, ${ids.request}, ${ids.part}, 100, 'ordered', 20)`
  await root.$executeRaw`INSERT INTO "WarehouseItem" (id, name, article, unit, quantity, "reservedQty", "availableQty", "updatedAt") VALUES (${ids.stock}, ${`B2 upgrade material ${run}`}, ${`UPG-ART-${run}`}, 'шт', 1, 0, 1, ${now})`
  await root.$executeRaw`INSERT INTO "WarehouseTransaction" (id, "warehouseItemId", "bomItemId", "projectId", "purchaseRequestItemId", type, quantity, notes) VALUES (${ids.movement}, ${ids.stock}, ${ids.part}, ${ids.project}, ${ids.item}, 'in', 1, 'historical pre-95 receipt')`
  const counts = await tableCounts()
  writeFileSync(snapshotFile, JSON.stringify({ run, ids, counts }, null, 2))
  console.log(JSON.stringify({ phase: 'before', migrations: 94, tables: Object.keys(counts).length, fixtureItem: ids.item, warehouseTransactions: counts.WarehouseTransaction }))
  console.log('UPGRADE_PRE_FIXTURE_READY')
}

async function after() {
  const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8')) as {
    run: string
    ids: Record<string, string>
    counts: Record<string, string>
  }
  assert(await migrationCount() === 96, 'upgrade must end with exactly 96 applied migrations')
  const counts = await tableCounts()
  for (const [table, beforeCount] of Object.entries(snapshot.counts)) {
    if (table === '_prisma_migrations') continue
    assert(table in counts, `pre-upgrade table ${table} still exists`)
    assert(counts[table] === beforeCount, `pre-upgrade row count preserved for ${table} (${beforeCount})`)
  }
  assert(counts.PurchaseItemReceipt === '0', 'new PurchaseItemReceipt journal exists and is empty after upgrade')
  const item = await root.$queryRawUnsafe<Array<{
    receiptAccountingStatus: string
    receivedQuantityMicros: string
    receivedValueKopecks: string
  }>>(
    `SELECT "receiptAccountingStatus"::text, "receivedQuantityMicros"::text, "receivedValueKopecks"::text FROM "PurchaseRequestItem" WHERE id=$1`,
    snapshot.ids.item,
  )
  assert(item[0]?.receiptAccountingStatus === 'LEGACY', 'existing request item defaults to LEGACY')
  assert(item[0].receivedQuantityMicros === '0' && item[0].receivedValueKopecks === '0', 'existing request item receipt totals default to zero')
  const movement = await root.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT count(*)::int AS count FROM "WarehouseTransaction" WHERE id=$1 AND "purchaseRequestItemId"=$2`,
    snapshot.ids.movement, snapshot.ids.item,
  )
  assert(movement[0].count === 1, 'pre-upgrade warehouse receipt trace is preserved')
  console.log(JSON.stringify({
    phase: 'after', migrations: 96, preservedTables: Object.keys(snapshot.counts).length - 1,
    purchaseItemReceipts: counts.PurchaseItemReceipt, upgradedItem: item[0],
  }))
  console.log('FIN_B2_UPGRADE_94_96 PASS')
}

const runPhase = phase === 'before' ? before : phase === 'after' ? after : null
if (!runPhase) throw new Error('UPGRADE_PHASE must be before or after')
runPhase()
  .catch(error => { console.error('FIN_B2_UPGRADE_94_96 FAIL', error?.stack || error); process.exitCode = 1 })
  .finally(async () => { await root.$disconnect().catch(() => {}) })
