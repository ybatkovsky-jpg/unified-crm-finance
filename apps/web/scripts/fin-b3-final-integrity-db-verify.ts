import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { warehouse } from '@/lib/db/warehouse'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { productionContext } from '@/lib/db/production-history'
import { lockProductionRow } from '@/lib/db/production-lifecycle'
import { lockBomRows } from '@/lib/db/bom-guard'
import { lockProjectRow } from '@/lib/db/project-open'
import { ConflictError } from '@/lib/db/errors'

const root = new PrismaClient()
const RUN = process.env.FINAL_B3_RUN || `b3fin-${Date.now()}`
const now = new Date()
const M = 1_000_000n
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`FIN_B3_FINAL_ASSERT: ${m}`) }
function micros(q: number) { return BigInt(Math.round(q * 1_000_000)) }
function errText(e: unknown) { return String((e as { message?: string })?.message || e) }

async function main() {
  const actorId = `${RUN}-actor`
  await root.user.create({ data: { id: actorId, email: `${RUN}@invalid`, name: 'B3 final integrity', passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actorId, roleId: `${RUN}-role-admin` } })
  const contactId = `${RUN}-contact`, contractId = `${RUN}-contract`, contract2Id = `${RUN}-contract2`, projectId = `${RUN}-project`, project2Id = `${RUN}-project2`, bomId = `${RUN}-bom`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'B3 final customer', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `B3F-${RUN}`.slice(0, 80), contactId, title: 'B3 final integrity', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.contract.create({ data: { id: contract2Id, number: `B3F2-${RUN}`.slice(0, 80), contactId, title: 'B3 final integrity 2', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  for (const [id, suffix, rowContractId] of [[projectId, '1', contractId], [project2Id, '2', contract2Id]] as const) {
    await root.project.create({ data: { id, externalNumber: `B3F-${suffix}-${RUN}`.slice(0, 80), name: `B3 final project ${suffix}`, contractId: rowContractId, contactId, contractAmount: '100000.00', managerId: actorId, updatedAt: now } })
  }
  await root.bOM.create({ data: { id: bomId, projectId, status: 'draft', updatedAt: now } })
  let rowNumber = 0
  async function addMaterial(tag: string, openingQty: number, openingValueKopecks: number) {
    const partId = `${RUN}-${tag}-part`, stockId = `${RUN}-${tag}-stock`, article = `B3F-${RUN}-${tag}`.slice(0, 80), name = `B3 final material ${RUN} ${tag}`.slice(0, 120)
    await root.bOMItem.create({ data: { id: partId, bomId, rowNumber: ++rowNumber, name, article, quantity: openingQty, unit: 'шт', price: 999, isFromWarehouse: true, updatedAt: now } })
    await root.warehouseItem.create({ data: { id: stockId, name, article, unit: 'шт', quantity: openingQty, reservedQty: 0, availableQty: openingQty, updatedAt: now } })
    await root.$transaction(tx => initializeInventoryValuation(tx as any, { warehouseItemId: stockId, actorId, entryKey: `${RUN}-${tag}-opening`, quantityMicros: micros(openingQty), valueKopecks: BigInt(openingValueKopecks), businessDate: now }))
    return { partId, stockId }
  }
  async function addProduction(tag: string, allocations: Array<{ part: { partId: string }; qty: number }> = []) {
    const id = `${RUN}-${tag}-prod`
    await root.$transaction(async tx => {
      await productionContext(tx as any, actorId, 'create')
      await tx.production.create({ data: { id, projectId, title: `B3 final ${tag}`, status: allocations.length ? 'planning' : 'active', materialMode: 'our_materials', materialsReceivedAt: now, progress: 0, updatedAt: now } })
      for (const allocation of allocations) {
        await tx.productionMaterialAllocation.create({ data: { productionId: id, bomItemId: allocation.part.partId, quantityMicros: micros(allocation.qty), createdBy: actorId, updatedBy: actorId } })
      }
      if (allocations.length) {
        await productionContext(tx as any, actorId, 'update')
        await tx.production.update({ where: { id }, data: { status: 'active', updatedAt: now } })
      }
    })
    return { id }
  }
  async function reserve(prodId: string, item: { partId: string; stockId: string }, qty: number) {
    const id = randomUUID()
    await root.$transaction(async tx => {
      await tx.warehouseReservation.create({ data: { id, warehouseItemId: item.stockId, bomItemId: item.partId, projectId, productionId: prodId, source: 'production', quantity: qty, remaining: 0, createdBy: actorId, reason: 'B3 final integrity reserve' } })
      await warehouse.applyTransaction(item.stockId, { type: 'reserve', quantity: qty, bomItemId: item.partId, reservationId: id, notes: 'B3 final integrity reserve' }, tx as any)
      await tx.warehouseReservation.update({ where: { id }, data: { remaining: qty } })
    })
  }
  async function issue(prodId: string, item: { partId: string; stockId: string }, qty: number, key: string) {
    return root.$transaction(async tx => warehouse.applyTransaction(
      item.stockId,
      { type: 'out', quantity: qty, bomItemId: item.partId, productionId: prodId, notes: `B3 final integrity issue ${key}` },
      tx as any, undefined, undefined, undefined, {
        actorId, idempotencyKey: key,
        authorizeObject: async authTx => {
          const part = await authTx.bOMItem.findUnique({ where: { id: item.partId }, select: { bomId: true, BOM: { select: { projectId: true } } } })
          if (!part) throw new ConflictError('Строка спецификации не найдена.')
          await lockProductionRow(authTx, prodId)
          await lockBomRows(authTx, part.bomId)
          await lockProjectRow(authTx, part.BOM.projectId)
        },
      },
    ), { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 })
  }

  const matA = await addMaterial('a', 2, 200_000)
  const prodA = await addProduction('a', [{ part: matA, qty: 2 }])
  await reserve(prodA.id, matA, 1)
  const keyA = `${RUN}-A-final-source-0001`
  const issueA = await issue(prodA.id, matA, 1, keyA)
  const wtA = await root.warehouseTransaction.findUniqueOrThrow({ where: { id: issueA.transaction.id } })
  const ledgerA = await root.inventoryValuationLedger.findUniqueOrThrow({ where: { warehouseTransactionId: wtA.id } })
  const wipA = await root.workshopWipMovement.findUniqueOrThrow({ where: { warehouseTransactionId: wtA.id } })
  assert(wtA.type === 'out' && wtA.quantity === 1 && wipA.quantityMicros === M && wipA.valueKopecks === 100_000n, 'fixture has one real posted WIP source')
  const originalWipCount = await root.workshopWipMovement.count()

  // FINAL-02a: InventoryValuation.warehouseItemId cannot be re-pointed after creation.
  const otherStockId = `${RUN}-other-stock`
  await root.warehouseItem.create({ data: { id: otherStockId, name: `B3 final other stock ${RUN}`.slice(0, 120), unit: 'шт', quantity: 0, reservedQty: 0, availableQty: 0, updatedAt: now } })
  let valuationIdentityErr = ''
  try { await root.inventoryValuation.update({ where: { id: ledgerA.valuationId }, data: { warehouseItemId: otherStockId } }) } catch (error) { valuationIdentityErr = errText(error) }
  assert(valuationIdentityErr.includes('FIN_INVENTORY_VALUATION_IDENTITY_IMMUTABLE'), `valuation warehouseItemId update rejected (${valuationIdentityErr})`)
  const valuationA = await root.inventoryValuation.findUniqueOrThrow({ where: { id: ledgerA.valuationId } })
  assert(valuationA.warehouseItemId === matA.stockId && valuationA.quantityMicros === M && valuationA.valueKopecks === 100_000n, 'rejected valuation identity update leaves valuation intact')
  console.log('FINAL02_VALUATION_WAREHOUSE_ITEM_UPDATE_REJECTED_PASS')

  // FINAL-02b: SQL validation must reject a WIP whose ledger valuation belongs to another stock card.
  const matB = await addMaterial('b', 1, 100_000)
  const prodB = await addProduction('b', [{ part: matB, qty: 1 }])
  const forgedWtId = `${RUN}-forged-wt`, forgedLedgerId = `${RUN}-forged-ledger`, forgedWipId = `${RUN}-forged-wip`
  let mismatchErr = ''
  try {
    await root.$transaction(async tx => {
      await tx.warehouseTransaction.create({ data: {
        id: forgedWtId, warehouseItemId: matB.stockId, bomItemId: matB.partId, projectId, productionId: prodB.id,
        type: 'out', quantity: 1, unitCost: 999, notes: 'FIN_B3 forged valuation-item mismatch test', createdAt: now,
      } })
      await tx.inventoryValuationLedger.create({ data: {
        id: forgedLedgerId, valuationId: ledgerA.valuationId, warehouseTransactionId: forgedWtId, kind: 'ISSUE',
        quantityDeltaMicros: -M, valueDeltaKopecks: -100_000n, quantityAfterMicros: 0n, valueAfterKopecks: 0n,
        sequence: 999, commandKey: ledgerA.commandKey, entryKey: `${RUN}-forged-ledger-entry`, businessDate: now, periodKey: ledgerA.periodKey,
      } })
      await tx.workshopWipMovement.create({ data: {
        id: forgedWipId, kind: 'ISSUE_TO_WORKSHOP', warehouseTransactionId: forgedWtId, inventoryValuationLedgerId: forgedLedgerId,
        warehouseItemId: matB.stockId, productionId: prodB.id, projectId, bomItemId: matB.partId,
        quantityMicros: M, valueKopecks: 100_000n, businessDate: now, periodKey: ledgerA.periodKey, createdBy: actorId,
      } })
    })
  } catch (error) { mismatchErr = errText(error) }
  assert(mismatchErr.includes('FIN_WORKSHOP_WIP_VALUATION_ITEM_MISMATCH'), `WIP insert with ledger of another valuation item rejected (${mismatchErr})`)
  assert(await root.workshopWipMovement.count() === originalWipCount && await root.workshopWipMovement.findUnique({ where: { id: forgedWipId } }) === null, 'mismatched WIP is not persisted')
  assert(await root.warehouseTransaction.findUnique({ where: { id: forgedWtId } }) === null && await root.inventoryValuationLedger.findUnique({ where: { id: forgedLedgerId } }) === null, 'mismatched WIP transaction rolls back forged source rows')
  console.log('FINAL02_WIP_LEDGER_VALUATION_ITEM_MISMATCH_REJECTED_PASS')

  // FINAL-03: changing quantity of a posted WarehouseTransaction is rejected and leaves source intact.
  let quantityErr = ''
  try { await root.warehouseTransaction.update({ where: { id: wtA.id }, data: { quantity: 2 } }) } catch (error) { quantityErr = errText(error) }
  assert(quantityErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE'), `posted transaction quantity update rejected (${quantityErr})`)
  const wtAfterQuantity = await root.warehouseTransaction.findUniqueOrThrow({ where: { id: wtA.id } })
  assert(wtAfterQuantity.quantity === 1, 'rejected quantity update leaves posted WarehouseTransaction quantity unchanged')
  console.log('FINAL03_POSTED_WAREHOUSE_TRANSACTION_QUANTITY_UPDATE_REJECTED_PASS')

  // FINAL-04: production/project/BOM attribution cannot be changed after COMMIT.
  const altProjectId = project2Id
  const altProduction = await addProduction('alt')
  const altPartId = `${RUN}-alt-part`, altArticle = `B3F-${RUN}-alt`
  await root.bOMItem.create({ data: { id: altPartId, bomId, rowNumber: 99, name: `B3 final alt part ${RUN}`.slice(0, 120), article: altArticle.slice(0, 80), quantity: 1, unit: 'шт', price: 1, isFromWarehouse: false, updatedAt: now } })
  const attributionCases: Array<[string, string, string]> = [
    ['productionId', altProduction.id, wtA.productionId!],
    ['projectId', altProjectId, wtA.projectId!],
    ['bomItemId', altPartId, wtA.bomItemId!],
  ]
  for (const [field, attemptValue, originalValue] of attributionCases) {
    let attrErr = ''
    try { await root.warehouseTransaction.update({ where: { id: wtA.id }, data: { [field]: attemptValue } as any }) } catch (error) { attrErr = errText(error) }
    assert(attrErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE'), `posted transaction ${field} update rejected (${attrErr})`)
    const fresh = await root.warehouseTransaction.findUniqueOrThrow({ where: { id: wtA.id } })
    assert((fresh as any)[field] === originalValue, `rejected ${field} update leaves original attribution unchanged`)
  }
  console.log('FINAL04_POSTED_WAREHOUSE_TRANSACTION_ATTRIBUTION_UPDATE_REJECTED_PASS')

  // FINAL-01: valuation-preclaim replay must re-run live object authorization in a real transaction.
  const beforeReplayAuth = {
    wip: await root.workshopWipMovement.count(), wt: await root.warehouseTransaction.count(),
    ledger: await root.inventoryValuationLedger.count(), command: await root.financialCommand.count(),
  }
  let replayAuthError: any = null
  try {
    await root.$transaction(tx => warehouse.applyTransaction(
      matA.stockId,
      { type: 'out', quantity: 1, bomItemId: matA.partId, productionId: prodA.id, notes: `B3 final integrity issue ${keyA}` },
      tx as any, undefined, undefined, undefined, {
        actorId, idempotencyKey: keyA,
        authorizeObject: async () => { throw Object.assign(new Error('project access revoked'), { statusCode: 403 }) },
      },
    ))
  } catch (error) { replayAuthError = error }
  assert(replayAuthError && replayAuthError.statusCode === 403 && errText(replayAuthError).includes('project access revoked'), `FINAL-01 replay after revoked project access rejects 403 (${errText(replayAuthError)})`)
  assert(await root.workshopWipMovement.count() === beforeReplayAuth.wip
    && await root.warehouseTransaction.count() === beforeReplayAuth.wt
    && await root.inventoryValuationLedger.count() === beforeReplayAuth.ledger
    && await root.financialCommand.count() === beforeReplayAuth.command
    && await root.workshopWipMovement.findUniqueOrThrow({ where: { id: wipA.id } }).then(row => row.quantityMicros === wipA.quantityMicros && row.valueKopecks === wipA.valueKopecks), 'FINAL-01 rejected replay leaves DB counts and original WIP unchanged')
  console.log('FINAL01_REALPG_REPLAY_AFTER_PROJECT_ACCESS_REVOCATION_REJECTED_PASS')

  // Extra: the same posted source cannot be deleted or truncated.
  let deleteErr = ''
  try { await root.warehouseTransaction.delete({ where: { id: wtA.id } }) } catch (error) { deleteErr = errText(error) }
  assert(deleteErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE') && await root.warehouseTransaction.findUnique({ where: { id: wtA.id } }) !== null, 'posted transaction delete rejected')
  let truncateErr = ''
  try { await root.$executeRawUnsafe('TRUNCATE "WarehouseTransaction" CASCADE') } catch (error) { truncateErr = errText(error) }
  assert(truncateErr.includes('FIN_WAREHOUSE_TRANSACTION_IMMUTABLE') && await root.warehouseTransaction.findUnique({ where: { id: wtA.id } }) !== null, 'posted transaction truncate rejected')
  console.log('EXTRA_POSTED_WAREHOUSE_TRANSACTION_DELETE_TRUNCATE_REJECTED_PASS')

  console.log(JSON.stringify({ run: RUN, source: wtA.id, wipRows: originalWipCount }))
  console.log('FIN_B3_FINAL_INTEGRITY_DB PASS')
}

main().catch(error => { console.error('FIN_B3_FINAL_INTEGRITY_DB FAIL', error?.stack || error); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
