import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { initializeInventoryValuation, postInventoryIssue, preclaimInventoryMovement } from '@/lib/db/inventory-valuation'
import { productionContext } from '@/lib/db/production-history'

const root = new PrismaClient()
const phase = process.env.UPGRADE_PHASE
const snapshotPath = process.env.UPGRADE_SNAPSHOT
const run = process.env.UPGRADE_RUN || `b3upg-${Date.now()}`
if (!snapshotPath) throw new Error('UPGRADE_SNAPSHOT is required')
const snapshotFile: string = snapshotPath
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`B3_UPGRADE_ASSERT: ${m}`) }

async function migrationCount() {
  const rows = await root.$queryRawUnsafe<Array<{ count: number }>>(
    'SELECT count(*)::int AS count FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
  )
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
  assert(await migrationCount() === 96, 'filled upgrade baseline must have exactly 96 applied migrations')
  const ids = {
    actor: `${run}-actor`, role: `${run}-role`, userRole: `${run}-user-role`,
    contact: `${run}-contact`, contract: `${run}-contract`, project: `${run}-project`, supplier: `${run}-supplier`,
    bom: `${run}-bom`, part: `${run}-part`, stock: `${run}-stock`, production: `${run}-production`,
    allocation: `${run}-allocation-unused`, issue: `${run}-historical-issue`, ledger: `${run}-historical-ledger`,
  }
  await root.$transaction(async tx => {
    await tx.user.create({ data: { id: ids.actor, email: `${run}@invalid`, name: 'B3 upgrade historical actor', passwordHash: 'not-login', updatedAt: now } })
    await tx.role.create({ data: { id: ids.role, code: `b3upgrade_${run}`.slice(0, 60), name: 'B3 upgrade role', updatedAt: now } })
    await tx.userRole.create({ data: { userId: ids.actor, roleId: ids.role } })
    await tx.contact.create({ data: { id: ids.contact, type: 'company', companyName: 'B3 upgrade customer', updatedAt: now } })
    await tx.contract.create({ data: { id: ids.contract, number: `B3U-${run}`.slice(0, 80), contactId: ids.contact, title: 'B3 upgrade', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
    await tx.project.create({ data: { id: ids.project, externalNumber: `B3U-${run}`.slice(0, 80), name: 'B3 upgrade project', contractId: ids.contract, contactId: ids.contact, contractAmount: '100000.00', managerId: ids.actor, updatedAt: now } })
    await tx.counterparty.create({ data: { id: ids.supplier, name: `B3 upgrade supplier ${run}`, type: 'supplier', updatedAt: now } })
    await tx.bOM.create({ data: { id: ids.bom, projectId: ids.project, status: 'draft', updatedAt: now } })
    const name = `B3 upgrade material ${run}`, article = `B3U-${run}`.slice(0, 80)
    await tx.bOMItem.create({ data: { id: ids.part, bomId: ids.bom, rowNumber: 1, name, article, quantity: 3, unit: 'шт', price: 999, isFromWarehouse: true, updatedAt: now } })
    await tx.warehouseItem.create({ data: { id: ids.stock, name, article, unit: 'шт', quantity: 3, reservedQty: 0, availableQty: 3, updatedAt: now } })
    await productionContext(tx as any, ids.actor, 'create')
    await tx.production.create({ data: { id: ids.production, projectId: ids.project, title: 'B3 historical production', status: 'active', materialMode: 'our_materials', materialsReceivedAt: now, progress: 0, updatedAt: now } })
    // Historical valued production issue BEFORE migration97: the WIP table does not exist yet and must not be fabricated by upgrade.
    await initializeInventoryValuation(tx as any, { warehouseItemId: ids.stock, actorId: ids.actor, entryKey: `${run}-opening`, quantityMicros: 3_000_000n, valueKopecks: 100n, businessDate: now })
    const entryKey = `${run}-historical-issue-entry`
    const preclaim = await preclaimInventoryMovement(tx as any, { kind: 'ISSUE', warehouseItemId: ids.stock, warehouseTransactionId: ids.issue, actorId: ids.actor, entryKey, businessDate: now })
    await tx.warehouseTransaction.create({ data: {
      id: ids.issue, warehouseItemId: ids.stock, bomItemId: ids.part, projectId: ids.project, productionId: ids.production,
      type: 'out', quantity: 1, unitCost: 999, notes: 'historical issue before migration97', createdAt: now,
    } })
    await tx.warehouseItem.update({ where: { id: ids.stock }, data: { quantity: 2, availableQty: 2, updatedAt: now } })
    const posted = await postInventoryIssue(tx as any, { warehouseItemId: ids.stock, warehouseTransactionId: ids.issue, actorId: ids.actor, entryKey, businessDate: now, preclaim })
    assert(posted.ledgerId.length > 0, 'historical ISSUE ledger created before migration97')
  })
  const counts = await tableCounts()
  assert(!('WorkshopWipMovement' in counts), 'WorkshopWipMovement table must be absent at schema96')
  writeFileSync(snapshotFile, JSON.stringify({ run, ids, counts }, null, 2))
  console.log(JSON.stringify({ phase: 'before', migrations: 96, tables: Object.keys(counts).length, historicalProductionOut: ids.issue }))
  console.log('B3_UPGRADE_PRE_HISTORICAL_OUT_READY')
}

async function after() {
  const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8')) as { run: string; ids: Record<string, string>; counts: Record<string, string> }
  assert(await migrationCount() === 98, 'upgrade must end with exactly 98 applied migrations (migration97 + source-integrity migration98)')
  const counts = await tableCounts()
  for (const [table, beforeCount] of Object.entries(snapshot.counts)) {
    if (table === '_prisma_migrations') continue
    assert(table in counts, `pre-upgrade table ${table} still exists`)
    assert(counts[table] === beforeCount, `pre-upgrade row count preserved for ${table} (${beforeCount})`)
  }
  assert(counts.WorkshopWipMovement === '0', 'new WorkshopWipMovement table exists and is EMPTY after upgrade')
  const historicalOut = await root.warehouseTransaction.findUnique({ where: { id: snapshot.ids.issue } })
  const historicalLedger = await root.inventoryValuationLedger.findUnique({ where: { warehouseTransactionId: snapshot.ids.issue } })
  assert(historicalOut?.type === 'out' && historicalOut.productionId === snapshot.ids.production && historicalOut.quantity === 1, 'historical production out is preserved untouched')
  assert(historicalLedger?.kind === 'ISSUE' && historicalLedger.quantityDeltaMicros === -1_000_000n && historicalLedger.valueDeltaKopecks === -33n, 'historical ISSUE ledger is preserved untouched')
  assert(await root.workshopWipMovement.count() === 0, 'historical production out is NOT backfilled into WIP')
  console.log(JSON.stringify({ phase: 'after', migrations: 98, preservedTables: Object.keys(snapshot.counts).length - 1, wipRows: 0, historicalIssuePreserved: true }))
  console.log('WIP19_FILLED_UPGRADE_96_97_HISTORY_PRESERVED_NO_BACKFILL_PASS')
  console.log('FIN_B3_UPGRADE_96_97 PASS')
}

const runPhase = phase === 'before' ? before : phase === 'after' ? after : null
if (!runPhase) throw new Error('UPGRADE_PHASE must be before or after')
runPhase().catch(error => { console.error('FIN_B3_UPGRADE_96_97 FAIL', error?.stack || error); process.exitCode = 1 }).finally(async () => { await root.$disconnect().catch(() => {}) })
