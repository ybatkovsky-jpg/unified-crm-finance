import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { warehouse } from '@/lib/db/warehouse'
import { initializeInventoryValuation, postInventoryIssue, preclaimInventoryMovement } from '@/lib/db/inventory-valuation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { isDeepStrictEqual } from 'node:util'
import { getProductionWipBalance, postWorkshopWipIssue } from '@/lib/db/workshop-wip'
import { consumeWorkshopWip, returnWorkshopWipToWarehouse } from '@/lib/db/workshop-wip-outflow'
import { financeCost } from '@/lib/db/finance-cost'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { lockProductionRow } from '@/lib/db/production-lifecycle'
import { lockBomRows } from '@/lib/db/bom-guard'
import { lockProjectRow } from '@/lib/db/project-open'
import { ConflictError } from '@/lib/db/errors'
import { productionContext } from '@/lib/db/production-history'

const root = new PrismaClient()
const RUN = process.env.PRCRUN || `b3-${Date.now()}`
const now = new Date()
const M = 1_000_000n
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`FIN_B3_ASSERT: ${m}`) }
function micros(value: number) { return BigInt(Math.round(value * 1_000_000)) }
function errText(error: unknown) { return String((error as { message?: string })?.message || error) }

async function main() {
  const actor: any = { id: `${RUN}-actor`, email: `${RUN}@invalid`, name: 'FIN-B3 WIP verify', roleCodes: ['admin'], isActive: true }
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  const contactId = `${RUN}-contact`, contractId = `${RUN}-contract`, projectId = `${RUN}-project`, supplierId = `${RUN}-supplier`, bomId = `${RUN}-bom`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'B3 WIP customer', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `B3-${RUN}`, contactId, title: 'B3 WIP', amount: '1000000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `B3-${RUN}`, name: 'B3 WIP verify', contractId, contactId, contractAmount: '1000000.00', managerId: actor.id, updatedAt: now } })
  await root.counterparty.create({ data: { id: supplierId, name: 'B3 WIP partner', type: 'supplier', updatedAt: now } })
  await root.bOM.create({ data: { id: bomId, projectId, status: 'draft', updatedAt: now } })
  let rowNumber = 0

  const migrations = await root.$queryRawUnsafe<Array<{ migration_name: string }>>(
    `SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
  )
  const expectedMigrations = readdirSync(new URL('../prisma/migrations/', import.meta.url), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  assert(isDeepStrictEqual(migrations.map(row => row.migration_name).sort(), expectedMigrations), 'all current migrations applied')
  const tableCount = await root.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema='public' AND table_name='WorkshopWipMovement'`,
  )
  assert(tableCount[0].count === 1, 'WorkshopWipMovement table exists')
  console.log('WIP01_SCHEMA_FRESH_APPLY_108_PASS')

  async function addMaterial(tag: string, plannedQty: number, openingQty: number, openingValueKopecks: number, opening = true) {
    const partId = `${RUN}-${tag}-part`, stockId = `${RUN}-${tag}-stock`, article = `B3W-${RUN}-${tag}`, name = `B3 WIP material ${RUN} ${tag}`
    await root.bOMItem.create({ data: { id: partId, bomId, rowNumber: ++rowNumber, name, article, quantity: plannedQty, unit: 'шт', price: 999, isFromWarehouse: true, updatedAt: now } })
    await root.warehouseItem.create({ data: { id: stockId, name, article, unit: 'шт', quantity: openingQty, reservedQty: 0, availableQty: openingQty, updatedAt: now } })
    if (opening) {
      await root.$transaction(tx => initializeInventoryValuation(tx as any, {
        warehouseItemId: stockId, actorId: actor.id, entryKey: `${RUN}-${tag}-opening`, quantityMicros: micros(openingQty), valueKopecks: BigInt(openingValueKopecks), businessDate: now,
      }))
    }
    return { partId, stockId, article, name, plannedQty }
  }
  async function addProduction(tag: string, props: { status?: string; materialMode?: string; materialsReceivedAt?: Date | null; allocations?: Array<{ part: { partId: string }; qty: number }> }) {
    const id = `${RUN}-${tag}-prod`
    const finalStatus = props.status ?? 'active'
    const hasAllocations = (props.allocations ?? []).length > 0
    await root.$transaction(async tx => {
      await productionContext(tx as any, actor.id, 'create')
      await tx.production.create({ data: {
        id, projectId, title: `B3 WIP ${tag}`, partnerId: supplierId,
        status: hasAllocations ? 'planning' : finalStatus, materialMode: props.materialMode ?? 'our_materials',
        materialsReceivedAt: props.materialsReceivedAt === undefined ? now : props.materialsReceivedAt, progress: 0, updatedAt: now,
      } })
      for (const allocation of props.allocations ?? []) {
        await tx.productionMaterialAllocation.create({ data: {
          productionId: id, bomItemId: allocation.part.partId, quantityMicros: micros(allocation.qty), createdBy: actor.id, updatedBy: actor.id,
        } })
      }
      if (hasAllocations && finalStatus !== 'planning') {
        await productionContext(tx as any, actor.id, 'update')
        await tx.production.update({ where: { id }, data: { status: finalStatus, updatedAt: now } })
      }
    })
    return { id }
  }
  async function reserve(prodId: string, item: { partId: string; stockId: string }, qty: number) {
    const reservationId = randomUUID()
    await root.$transaction(async tx => {
      await tx.warehouseReservation.create({ data: {
        id: reservationId, warehouseItemId: item.stockId, bomItemId: item.partId, projectId, productionId: prodId,
        source: 'production', quantity: qty, remaining: 0, createdBy: actor.id, reason: 'WIP test reservation',
      } })
      await warehouse.applyTransaction(item.stockId, { type: 'reserve', quantity: qty, bomItemId: item.partId, reservationId, notes: 'WIP test reservation' }, tx as any)
      await tx.warehouseReservation.update({ where: { id: reservationId }, data: { remaining: qty } })
    }, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 })
    return reservationId
  }
  async function issueInTx(tx: any, prodId: string, item: { partId: string; stockId: string }, qty: number, key: string) {
    return warehouse.applyTransaction(
      item.stockId,
      { type: 'out', quantity: qty, bomItemId: item.partId, productionId: prodId, notes: `WIP valued issue ${key}` },
      tx as any, undefined, undefined, undefined, {
        actorId: actor.id, idempotencyKey: key,
        authorizeObject: async authTx => {
          const part = await authTx.bOMItem.findUnique({ where: { id: item.partId }, select: { bomId: true, BOM: { select: { projectId: true } } } })
          if (!part) throw new ConflictError('Строка спецификации не найдена.')
          await lockProductionRow(authTx, prodId)
          await lockBomRows(authTx, part.bomId)
          await lockProjectRow(authTx, part.BOM.projectId)
          const production = await authTx.production.findFirst({ where: { id: prodId, projectId: part.BOM.projectId, deletedAt: null }, select: { id: true } })
          if (!production) throw new ConflictError('Наряд не найден.')
        },
      },
    )
  }
  async function issue(prodId: string, item: { partId: string; stockId: string }, qty: number, key: string) {
    return root.$transaction(tx => issueInTx(tx, prodId, item, qty, key), { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 })
  }
  async function valuation(stockId: string) {
    return root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: stockId }, include: { ledgerRows: { orderBy: { sequence: 'asc' } } } })
  }
  async function wipRows(prodId: string) {
    return root.workshopWipMovement.findMany({ where: { productionId: prodId }, orderBy: { createdAt: 'asc' } })
  }

  // WIP-03/04/07/08: valued active-stock production issue, second issue, replay and changed payload.
  const matA = await addMaterial('a', 10, 10, 1_000_000)
  const prodA = await addProduction('a', { allocations: [{ part: matA, qty: 10 }] })
  await reserve(prodA.id, matA, 5)
  assert(await wipRows(prodA.id).then(rows => rows.length) === 0, 'reserve/release path does not create WIP')
  const keyA1 = `${RUN}-A-issue-0001`, keyA2 = `${RUN}-A-issue-0002`
  const issueA1 = await issue(prodA.id, matA, 3, keyA1)
  const trA1 = await root.warehouseTransaction.findUniqueOrThrow({ where: { id: issueA1.transaction.id } })
  const ledgerA1 = await root.inventoryValuationLedger.findUniqueOrThrow({ where: { warehouseTransactionId: trA1.id } })
  const valA1 = await valuation(matA.stockId)
  const rowsA1 = await wipRows(prodA.id)
  assert(rowsA1.length === 1, 'one WIP row per valued production issue')
  const wipA1 = rowsA1[0]
  assert(trA1.type === 'out' && trA1.productionId === prodA.id && trA1.projectId === projectId && trA1.bomItemId === matA.partId, 'out trace links production/project/BOM')
  assert(ledgerA1.kind === 'ISSUE' && ledgerA1.quantityDeltaMicros === -3n * M && ledgerA1.valueDeltaKopecks === -300_000n, 'ISSUE ledger carries -3 units / -300,000 kopecks')
  assert(wipA1.kind === 'ISSUE_TO_WORKSHOP' && wipA1.warehouseTransactionId === trA1.id && wipA1.inventoryValuationLedgerId === ledgerA1.id, 'WIP links the exact out and ISSUE ledger')
  assert(wipA1.warehouseItemId === matA.stockId && wipA1.productionId === prodA.id && wipA1.projectId === projectId && wipA1.bomItemId === matA.partId, 'WIP snapshot fields match source')
  assert(wipA1.quantityMicros === 3n * M && wipA1.valueKopecks === 300_000n && wipA1.businessDate.getTime() === ledgerA1.businessDate.getTime() && wipA1.periodKey === ledgerA1.periodKey, 'WIP quantity/value/date equal actual ISSUE')
  assert(wipA1.valueKopecks !== BigInt(Math.round(Number(trA1.unitCost) * 100)) * 3n, 'WIP value is moving-average, not BOM planned unitCost')
  assert(valA1.quantityMicros === 7n * M && valA1.valueKopecks === 700_000n && valA1.ledgerRows.length === 2, 'inventory valuation decreases to 7 units / 700,000 kopecks')
  assert(await root.costEvent.count({ where: { projectId } }) === 0 && await root.costRecognition.count({ where: { projectId } }) === 0, 'B3 issue creates no CostEvent/CostRecognition/COGS')
  console.log('WIP01_VALUED_ISSUE_TRANSFER_TO_WIP_PASS')

  await issue(prodA.id, matA, 2, keyA2)
  const valA2 = await valuation(matA.stockId), rowsA2 = await wipRows(prodA.id)
  const balA2 = await root.$transaction(tx => getProductionWipBalance(tx as any, prodA.id))
  assert(rowsA2.length === 2 && balA2.quantityMicros === 5n * M && balA2.valueKopecks === 500_000n, 'second issue accumulates WIP qty/value')
  assert(rowsA2.reduce((s, r) => s + r.quantityMicros, 0n) === 5n * M && rowsA2.reduce((s, r) => s + r.valueKopecks, 0n) === 500_000n, 'derived WIP balance equals sum of rows')
  assert(valA2.quantityMicros === 5n * M && valA2.valueKopecks === 500_000n, 'second inventory issue leaves 5 units / 500,000')
  console.log('WIP02_MULTIPLE_TRANSFERS_ACCUMULATE_PASS')

  // WIP-03: moving-average cost changes between two transfers; each transfer uses its own actual cost.
  const matW = await addMaterial('w', 10, 10, 1_000_000)
  const prodW = await addProduction('w', { allocations: [{ part: matW, qty: 10 }] })
  await reserve(prodW.id, matW, 6)
  await issue(prodW.id, matW, 4, `${RUN}-W-avg-first-0001`)
  const wipW1 = (await wipRows(prodW.id))[0]
  assert(wipW1.quantityMicros === 4n * M && wipW1.valueKopecks === 400_000n, 'first transfer before receipt uses average 100,000 per unit')
  const receiptW = `${RUN}-W-AVG-receipt-0001`
  await root.$transaction(tx => warehouse.applyTransaction(matW.stockId, { type: 'in', quantity: 4, notes: 'WIP03 average cost change receipt' }, tx as any, undefined, undefined, undefined, {
    actorId: actor.id, idempotencyKey: receiptW, valuation: { valueKopecks: 800_000n, businessDate: now },
  }))
  await issue(prodW.id, matW, 2, `${RUN}-W-avg-second-0001`)
  const wipW2 = (await wipRows(prodW.id)).find(row => row.warehouseTransactionId !== wipW1.warehouseTransactionId)!
  const valW = await valuation(matW.stockId)
  assert(wipW2.quantityMicros === 2n * M && wipW2.valueKopecks === 280_000n, 'second transfer after valuation receipt uses new actual average 140,000 per unit')
  assert((await wipRows(prodW.id)).reduce((s, r) => s + r.valueKopecks, 0n) === 680_000n && valW.quantityMicros === 8n * M && valW.valueKopecks === 1_120_000n, 'changed-average transfers preserve exact WIP and inventory totals')
  console.log('WIP03_WEIGHTED_AVERAGE_CHANGE_BETWEEN_TRANSFERS_PASS')

  const replayA = await issue(prodA.id, matA, 3, keyA1)
  assert(replayA.transaction.id === trA1.id && (await wipRows(prodA.id)).length === 2, 'same-key replay returns prior transaction and adds no WIP')
  const directReplay = await root.$transaction(tx => postWorkshopWipIssue(tx as any, { warehouseTransactionId: trA1.id, inventoryValuationLedgerId: ledgerA1.id, actorId: actor.id }))
  assert(directReplay.replayed === true && (await wipRows(prodA.id)).length === 2, 'direct WIP post replay is idempotent')
  console.log('WIP09_IDENTICAL_REPLAY_ONE_WIP_PASS')

  const beforeChanged = { wip: rowsA2, val: valA2 }
  let changedErr = ''
  try { await issue(prodA.id, matA, 1, keyA1) } catch (error) { changedErr = errText(error) }
  assert(changedErr.length > 0, 'changed payload under same warehouse key is rejected')
  const valA3 = await valuation(matA.stockId)
  assert((await wipRows(prodA.id)).length === 2 && valA3.quantityMicros === beforeChanged.val.quantityMicros && valA3.valueKopecks === beforeChanged.val.valueKopecks, 'changed replay leaves stock/WIP unchanged')
  console.log('WIP09_CHANGED_PAYLOAD_REJECTED_EXTRA_PASS')

  // WIP-11: a failure while writing WIP rolls back stock, reservation release, valuation and command.
  const matF = await addMaterial('f', 3, 3, 300_000)
  const prodF = await addProduction('f', { allocations: [{ part: matF, qty: 3 }] })
  const resF = await reserve(prodF.id, matF, 2)
  const failFn = `tmp_b3_fail_wip_${RUN.replace(/[^A-Za-z0-9_]/g, '_')}`.slice(0, 50)
  const prodFLiteral = prodF.id.replaceAll("'", "''")
  await root.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION "${failFn}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."productionId" = '${prodFLiteral}' THEN RAISE EXCEPTION 'FIN_B3_TEST_WIP_WRITE_FAILURE'; END IF; RETURN NEW; END; $$`)
  await root.$executeRawUnsafe(`CREATE TRIGGER "${failFn}_trg" BEFORE INSERT ON "WorkshopWipMovement" FOR EACH ROW EXECUTE FUNCTION "${failFn}"()`)
  const keyF = `${RUN}-F-wip-write-fail-0001`
  let failWipErr = ''
  try { await issue(prodF.id, matF, 1, keyF) } catch (error) { failWipErr = errText(error) }
  await root.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${failFn}_trg" ON "WorkshopWipMovement"`)
  await root.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${failFn}"()`)
  assert(failWipErr.includes('FIN_B3_TEST_WIP_WRITE_FAILURE'), 'injected WIP insert failure reaches the caller')
  const stockF = await root.warehouseItem.findUniqueOrThrow({ where: { id: matF.stockId } })
  const reservationF = await root.warehouseReservation.findUniqueOrThrow({ where: { id: resF } })
  const valF = await valuation(matF.stockId)
  assert(stockF.quantity === 3 && stockF.reservedQty === 2 && stockF.availableQty === 1 && reservationF.remaining === 2, 'WIP write failure rolls back stock and consumed reservation')
  assert(valF.quantityMicros === 3n * M && valF.valueKopecks === 300_000n && valF.ledgerRows.length === 1, 'WIP write failure rolls back ISSUE valuation and ledger')
  assert(await root.warehouseTransaction.count({ where: { productionId: prodF.id, type: { in: ['out', 'release'] } } }) === 0, 'WIP write failure leaves no release/out transaction')
  assert(await root.workshopWipMovement.count({ where: { productionId: prodF.id } }) === 0 && await root.financialCommand.count({ where: { idempotencyKey: `inventory-valuation:ISSUE:${keyF}` } }) === 0, 'WIP write failure leaves no WIP row or valuation command')
  assert(await root.warehouseOperationIdempotency.count({ where: { actorId: actor.id, idempotencyKey: keyF } }) === 0, 'WIP write failure rolls back warehouse idempotency claim')
  console.log('WIP11_WIP_WRITE_FAILURE_FULL_ROLLBACK_PASS')

  // WIP-05: independent reserve -> release and generic out without productionId do not create WIP.
  const matB = await addMaterial('b', 10, 10, 500_000)
  const prodB = await addProduction('b', { allocations: [{ part: matB, qty: 10 }] })
  const resB = await reserve(prodB.id, matB, 2)
  const wipBeforeRelease = await root.workshopWipMovement.count()
  const valBeforeRelease = await valuation(matB.stockId)
  await root.$transaction(async tx => {
    await warehouse.applyTransaction(matB.stockId, { type: 'release', quantity: 2, bomItemId: matB.partId, reservationId: resB, notes: 'explicit release test' }, tx as any)
  })
  assert(await root.workshopWipMovement.count() === wipBeforeRelease, 'reserve/release rows create no WIP')
  assert((await root.warehouseReservation.findUniqueOrThrow({ where: { id: resB } })).remaining === 0, 'released reservation is consumed')
  assert((await valuation(matB.stockId)).quantityMicros === valBeforeRelease.quantityMicros && (await valuation(matB.stockId)).valueKopecks === valBeforeRelease.valueKopecks, 'release changes no valuation')
  const genericKey = `${RUN}-B-generic-out-0001`
  await root.$transaction(async tx => {
    await warehouse.applyTransaction(matB.stockId, { type: 'out', quantity: 1, bomItemId: matB.partId, notes: 'generic project out without production' }, tx as any, undefined, undefined, undefined, {
      actorId: actor.id, idempotencyKey: genericKey,
      authorizeObject: async authTx => {
        const part = await authTx.bOMItem.findUnique({ where: { id: matB.partId }, select: { bomId: true, BOM: { select: { projectId: true } } } })
        if (!part) throw new ConflictError('Строка спецификации не найдена.')
        await lockBomRows(authTx, part.bomId)
        await lockProjectRow(authTx, part.BOM.projectId)
      },
    })
  })
  assert(await root.workshopWipMovement.count() === wipBeforeRelease, 'generic out without productionId creates no WIP')
  assert((await valuation(matB.stockId)).ledgerRows.some(r => r.kind === 'ISSUE'), 'generic out still has its inventory ISSUE ledger')
  console.log('WIP05_RESERVE_RELEASE_NO_WIP_PASS')
  console.log('WIP06_GENERIC_OUT_WITHOUT_PRODUCTION_NO_WIP_PASS')

  // WIP-06: fractional moving-average and full depletion, plus zero-cost stock.
  const matC = await addMaterial('c', 3, 3, 100)
  const prodC = await addProduction('c', { allocations: [{ part: matC, qty: 3 }] })
  await reserve(prodC.id, matC, 3)
  const expectedC = [33n, 34n, 33n]
  for (let i = 0; i < 3; i++) await issue(prodC.id, matC, 1, `${RUN}-C-fractional-000${i + 1}`)
  const rowsC = await wipRows(prodC.id)
  assert(rowsC.length === 3 && rowsC.every((r, i) => r.quantityMicros === M && r.valueKopecks === expectedC[i]), 'fractional issues move WIP values 33,34,33 kopecks')
  assert(rowsC.reduce((s, r) => s + r.valueKopecks, 0n) === 100n, 'full depletion WIP residual sums exactly to opening value')
  const valC = await valuation(matC.stockId)
  assert(valC.quantityMicros === 0n && valC.valueKopecks === 0n && valC.ledgerRows.at(-1)?.kind === 'ISSUE', 'full depletion leaves zero inventory qty/value')
  const matD = await addMaterial('d', 2, 2, 0)
  const prodD = await addProduction('d', { allocations: [{ part: matD, qty: 2 }] })
  await reserve(prodD.id, matD, 1)
  await issue(prodD.id, matD, 1, `${RUN}-D-zero-cost-0001`)
  const rowD = (await wipRows(prodD.id))[0]
  assert(rowD && rowD.quantityMicros === M && rowD.valueKopecks === 0n, 'zero-cost valued issue transfers quantity with zero value')
  console.log('WIP04_FULL_DEPLETION_RESIDUAL_PASS')
  console.log('WIP18_ZERO_COST_TRANSFER_INCREASES_QUANTITY_PASS')

  // WIP-09: insufficient own stock/reserve fails atomically without WIP.
  const matE = await addMaterial('e', 5, 1, 10_000)
  const prodE = await addProduction('e', { allocations: [{ part: matE, qty: 5 }] })
  await reserve(prodE.id, matE, 1)
  const wipBeforeFail = await root.workshopWipMovement.count(), valBeforeFail = await valuation(matE.stockId)
  let insufficientErr = ''
  try { await issue(prodE.id, matE, 2, `${RUN}-E-insufficient-0001`) } catch (error) { insufficientErr = errText(error) }
  assert(insufficientErr.length > 0, 'over-reserve/insufficient stock issue rejected')
  const wipAfterFail = await root.workshopWipMovement.count(), valAfterFail = await valuation(matE.stockId)
  assert(wipAfterFail === wipBeforeFail && valAfterFail.quantityMicros === valBeforeFail.quantityMicros && valAfterFail.valueKopecks === valBeforeFail.valueKopecks && (await root.warehouseItem.findUniqueOrThrow({ where: { id: matE.stockId } })).quantity === 1, 'failed issue leaves stock/valuation/WIP untouched')
  console.log('WIP01_INSUFFICIENT_STOCK_REJECT_ATOMIC_PASS')

  // WIP-15: shared stock across two productions allocates exact issue cost to each WIP.
  const matM = await addMaterial('m', 10, 10, 1_000_000)
  const prodM1 = await addProduction('m1', { allocations: [{ part: matM, qty: 3 }] })
  const prodM2 = await addProduction('m2', { allocations: [{ part: matM, qty: 3 }] })
  await reserve(prodM1.id, matM, 3); await reserve(prodM2.id, matM, 3)
  await issue(prodM1.id, matM, 2, `${RUN}-M-first-issue-0001`)
  await issue(prodM2.id, matM, 3, `${RUN}-M-second-issue-0001`)
  const wm1 = (await wipRows(prodM1.id))[0], wm2 = (await wipRows(prodM2.id))[0]
  const vm = await valuation(matM.stockId)
  assert(wm1.quantityMicros === 2n * M && wm1.valueKopecks === 200_000n, 'first production receives its exact issue cost 200,000')
  assert(wm2.quantityMicros === 3n * M && wm2.valueKopecks === 300_000n, 'second production receives its exact issue cost 300,000')
  assert(vm.quantityMicros === 5n * M && vm.valueKopecks === 500_000n && wm1.valueKopecks + wm2.valueKopecks === 500_000n, 'WIP total equals valuation decrease across productions')
  console.log('WIP02_MULTI_PRODUCTION_SHARED_STOCK_PASS')

  // WIP-10: concurrent same-key issue and concurrent different-key over-allocation are serialized.
  const matG = await addMaterial('g', 10, 10, 1_000_000)
  const prodG = await addProduction('g', { allocations: [{ part: matG, qty: 10 }] })
  await reserve(prodG.id, matG, 5)
  const sameKey = `${RUN}-G-concurrent-same-0001`
  const concSame = await Promise.allSettled([
    issue(prodG.id, matG, 2, sameKey),
    issue(prodG.id, matG, 2, sameKey),
  ])
  assert(concSame.every(x => x.status === 'fulfilled'), 'concurrent same-key production issue both settle fulfilled')
  const gRowsSame = await wipRows(prodG.id)
  assert(gRowsSame.length === 1 && gRowsSame[0].quantityMicros === 2n * M && gRowsSame[0].valueKopecks === 200_000n, 'concurrent same-key creates one WIP row / one cost')
  const sameIds = concSame.map(x => x.status === 'fulfilled' ? x.value.transaction.id : '')
  assert(sameIds[0] === sameIds[1], 'concurrent same-key returns the same warehouse transaction')
  const concDifferent = await Promise.allSettled([
    issue(prodG.id, matG, 3, `${RUN}-G-concurrent-diff-A001`),
    issue(prodG.id, matG, 3, `${RUN}-G-concurrent-diff-B001`),
  ])
  assert(concDifferent.filter(x => x.status === 'fulfilled').length === 1 && concDifferent.filter(x => x.status === 'rejected').length === 1, 'two concurrent 3-unit issues cannot both exceed the 5-unit reserve')
  const gRowsAfter = await wipRows(prodG.id)
  assert(gRowsAfter.length === 2 && gRowsAfter.reduce((s, r) => s + r.quantityMicros, 0n) === 5n * M, 'concurrency leaves exactly one additional WIP issue and 5-unit total')
  const valG = await valuation(matG.stockId)
  assert(valG.quantityMicros === 5n * M && gRowsAfter.reduce((s, r) => s + r.valueKopecks, 0n) === 500_000n, 'concurrent WIP and remaining valuation reconcile')
  console.log('WIP10_CONCURRENT_REPLAY_ONE_WIP_PASS')

  // WIP-11: append-only WIP journal rejects UPDATE/DELETE/TRUNCATE.
  const someWip = rowsA1[0]
  let wipUpdateErr = '', wipDeleteErr = '', wipTruncateErr = ''
  try { await root.workshopWipMovement.update({ where: { id: someWip.id }, data: { valueKopecks: 1n } }) } catch (error) { wipUpdateErr = errText(error) }
  try { await root.workshopWipMovement.delete({ where: { id: someWip.id } }) } catch (error) { wipDeleteErr = errText(error) }
  try { await root.$executeRawUnsafe('TRUNCATE TABLE "WorkshopWipMovement"') } catch (error) { wipTruncateErr = errText(error) }
  assert(wipUpdateErr.includes('FIN_WORKSHOP_WIP_MOVEMENT_IMMUTABLE') && wipDeleteErr.includes('FIN_WORKSHOP_WIP_MOVEMENT_IMMUTABLE') && wipTruncateErr.length > 0, 'WIP UPDATE/DELETE/TRUNCATE are rejected')
  assert(await root.workshopWipMovement.findUnique({ where: { id: someWip.id } }) !== null, 'rejected mutations leave the WIP row intact')
  console.log('WIP15_JOURNAL_UPDATE_DELETE_TRUNCATE_REJECT_PASS')

  // WIP-12: a forged or mismatched ISSUE/WIP source pairing is rejected by service and DB validation.
  const secondWipA = rowsA2[1]
  let forgedSourceErr = ''
  try {
    await root.$transaction(tx => postWorkshopWipIssue(tx as any, {
      warehouseTransactionId: trA1.id, inventoryValuationLedgerId: secondWipA.inventoryValuationLedgerId!, actorId: actor.id,
    }))
  } catch (error) { forgedSourceErr = errText(error) }
  assert(forgedSourceErr.includes('ISSUE того же складского движения'), 'service rejects a WIP source using another transaction ledger')
  const forgedId = `${RUN}-forged-wip-row`
  let forgedDbErr = ''
  try {
    await root.$executeRawUnsafe(`INSERT INTO "WorkshopWipMovement" ("id","kind","warehouseTransactionId","inventoryValuationLedgerId","warehouseItemId","productionId","projectId","bomItemId","quantityMicros","valueKopecks","businessDate","periodKey","createdBy") VALUES ('${forgedId}','ISSUE_TO_WORKSHOP','${trA1.id}','${ledgerA1.id}','${matA.stockId}','${prodA.id}','${projectId}','${matA.partId}',${3n * M},1,'${ledgerA1.businessDate.toISOString().slice(0, 10)}','${ledgerA1.periodKey}','${actor.id}')`)
  } catch (error) { forgedDbErr = errText(error) }
  assert(forgedDbErr.includes('FIN_WORKSHOP_WIP_VALUE_MISMATCH'), 'DB validation rejects WIP with forged value vs ISSUE ledger')
  assert(await root.workshopWipMovement.findUnique({ where: { id: forgedId } }) === null, 'forged WIP row is not persisted')
  console.log('WIP12_FORGED_ISSUE_LEDGER_MISMATCH_REJECT_PASS')

  // WIP-13/14: invalid production states and uninitialized valuation fail closed with no WIP.
  const matNeg = await addMaterial('neg', 10, 10, 100_000)
  const wipNegBefore = await root.workshopWipMovement.count(), valNegBefore = await valuation(matNeg.stockId)
  const invalidCases: Array<[string, { status: string; materialMode: string; materialsReceivedAt: Date | null }, string]> = [
    ['partner', { status: 'active', materialMode: 'partner_materials', materialsReceivedAt: now }, 'не готов'],
    ['planning', { status: 'planning', materialMode: 'our_materials', materialsReceivedAt: now }, 'не готов'],
    ['notreceived', { status: 'active', materialMode: 'our_materials', materialsReceivedAt: null }, 'не готов'],
    ['noalloc', { status: 'active', materialMode: 'our_materials', materialsReceivedAt: now }, 'распределен'],
  ]
  for (const [tag, props, expected] of invalidCases) {
    const p = await addProduction(`neg-${tag}`, props)
    const key = `${RUN}-NEG-${tag}-issue-0001`
    let e = ''
    try { await issue(p.id, matNeg, 1, key) } catch (error) { e = errText(error) }
    assert(e.includes(expected), `invalid production case ${tag} rejected with ${expected} (${e})`)
    assert(await root.warehouseTransaction.count({ where: { id: `warehouse:${createHash('sha256').update(`${actor.id}:${key}`).digest('hex').slice(0, 40)}` } }) === 0, `invalid case ${tag} creates no warehouse out`)
  }
  assert(await root.workshopWipMovement.count() === wipNegBefore && (await valuation(matNeg.stockId)).valueKopecks === valNegBefore.valueKopecks, 'invalid production cases create no WIP or valuation movement')
  console.log('WIP07_PARTNER_MATERIALS_AND_INVALID_PRODUCTION_NO_WIP_PASS')

  const matU = await addMaterial('uninit', 5, 5, 0, false)
  const prodU = await addProduction('uninit', { allocations: [{ part: matU, qty: 2 }] })
  await reserve(prodU.id, matU, 2)
  const stockUBefore = await root.warehouseItem.findUniqueOrThrow({ where: { id: matU.stockId } })
  const wipUBefore = await root.workshopWipMovement.count()
  let uninitErr = ''
  try { await issue(prodU.id, matU, 1, `${RUN}-UNINIT-issue-0001`) } catch (error) { uninitErr = errText(error) }
  assert(uninitErr.includes('активируйте стоимостной учёт'), 'uninitialized valuation production issue is rejected fail-closed')
  const stockUAfter = await root.warehouseItem.findUniqueOrThrow({ where: { id: matU.stockId } })
  assert(stockUAfter.quantity === stockUBefore.quantity && stockUAfter.reservedQty === stockUBefore.reservedQty && await root.inventoryValuation.findUnique({ where: { warehouseItemId: matU.stockId } }) === null && await root.workshopWipMovement.count() === wipUBefore, 'uninitialized rejection leaves stock/valuation/WIP unchanged')
  console.log('WIP08_UNINITIALIZED_VALUATION_FAIL_CLOSED_PASS')

  // WIP-13: a valued production ISSUE cannot commit without its mandatory WIP row (deferred DB check).
  const matJ = await addMaterial('j', 2, 2, 200_000)
  const prodJ = await addProduction('j', { allocations: [{ part: matJ, qty: 2 }] })
  const noWipTrId = `${RUN}-J-no-wip-transaction`
  const noWipEntry = `${RUN}-J-no-wip-entry`
  let noWipCommitErr = ''
  try {
    await root.$transaction(async tx => {
      await tx.warehouseItem.update({ where: { id: matJ.stockId }, data: { quantity: 1, availableQty: 1, updatedAt: now } })
      const pre = await preclaimInventoryMovement(tx as any, { kind: 'ISSUE', warehouseItemId: matJ.stockId, warehouseTransactionId: noWipTrId, actorId: actor.id, entryKey: noWipEntry, businessDate: now })
      await tx.warehouseTransaction.create({ data: { id: noWipTrId, warehouseItemId: matJ.stockId, bomItemId: matJ.partId, projectId, productionId: prodJ.id, type: 'out', quantity: 1, unitCost: 999, notes: 'deliberate ISSUE without WIP' } })
      await postInventoryIssue(tx as any, { warehouseItemId: matJ.stockId, warehouseTransactionId: noWipTrId, actorId: actor.id, entryKey: noWipEntry, businessDate: now, preclaim: pre })
      // deliberately no postWorkshopWipIssue: COMMIT must be rejected by the deferred WIP trigger.
    })
  } catch (error) { noWipCommitErr = errText(error) }
  assert(noWipCommitErr.includes('FIN_WORKSHOP_WIP_REQUIRED'), `ISSUE without WIP fails at COMMIT (${noWipCommitErr})`)
  const stockJ = await root.warehouseItem.findUniqueOrThrow({ where: { id: matJ.stockId } })
  const valJ = await valuation(matJ.stockId)
  assert(stockJ.quantity === 2 && valJ.quantityMicros === 2n * M && valJ.valueKopecks === 200_000n && valJ.ledgerRows.length === 1, 'deferred WIP failure rolls back physical stock and valuation')
  assert(await root.warehouseTransaction.findUnique({ where: { id: noWipTrId } }) === null && await root.workshopWipMovement.count({ where: { productionId: prodJ.id } }) === 0, 'deferred WIP failure leaves no out transaction or WIP row')
  assert(await root.financialCommand.count({ where: { idempotencyKey: `inventory-valuation:ISSUE:${noWipEntry}` } }) === 0, 'deferred WIP failure rolls back ISSUE command')
  console.log('WIP13_ISSUE_WITHOUT_REQUIRED_WIP_COMMIT_REJECTED_PASS')

  // WIP-21: two transfers in one transaction commit together with exact totals.
  const matI = await addMaterial('i', 2, 2, 200_000)
  const prodI = await addProduction('i', { allocations: [{ part: matI, qty: 2 }] })
  await reserve(prodI.id, matI, 2)
  await root.$transaction(async tx => {
    await issueInTx(tx, prodI.id, matI, 1, `${RUN}-I-two-in-one-tx-0001`)
    await issueInTx(tx, prodI.id, matI, 1, `${RUN}-I-two-in-one-tx-0002`)
  }, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 })
  const rowsI = await wipRows(prodI.id)
  assert(rowsI.length === 2 && rowsI.every(row => row.quantityMicros === M && row.valueKopecks === 100_000n), 'two transfers in one transaction each create exact WIP row')
  const valI = await valuation(matI.stockId)
  assert(valI.quantityMicros === 0n && valI.valueKopecks === 0n && rowsI.reduce((s, r) => s + r.valueKopecks, 0n) === 200_000n, 'two-in-one-tx WIP and depleted inventory reconcile exactly')
  console.log('WIP21_TWO_TRANSFERS_ONE_TRANSACTION_PASS')

  // WIP-18: completing a production stage alone never writes off or changes WIP.
  const stageId = randomUUID()
  await root.$transaction(async tx => {
    await productionContext(tx as any, actor.id, 'stage-add')
    await tx.productionStage.create({ data: { id: stageId, productionId: prodA.id, code: 'CUSTOM_WIP_STAGE', name: 'WIP stage', order: 99, status: 'pending', updatedAt: now } })
  })
  const wipBeforeStage = await getProductionWipBalance(root as any, prodA.id)
  await root.$transaction(async tx => {
    await productionContext(tx as any, actor.id, 'stage-update')
    await tx.productionStage.update({ where: { id: stageId }, data: { status: 'completed', completedAt: now, updatedAt: now } })
  })
  const wipAfterStage = await getProductionWipBalance(root as any, prodA.id)
  assert(wipAfterStage.quantityMicros === wipBeforeStage.quantityMicros && wipAfterStage.valueKopecks === wipBeforeStage.valueKopecks && (await wipRows(prodA.id)).length === 2, 'stage completion alone does not write off WIP')
  console.log('EXTRA_STAGE_COMPLETION_DOES_NOT_WRITE_OFF_WIP_PASS')

  // WIP-12: closed period rolls back ISSUE and WIP, then reopen retry succeeds.
  const matH = await addMaterial('h', 2, 2, 200_000)
  const prodH = await addProduction('h', { allocations: [{ part: matH, qty: 2 }] })
  await reserve(prodH.id, matH, 1)
  const periodBefore = vladivostokBusinessPeriod(now).periodKey
  const closed = await periodCloses.close({ period: periodBefore, note: 'FIN-B3 WIP closed-period verification' }, actor.id)
  const valHBefore = await valuation(matH.stockId), wipHBefore = await root.workshopWipMovement.count()
  let closedPeriodErr = ''
  try { await issue(prodH.id, matH, 1, `${RUN}-H-closed-period-0001`) } catch (error) { closedPeriodErr = errText(error) }
  assert(closedPeriodErr.length > 0, 'closed period rejects valued production issue')
  const valHClosed = await valuation(matH.stockId)
  assert(valHClosed.quantityMicros === valHBefore.quantityMicros && valHClosed.valueKopecks === valHBefore.valueKopecks && valHClosed.ledgerRows.length === valHBefore.ledgerRows.length && await root.workshopWipMovement.count() === wipHBefore, 'closed period leaves valuation/WIP unchanged')
  await periodCloses.reopen(closed.period.id, { reason: 'FIN-B3 retry after closed-period rollback' }, actor.id)
  await issue(prodH.id, matH, 1, `${RUN}-H-closed-period-0001`)
  const rowH = (await wipRows(prodH.id))[0]
  assert(rowH?.quantityMicros === M && rowH.valueKopecks === 100_000n, 'reopened period posts WIP once at actual cost')
  console.log('WIP14_CLOSED_PERIOD_ROLLBACK_AND_REOPEN_PASS')

  // WIP-20: B3 transfer-to-WIP creates no project CostEvent, CostRecognition or COGS.
  assert(await root.costEvent.count({ where: { projectId } }) === 0 && await root.costRecognition.count({ where: { projectId } }) === 0, 'B3 creates no CostEvent/CostRecognition/COGS')
  console.log('WIP20_NO_COSTEVENT_OR_COGS_PASS')

  // Extra invariant: every valued production out has exactly one equal WIP row (no orphan rows).
  const productionOuts = await root.warehouseTransaction.findMany({ where: { type: 'out', productionId: { not: null } }, select: { id: true } })
  let totalIssueQty = 0n, totalIssueValue = 0n, totalWipQty = 0n, totalWipValue = 0n
  for (const out of productionOuts) {
    const ledger = await root.inventoryValuationLedger.findUnique({ where: { warehouseTransactionId: out.id }, select: { kind: true, quantityDeltaMicros: true, valueDeltaKopecks: true } })
    assert(ledger?.kind === 'ISSUE', `every production out ${out.id} has an ISSUE ledger`)
    const wip = await root.workshopWipMovement.findUnique({ where: { warehouseTransactionId: out.id } })
    assert(wip && wip.quantityMicros === -ledger.quantityDeltaMicros && wip.valueKopecks === -ledger.valueDeltaKopecks, `every production out ${out.id} has one equal WIP row`)
    totalIssueQty += -ledger.quantityDeltaMicros; totalIssueValue += -ledger.valueDeltaKopecks
    totalWipQty += wip.quantityMicros; totalWipValue += wip.valueKopecks
  }
  const allWip = await root.workshopWipMovement.findMany({ select: { warehouseTransactionId: true } })
  assert(allWip.length === productionOuts.length && totalIssueQty === totalWipQty && totalIssueValue === totalWipValue, 'global WIP total equals ISSUE ledger total and has no orphan rows')
  console.log('EXTRA_WIP_EQUALS_ISSUE_LEDGER_RECONCILIATION_PASS')

  // FIN-B.4.1 migration99: verify new DB shapes and negative integrity constraints without B4 service code.
  const b4opId = `${RUN}-b4-valid-consuming-op`, b4movId = `${RUN}-b4-valid-consuming-mov`
  await root.$transaction(async tx => {
    await tx.workshopWipOperation.create({ data: {
      id: b4opId, kind: 'CONSUMPTION', productionId: prodD.id, projectId, allocationId: null,
      actorId: actor.id, idempotencyKey: `${RUN}-b4-valid-consume-key`, requestHash: 'b4-valid-consume-hash',
      businessDate: rowD.businessDate, periodKey: rowD.periodKey,
    } })
    await tx.workshopWipMovement.create({ data: {
      id: b4movId, kind: 'CONSUMPTION', warehouseTransactionId: null, inventoryValuationLedgerId: null,
      operationId: b4opId, sourceIssueMovementId: rowD.id, costEventId: null,
      warehouseItemId: matD.stockId, productionId: prodD.id, projectId, bomItemId: matD.partId,
      quantityMicros: 400_000n, valueKopecks: 0n, businessDate: rowD.businessDate, periodKey: rowD.periodKey, createdBy: actor.id,
    } })
  })
  const zeroAfterConsume = await root.$transaction(tx => getProductionWipBalance(tx as any, prodD.id))
  assert(zeroAfterConsume.quantityMicros === 600_000n && zeroAfterConsume.valueKopecks === 0n, 'valid zero-cost CONSUMPTION reduces WIP quantity only')
  console.log('B401_VALID_ZERO_COST_CONSUMPTION_DB_SHAPE_PASS')

  async function attemptB4(tag: string, kind: any, opExtra: Record<string, unknown>, movExtra: Record<string, unknown>) {
    const opId = `${RUN}-b4-${tag}-op`
    let err = ''
    try {
      await root.$transaction(async tx => {
        await tx.workshopWipOperation.create({ data: {
          id: opId, kind, productionId: prodA.id, projectId, allocationId: null, actorId: actor.id,
          idempotencyKey: `${RUN}-b4-${tag}-key`, requestHash: `hash-${tag}`,
          businessDate: rowsA2[0].businessDate, periodKey: rowsA2[0].periodKey, ...opExtra,
        } as any })
        await tx.workshopWipMovement.create({ data: {
          id: `${RUN}-b4-${tag}-mov`, kind, warehouseTransactionId: null, inventoryValuationLedgerId: null,
          operationId: opId, sourceIssueMovementId: rowsA2[0].id, costEventId: null,
          warehouseItemId: matA.stockId, productionId: prodA.id, projectId, bomItemId: matA.partId,
          quantityMicros: M, valueKopecks: 0n, businessDate: rowsA2[0].businessDate, periodKey: rowsA2[0].periodKey,
          createdBy: actor.id, ...movExtra,
        } as any })
      })
    } catch (error) { err = errText(error) }
    return err
  }
  const b4overflow = await attemptB4('overflow', 'CONSUMPTION', {}, { quantityMicros: 4_000_000n })
  assert(b4overflow.includes('FIN_WORKSHOP_WIP_OVERFLOW'), 'overdraw source lot rejected')
  const b4wrongValue = await attemptB4('wrongvalue', 'CONSUMPTION', {}, { quantityMicros: M, valueKopecks: 0n })
  assert(b4wrongValue.includes('FIN_WORKSHOP_WIP_OUTFLOW_VALUE_MISMATCH'), 'arbitrary outflow value rejected')
  const b4wrongSource = await attemptB4('wrongsource', 'CONSUMPTION', {}, { sourceIssueMovementId: rowD.id })
  assert(b4wrongSource.includes('FIN_WORKSHOP_WIP_SOURCE_ISSUE_MISMATCH'), 'outflow from another production/item lot rejected')
  const b4kindMismatch = await attemptB4('kindmismatch', 'CONSUMPTION', {}, { kind: 'SCRAP' })
  assert(b4kindMismatch.includes('FIN_WORKSHOP_WIP_OPERATION_MISMATCH'), 'movement kind must match operation kind')
  const b4scrapNoApproval = await attemptB4('scrap-no-approval', 'SCRAP', {}, {})
  assert(b4scrapNoApproval.length > 0, 'SCRAP without reason/approvedBy rejected')
  const b4returnMissingLinks = await attemptB4('return-missing-links', 'RETURN_TO_WAREHOUSE', {}, {})
  assert(b4returnMissingLinks.length > 0, 'RETURN without warehouse IN and WIP_RETURN ledger rejected')
  let b4operationAloneErr = ''
  try {
    await root.$transaction(tx => tx.workshopWipOperation.create({ data: {
      id: `${RUN}-b4-no-movement-op`, kind: 'CONSUMPTION', productionId: prodA.id, projectId, actorId: actor.id,
      idempotencyKey: `${RUN}-b4-no-movement-key`, requestHash: 'no-movement', businessDate: rowsA2[0].businessDate, periodKey: rowsA2[0].periodKey,
    } }))
  } catch (error) { b4operationAloneErr = errText(error) }
  assert(b4operationAloneErr.includes('FIN_WORKSHOP_OPERATION_MOVEMENT_REQUIRED'), 'operation without movement rejected at COMMIT')
  let b4operationImmutableErr = ''
  try { await root.workshopWipOperation.update({ where: { id: b4opId }, data: { reason: 'rewrite attempt' } }) } catch (error) { b4operationImmutableErr = errText(error) }
  assert(b4operationImmutableErr.includes('FIN_WORKSHOP_WIP_OPERATION_IMMUTABLE'), 'operation UPDATE rejected')
  assert(await root.workshopWipMovement.findUnique({ where: { id: b4movId } }) !== null, 'valid B4 outflow row persists')
  console.log('B401_NEGATIVE_DB_INTEGRITY_CONSTRAINTS_PASS')

  // B4.1 P0-04: operation ↔ movement date/actor consistency.
  const b4wrongActor = await attemptB4('wrong-actor', 'CONSUMPTION', {}, { createdBy: `${RUN}-not-the-actor` })
  assert(b4wrongActor.includes('FIN_WORKSHOP_WIP_OPERATION_MISMATCH'), 'operation actor must equal movement createdBy')
  const priorDate = new Date(rowsA2[0].businessDate.getTime() - 24 * 60 * 60 * 1000)
  const b4wrongDate = await attemptB4('wrong-date', 'CONSUMPTION', {}, { businessDate: priorDate, periodKey: rowsA2[0].periodKey })
  assert(b4wrongDate.includes('FIN_WORKSHOP_WIP_OPERATION_MISMATCH'), 'operation businessDate must equal movement businessDate')
  console.log('B401_OPERATION_MOVEMENT_DATE_ACTOR_CONSISTENCY_PASS')

  // B4.1 P0-02: rounding counterexample Q=3 units, V=1 kopeck, consume 2 units -> v=1, remaining Q=1,V=0 allowed.
  const tiny = await addMaterial('tiny', 3, 3, 1)
  const tinyProd = await addProduction('tiny', { allocations: [{ part: tiny, qty: 3 }] })
  await reserve(tinyProd.id, tiny, 3)
  await issue(tinyProd.id, tiny, 3, `${RUN}-tiny-rounding-issue-0001`)
  const tinyWip = (await wipRows(tinyProd.id))[0]
  assert(tinyWip.quantityMicros === 3n * M && tinyWip.valueKopecks === 1n, 'tiny lot Q=3 units,V=1 kopeck exists')
  const roundCmd = `${RUN}-b4-round-command`, roundMov = `${RUN}-b4-round-movement`, roundEvent = `${RUN}-b4-round-event`
  await root.$transaction(async tx => {
    await tx.financialCommand.create({ data: {
      idempotencyKey: roundCmd, commandType: 'WORKSHOP_WIP_CONSUMPTION', actorId: actor.id, scopeKind: 'PROJECT', scopeId: projectId,
      projectId, requestHash: 'b4-rounding-test', updatedAt: now,
    } })
    await tx.workshopWipOperation.create({ data: {
      id: `${RUN}-b4-round-op`, kind: 'CONSUMPTION', productionId: tinyProd.id, projectId, allocationId: null, actorId: actor.id,
      idempotencyKey: `${RUN}-b4-round-key`, requestHash: 'b4-rounding-test', businessDate: tinyWip.businessDate, periodKey: tinyWip.periodKey,
    } })
    await tx.costEvent.create({ data: {
      id: roundEvent, projectId, allocationId: null, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: roundMov,
      sourceRevision: 1, amountKopecks: 1n, entryType: 'ORIGINAL', occurredAt: now, businessDate: tinyWip.businessDate,
      periodKey: tinyWip.periodKey, commandKey: roundCmd, entryKey: `${RUN}-b4-round-entry`,
    } })
    await tx.workshopWipMovement.create({ data: {
      id: roundMov, kind: 'CONSUMPTION', warehouseTransactionId: null, inventoryValuationLedgerId: null, operationId: `${RUN}-b4-round-op`,
      sourceIssueMovementId: tinyWip.id, costEventId: roundEvent, warehouseItemId: tiny.stockId, productionId: tinyProd.id, projectId,
      bomItemId: tiny.partId, quantityMicros: 2n * M, valueKopecks: 1n, businessDate: tinyWip.businessDate, periodKey: tinyWip.periodKey, createdBy: actor.id,
    } })
    await tx.financialCommand.update({ where: { idempotencyKey: roundCmd }, data: {
      status: 'POSTED', completedAt: now, resultKind: 'COST_RECOGNITION', resultId: roundEvent,
      resultJson: { costEventId: roundEvent, costRecognitionIds: [] },
    } })
  })
  const tinyLotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: tinyWip.id } })
  assert(tinyLotAfter.remainingQuantityMicros === M && tinyLotAfter.remainingValueKopecks === 0n, 'approved half-up rounding leaves Q=1,V=0 without rejection')
  console.log('B401_ROUNDING_3_UNITS_1_KOPECK_COUNTEREXAMPLE_PASS')

  // B4.1 P0-01/02: two concurrent 70-unit outflows from a 100-unit zero-cost lot; only one may succeed.
  async function newHundredLot(tag: string) {
    const mat = await addMaterial(tag, 100, 100, 0)
    const prod = await addProduction(tag, { allocations: [{ part: mat, qty: 100 }] })
    await reserve(prod.id, mat, 100)
    await issue(prod.id, mat, 100, `${RUN}-${tag}-issue-100-0001`)
    const lot = (await wipRows(prod.id))[0]
    assert(lot.quantityMicros === 100n * M && lot.valueKopecks === 0n, `${tag}: 100-unit zero-cost lot exists`)
    return { mat, prod, lot }
  }
  async function concurrentSeventy(tag: string, isoLevel: 'ReadCommitted' | 'RepeatableRead') {
    const { mat, prod, lot } = await newHundredLot(tag)
    const run = (suffix: string) => root.$transaction(async tx => {
      await tx.workshopWipOperation.create({ data: {
        id: `${RUN}-${tag}-${suffix}-op`, kind: 'CONSUMPTION', productionId: prod.id, projectId, allocationId: null, actorId: actor.id,
        idempotencyKey: `${RUN}-${tag}-${suffix}-key`, requestHash: `hash-${tag}-${suffix}`, businessDate: lot.businessDate, periodKey: lot.periodKey,
      } })
      await tx.workshopWipMovement.create({ data: {
        id: `${RUN}-${tag}-${suffix}-mov`, kind: 'CONSUMPTION', warehouseTransactionId: null, inventoryValuationLedgerId: null,
        operationId: `${RUN}-${tag}-${suffix}-op`, sourceIssueMovementId: lot.id, costEventId: null, warehouseItemId: mat.stockId,
        productionId: prod.id, projectId, bomItemId: mat.partId, quantityMicros: 70n * M, valueKopecks: 0n,
        businessDate: lot.businessDate, periodKey: lot.periodKey, createdBy: actor.id,
      } })
    }, { isolationLevel: isoLevel as any, timeout: 20000, maxWait: 10000 })
    const settled = await Promise.allSettled([run('a'), run('b')])
    const lotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: lot.id } })
    if (isoLevel === 'RepeatableRead') {
      const rejected = settled.filter(x => x.status === 'rejected') as PromiseRejectedResult[]
      assert(rejected.length === 2 && rejected.every(x => errText(x.reason).includes('READ COMMITTED')), `${tag}: accepted financial guard rejects REPEATABLE READ mutations`)
      assert(lotAfter.remainingQuantityMicros === 100n * M, `${tag}: rejected RR operations leave lot at 100 units`)
      console.log(`${tag}: both rejected by accepted READ COMMITTED-only financial guard; remaining 100 units`)
    } else {
      assert(settled.filter(x => x.status === 'fulfilled').length === 1 && settled.filter(x => x.status === 'rejected').length === 1, `${tag}: exactly one 70/100 concurrent outflow succeeds`)
      assert(lotAfter.remainingQuantityMicros === 30n * M, `${tag}: remaining lot quantity is 30 units`)
      console.log(`${tag}: one fulfilled / one rejected; remaining 30 units`)
    }
  }
  await concurrentSeventy('b4-conc-rc', 'ReadCommitted')
  console.log('B401_CONCURRENT_EXHAUSTION_READ_COMMITTED_PASS')
  await concurrentSeventy('b4-conc-rr', 'RepeatableRead')
  console.log('B401_CONCURRENT_EXHAUSTION_REPEATABLE_READ_PASS')

  // DB99-04: RETURN physical WarehouseTransaction quantity must equal WIP/ledger quantity.
  const retOpId = `${RUN}-b4-retqty-op`, retWtId = `${RUN}-b4-retqty-wt`, retLedgerId = `${RUN}-b4-retqty-ledger`
  const valDNow = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: matD.stockId } })
  let returnQtyErr = ''
  try {
    await root.$transaction(async tx => {
      await tx.workshopWipOperation.create({ data: {
        id: retOpId, kind: 'RETURN_TO_WAREHOUSE', productionId: prodD.id, projectId, actorId: actor.id,
        idempotencyKey: `${RUN}-b4-retqty-key`, requestHash: 'retqty', businessDate: rowD.businessDate, periodKey: rowD.periodKey,
      } })
      await tx.warehouseTransaction.create({ data: {
        id: retWtId, warehouseItemId: matD.stockId, bomItemId: matD.partId, projectId, type: 'in', quantity: 1, notes: 'return qty mismatch test', createdAt: now,
      } })
      await tx.inventoryValuationLedger.create({ data: {
        id: retLedgerId, valuationId: valDNow.id, warehouseTransactionId: retWtId, kind: 'WIP_RETURN',
        quantityDeltaMicros: 100_000n, valueDeltaKopecks: 0n, quantityAfterMicros: valDNow.quantityMicros + 100_000n,
        valueAfterKopecks: valDNow.valueKopecks, sequence: 999, commandKey: ledgerA1.commandKey, entryKey: `${RUN}-b4-retqty-entry`,
        businessDate: rowD.businessDate, periodKey: rowD.periodKey,
      } })
      await tx.workshopWipMovement.create({ data: {
        id: `${RUN}-b4-retqty-mov`, kind: 'RETURN_TO_WAREHOUSE', warehouseTransactionId: retWtId, inventoryValuationLedgerId: retLedgerId,
        operationId: retOpId, sourceIssueMovementId: rowD.id, costEventId: null, warehouseItemId: matD.stockId,
        productionId: prodD.id, projectId, bomItemId: matD.partId, quantityMicros: 100_000n, valueKopecks: 0n,
        businessDate: rowD.businessDate, periodKey: rowD.periodKey, createdBy: actor.id,
      } })
    })
  } catch (error) { returnQtyErr = errText(error) }
  assert(returnQtyErr.includes('FIN_WORKSHOP_WIP_RETURN_QUANTITY_MISMATCH'), `return physical quantity mismatch rejected (${returnQtyErr})`)
  assert(await root.workshopWipMovement.findUnique({ where: { id: `${RUN}-b4-retqty-mov` } }) === null, 'mismatched return movement rolled back')
  console.log('DB9904_RETURN_PHYSICAL_QUANTITY_MISMATCH_REJECTED_PASS')

  // DB99-06: CostEvent for automatic material source must point to the exact movement id.
  const tiny2 = await addMaterial('tiny2', 1, 1, 1)
  const tiny2Prod = await addProduction('tiny2', { allocations: [{ part: tiny2, qty: 1 }] })
  await reserve(tiny2Prod.id, tiny2, 1)
  await issue(tiny2Prod.id, tiny2, 1, `${RUN}-tiny2-issue-0001`)
  const tiny2Wip = (await wipRows(tiny2Prod.id))[0]
  const fakeCmd = `${RUN}-b4-fakesource-cmd`, fakeEvent = `${RUN}-b4-fakesource-event`, fakeMov = `${RUN}-b4-fakesource-mov`
  let sourceSubErr = ''
  try {
    await root.$transaction(async tx => {
      await tx.financialCommand.create({ data: {
        idempotencyKey: fakeCmd, commandType: 'WORKSHOP_WIP_CONSUMPTION', actorId: actor.id, scopeKind: 'PROJECT', scopeId: projectId,
        projectId, requestHash: 'fake-source', updatedAt: now,
      } })
      await tx.workshopWipOperation.create({ data: {
        id: `${RUN}-b4-fakesource-op`, kind: 'CONSUMPTION', productionId: tiny2Prod.id, projectId, actorId: actor.id,
        idempotencyKey: `${RUN}-b4-fakesource-key`, requestHash: 'fake-source', businessDate: tiny2Wip.businessDate, periodKey: tiny2Wip.periodKey,
      } })
      await tx.costEvent.create({ data: {
        id: fakeEvent, projectId, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 'wrong-movement-id',
        sourceRevision: 1, amountKopecks: 1n, entryType: 'ORIGINAL', occurredAt: now, businessDate: tiny2Wip.businessDate,
        periodKey: tiny2Wip.periodKey, commandKey: fakeCmd, entryKey: `${RUN}-b4-fakesource-entry`,
      } })
      await tx.workshopWipMovement.create({ data: {
        id: fakeMov, kind: 'CONSUMPTION', warehouseTransactionId: null, inventoryValuationLedgerId: null,
        operationId: `${RUN}-b4-fakesource-op`, sourceIssueMovementId: tiny2Wip.id, costEventId: fakeEvent,
        warehouseItemId: tiny2.stockId, productionId: tiny2Prod.id, projectId, bomItemId: tiny2.partId,
        quantityMicros: 500_000n, valueKopecks: 1n, businessDate: tiny2Wip.businessDate, periodKey: tiny2Wip.periodKey, createdBy: actor.id,
      } })
    })
  } catch (error) { sourceSubErr = errText(error) }
  assert(sourceSubErr.includes('FIN_WORKSHOP_WIP_COST_EVENT_MISMATCH'), `CostEvent source substitution rejected (${sourceSubErr})`)
  assert(await root.workshopWipMovement.findUnique({ where: { id: fakeMov } }) === null, 'substituted CostEvent transaction rolled back')
  console.log('DB9906_COSTEVENT_SOURCE_SUBSTITUTION_REJECTED_PASS')

  // B4.1 FINAL-01: multiple updates to one lot in a single tx reconcile against the final row.
  const finalLotFixture = await newHundredLot('b4-final01-lot')
  await root.$transaction(async tx => {
    for (const suffix of ['a', 'b']) {
      const opId = `${RUN}-b4-final01-${suffix}-op`
      await tx.workshopWipOperation.create({ data: {
        id: opId, kind: 'CONSUMPTION', productionId: finalLotFixture.prod.id, projectId, actorId: actor.id,
        idempotencyKey: `${RUN}-b4-final01-${suffix}-key`, requestHash: `final01-${suffix}`,
        businessDate: finalLotFixture.lot.businessDate, periodKey: finalLotFixture.lot.periodKey,
      } })
      await tx.workshopWipMovement.create({ data: {
        id: `${RUN}-b4-final01-${suffix}-mov`, kind: 'CONSUMPTION', warehouseTransactionId: null, inventoryValuationLedgerId: null,
        operationId: opId, sourceIssueMovementId: finalLotFixture.lot.id, costEventId: null,
        warehouseItemId: finalLotFixture.mat.stockId, productionId: finalLotFixture.prod.id, projectId, bomItemId: finalLotFixture.mat.partId,
        quantityMicros: 10n * M, valueKopecks: 0n, businessDate: finalLotFixture.lot.businessDate, periodKey: finalLotFixture.lot.periodKey, createdBy: actor.id,
      } })
    }
  })
  const finalLotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: finalLotFixture.lot.id } })
  assert(finalLotAfter.remainingQuantityMicros === 80n * M && finalLotAfter.remainingValueKopecks === 0n, 'two consumption movements in one tx update/reconcile lot to 80 units')
  console.log('B41_FINAL01_TWO_CONSUMPTIONS_ONE_LOT_ONE_TX_PASS')

  let finalLotUpdateErr = '', finalLotDeleteErr = '', finalLotTruncateErr = ''
  try { await root.workshopWipLot.update({ where: { sourceIssueMovementId: finalLotFixture.lot.id }, data: { remainingQuantityMicros: 70n * M } }) } catch (error) { finalLotUpdateErr = errText(error) }
  try { await root.workshopWipLot.delete({ where: { sourceIssueMovementId: finalLotFixture.lot.id } }) } catch (error) { finalLotDeleteErr = errText(error) }
  try { await root.$executeRawUnsafe('TRUNCATE TABLE "WorkshopWipLot"') } catch (error) { finalLotTruncateErr = errText(error) }
  assert(finalLotUpdateErr.includes('FIN_WORKSHOP_WIP_LOT_IMMUTABLE') && finalLotDeleteErr.includes('FIN_WORKSHOP_WIP_LOT_IMMUTABLE') && finalLotTruncateErr.includes('FIN_WORKSHOP_WIP_LOT_IMMUTABLE'), 'direct lot UPDATE/DELETE/TRUNCATE rejected')
  assert((await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: finalLotFixture.lot.id } })).remainingQuantityMicros === 80n * M, 'lot remains intact after rejected direct mutations')
  console.log('B41_FINAL01_LOT_DIRECT_UPDATE_DELETE_TRUNCATE_REJECTED_PASS')

  // B4.1 FINAL-01: create ISSUE and consume from that new lot in the same transaction.
  const sameTxMat = await addMaterial('b4-sametx', 100, 100, 0)
  const sameTxProd = await addProduction('b4-sametx', { allocations: [{ part: sameTxMat, qty: 100 }] })
  await reserve(sameTxProd.id, sameTxMat, 100)
  await root.$transaction(async tx => {
    const issued = await issueInTx(tx, sameTxProd.id, sameTxMat, 100, `${RUN}-b4-sametx-issue-0001`)
    const issuedWip = await tx.workshopWipMovement.findUniqueOrThrow({ where: { warehouseTransactionId: issued.transaction.id } })
    await tx.workshopWipOperation.create({ data: {
      id: `${RUN}-b4-sametx-op`, kind: 'CONSUMPTION', productionId: sameTxProd.id, projectId, actorId: actor.id,
      idempotencyKey: `${RUN}-b4-sametx-consume-key`, requestHash: 'sametx-consume',
      businessDate: issuedWip.businessDate, periodKey: issuedWip.periodKey,
    } })
    await tx.workshopWipMovement.create({ data: {
      id: `${RUN}-b4-sametx-mov`, kind: 'CONSUMPTION', warehouseTransactionId: null, inventoryValuationLedgerId: null,
      operationId: `${RUN}-b4-sametx-op`, sourceIssueMovementId: issuedWip.id, costEventId: null,
      warehouseItemId: sameTxMat.stockId, productionId: sameTxProd.id, projectId, bomItemId: sameTxMat.partId,
      quantityMicros: 10n * M, valueKopecks: 0n, businessDate: issuedWip.businessDate, periodKey: issuedWip.periodKey, createdBy: actor.id,
    } })
  }, { isolationLevel: 'ReadCommitted', timeout: 20000 })
  const sameTxLot = await root.workshopWipLot.findFirstOrThrow({ where: { sourceIssueMovement: { productionId: sameTxProd.id } } })
  assert(sameTxLot.remainingQuantityMicros === 90n * M && sameTxLot.remainingValueKopecks === 0n, 'ISSUE and CONSUMPTION in one transaction reconcile to 90 units')
  console.log('B41_FINAL01_ISSUE_AND_CONSUMPTION_ONE_TX_PASS')

  // B4.1 FINAL-01: consume then return from the same lot in one transaction; final lot/journals reconcile.
  const crLot = finalLotFixture.lot
  const crLedger = await root.inventoryValuationLedger.findUniqueOrThrow({ where: { id: crLot.inventoryValuationLedgerId! } })
  await root.$transaction(async tx => {
    const crVal = await tx.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: finalLotFixture.mat.stockId } })
    const wtId = `${RUN}-b4-cr-wt`, ledgerId = `${RUN}-b4-cr-ledger`
    await tx.workshopWipOperation.create({ data: {
      id: `${RUN}-b4-cr-consume-op`, kind: 'CONSUMPTION', productionId: finalLotFixture.prod.id, projectId, actorId: actor.id,
      idempotencyKey: `${RUN}-b4-cr-consume-key`, requestHash: 'cr-consume', businessDate: crLot.businessDate, periodKey: crLot.periodKey,
    } })
    await tx.workshopWipMovement.create({ data: {
      id: `${RUN}-b4-cr-consume-mov`, kind: 'CONSUMPTION', warehouseTransactionId: null, inventoryValuationLedgerId: null,
      operationId: `${RUN}-b4-cr-consume-op`, sourceIssueMovementId: crLot.id, costEventId: null,
      warehouseItemId: finalLotFixture.mat.stockId, productionId: finalLotFixture.prod.id, projectId, bomItemId: finalLotFixture.mat.partId,
      quantityMicros: 10n * M, valueKopecks: 0n, businessDate: crLot.businessDate, periodKey: crLot.periodKey, createdBy: actor.id,
    } })
    await tx.workshopWipOperation.create({ data: {
      id: `${RUN}-b4-cr-return-op`, kind: 'RETURN_TO_WAREHOUSE', productionId: finalLotFixture.prod.id, projectId, actorId: actor.id,
      idempotencyKey: `${RUN}-b4-cr-return-key`, requestHash: 'cr-return', businessDate: crLot.businessDate, periodKey: crLot.periodKey,
    } })
    await tx.warehouseTransaction.create({ data: {
      id: wtId, warehouseItemId: finalLotFixture.mat.stockId, bomItemId: finalLotFixture.mat.partId, projectId,
      type: 'in', quantity: 10, notes: 'B4 FINAL-01 consume+return same tx', createdAt: now,
    } })
    await tx.inventoryValuationLedger.create({ data: {
      id: ledgerId, valuationId: crVal.id, warehouseTransactionId: wtId, kind: 'WIP_RETURN',
      quantityDeltaMicros: 10n * M, valueDeltaKopecks: 0n, quantityAfterMicros: crVal.quantityMicros + 10n * M,
      valueAfterKopecks: crVal.valueKopecks, sequence: 999, commandKey: crLedger.commandKey, entryKey: `${RUN}-b4-cr-ledger-entry`,
      businessDate: crLot.businessDate, periodKey: crLot.periodKey,
    } })
    await tx.inventoryValuation.update({ where: { id: crVal.id }, data: { quantityMicros: crVal.quantityMicros + 10n * M, valueKopecks: crVal.valueKopecks } })
    await tx.warehouseItem.update({ where: { id: finalLotFixture.mat.stockId }, data: { quantity: 10, availableQty: 10, updatedAt: now } })
    await tx.workshopWipMovement.create({ data: {
      id: `${RUN}-b4-cr-return-mov`, kind: 'RETURN_TO_WAREHOUSE', warehouseTransactionId: wtId, inventoryValuationLedgerId: ledgerId,
      operationId: `${RUN}-b4-cr-return-op`, sourceIssueMovementId: crLot.id, costEventId: null,
      warehouseItemId: finalLotFixture.mat.stockId, productionId: finalLotFixture.prod.id, projectId, bomItemId: finalLotFixture.mat.partId,
      quantityMicros: 10n * M, valueKopecks: 0n, businessDate: crLot.businessDate, periodKey: crLot.periodKey, createdBy: actor.id,
    } })
  }, { isolationLevel: 'ReadCommitted', timeout: 20000 })
  const crLotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: crLot.id } })
  assert(crLotAfter.remainingQuantityMicros === 60n * M && crLotAfter.remainingValueKopecks === 0n, 'CONSUMPTION then RETURN in one transaction reconcile lot to 60 units')
  console.log('B41_FINAL01_CONSUMPTION_AND_RETURN_ONE_TX_PASS')

  const b43key = `${RUN}-b43-return-service-0001`
  const b43 = await returnWorkshopWipToWarehouse({ productionId: finalLotFixture.prod.id, sourceIssueMovementId: finalLotFixture.lot.id, quantityMicros: 10n * M, actorId: actor.id, idempotencyKey: b43key, businessDate: now, reason: 'B4.3 service return test' })
  const b43lot = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: finalLotFixture.lot.id } })
  const b43stock = await root.warehouseItem.findUniqueOrThrow({ where: { id: finalLotFixture.mat.stockId } })
  const b43val = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: finalLotFixture.mat.stockId } })
  const b43ledger = await root.inventoryValuationLedger.findUniqueOrThrow({ where: { id: b43.inventoryValuationLedgerId } })
  assert(!b43.replayed && b43.valueKopecks === 0n && b43lot.remainingQuantityMicros === 50n * M, 'B4.3 return reduces WIP lot to 50 units')
  assert(b43stock.quantity === 20 && b43val.quantityMicros === 20n * M && b43ledger.kind === 'WIP_RETURN' && b43ledger.quantityDeltaMicros === 10n * M, 'B4.3 return restores warehouse stock and WIP_RETURN valuation')
  const b43replay = await returnWorkshopWipToWarehouse({ productionId: finalLotFixture.prod.id, sourceIssueMovementId: finalLotFixture.lot.id, quantityMicros: 10n * M, actorId: actor.id, idempotencyKey: b43key, businessDate: now, reason: 'B4.3 service return test' })
  assert(b43replay.replayed && b43replay.movementId === b43.movementId && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: finalLotFixture.lot.id } })).remainingQuantityMicros === 50n * M, 'B4.3 replay returns original return without duplicate effect')
  console.log('B43_RETURN_SERVICE_AND_REPLAY_PASS')

  const b44key = `${RUN}-b44-consume-0001`
  const b44 = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: tiny2Prod.id, sourceIssueMovementId: tiny2Wip.id, quantityMicros: 500_000n, actorId: actor.id, idempotencyKey: b44key, businessDate: now })
  const b44lot = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: tiny2Wip.id } })
  const b44event = await root.costEvent.findUniqueOrThrow({ where: { id: b44.costEventId! }, include: { costRecognitions: true } })
  assert(!b44.replayed && b44.valueKopecks === 1n && b44lot.remainingQuantityMicros === 500_000n && b44lot.remainingValueKopecks === 0n, 'B4.4 consumption moves exact lot value and leaves rounded remainder')
  assert(b44event.sourceType === 'MATERIAL_CONSUMPTION' && b44event.sourceId === b44.movementId && b44event.amountKopecks === 1n
    && b44event.costRecognitions[0]?.location === 'WIP' && b44event.costRecognitions[0]?.amountKopecks === 1n && b44event.costRecognitions[0]?.allocationId === null, 'B4.4 unallocated consumption posts financial WIP, not COGS')
  const b44replay = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: tiny2Prod.id, sourceIssueMovementId: tiny2Wip.id, quantityMicros: 500_000n, actorId: actor.id, idempotencyKey: b44key, businessDate: now })
  assert(b44replay.replayed && b44replay.movementId === b44.movementId && b44replay.costEventId === b44.costEventId, 'B4.4 consumption replay returns original without duplicate cost')
  const b44scrap = await consumeWorkshopWip({ kind: 'SCRAP', productionId: finalLotFixture.prod.id, sourceIssueMovementId: finalLotFixture.lot.id, quantityMicros: 5n * M, actorId: actor.id, approvedBy: actor.id, reason: 'B4.4 scrap test', idempotencyKey: `${RUN}-b44-scrap-0001`, businessDate: now })
  assert(!b44scrap.replayed && b44scrap.valueKopecks === 0n && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: finalLotFixture.lot.id } })).remainingQuantityMicros === 45n * M, 'B4.4 zero-cost scrap reduces quantity without zero-amount CostEvent')
  console.log('B44_CONSUMPTION_WIP_AND_SCRAP_SERVICE_PASS')

  // B4 FINAL-07: default FIFO across two source lots in one operation.
  const fifoMat = await addMaterial('b4-fifo', 4, 4, 400_000)
  const fifoProd = await addProduction('b4-fifo', { allocations: [{ part: fifoMat, qty: 4 }] })
  await reserve(fifoProd.id, fifoMat, 4)
  await issue(fifoProd.id, fifoMat, 1, `${RUN}-b4-fifo-issue-0001`)
  await issue(fifoProd.id, fifoMat, 1, `${RUN}-b4-fifo-issue-0002`)
  const fifoKey = `${RUN}-b4-fifo-consume-0001`
  const fifoResult = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: fifoProd.id, warehouseItemId: fifoMat.stockId, quantityMicros: 1_500_000n, actorId: actor.id, idempotencyKey: fifoKey, businessDate: now })
  assert(fifoResult.movements.length === 2 && fifoResult.valueKopecks === 150_000n && fifoResult.movements[0].quantityMicros === M && fifoResult.movements[0].valueKopecks === 100_000n && fifoResult.movements[1].quantityMicros === 500_000n && fifoResult.movements[1].valueKopecks === 50_000n, 'B4.7 default FIFO consumes first lot fully then half of second at original costs')
  assert((fifoResult.movements as any[]).every(m => !!m.costEventId), 'B4.7 FIFO operation creates per-slice CostEvents')
  const fifoReplay = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: fifoProd.id, warehouseItemId: fifoMat.stockId, quantityMicros: 1_500_000n, actorId: actor.id, idempotencyKey: fifoKey, businessDate: now })
  assert(fifoReplay.replayed && fifoReplay.movements.length === 2 && fifoReplay.recognitionIds.length === 2 && fifoReplay.valueKopecks === 150_000n, 'B4.7 FIFO replay returns all movements and recognitions')
  assert(isDeepStrictEqual({ ...fifoResult, replayed: undefined }, { ...fifoReplay, replayed: undefined }), 'B4.REVIEW-02 consumption initial and replay responses are identical except replayed flag')
  console.log('B47_FIFO_MULTILOT_SERVICE_AND_REPLAY_PASS')

  const frMat = await addMaterial('b4-fifo-return', 4, 4, 400_000)
  const frProd = await addProduction('b4-fifo-return', { allocations: [{ part: frMat, qty: 4 }] })
  await reserve(frProd.id, frMat, 4)
  await issue(frProd.id, frMat, 1, `${RUN}-b4-fr-issue-0001`)
  await issue(frProd.id, frMat, 1, `${RUN}-b4-fr-issue-0002`)
  const frKey = `${RUN}-b4-fr-return-0001`
  const frResult = await returnWorkshopWipToWarehouse({ productionId: frProd.id, warehouseItemId: frMat.stockId, quantityMicros: 1_500_000n, actorId: actor.id, idempotencyKey: frKey, businessDate: now, reason: 'B4.7 FIFO return test' })
  assert((frResult.movements as any[]).length === 2 && frResult.valueKopecks === 150_000n && (frResult.movements as any[])[0].valueKopecks === 100_000n && (frResult.movements as any[])[1].valueKopecks === 50_000n, 'B4.7 default FIFO return touches two source lots at original cost')
  const frReplay = await returnWorkshopWipToWarehouse({ productionId: frProd.id, warehouseItemId: frMat.stockId, quantityMicros: 1_500_000n, actorId: actor.id, idempotencyKey: frKey, businessDate: now, reason: 'B4.7 FIFO return test' })
  assert(frReplay.replayed && (frReplay.movements as any[]).length === 2 && frReplay.totalValueKopecks === 150_000n, 'B4.7 FIFO return replay returns all movements')
  assert(isDeepStrictEqual({ ...frResult, replayed: undefined }, { ...frReplay, replayed: undefined }), 'B4.REVIEW-02 return initial and replay responses are identical except replayed flag')
  console.log('B47_FIFO_MULTILOT_RETURN_AND_REPLAY_PASS')

  // B4 FINAL-06: concurrent identical requests must yield one operation and identical replay result.
  const skMat = await addMaterial('b4-samekey', 4, 4, 400_000)
  const skProd = await addProduction('b4-samekey', { allocations: [{ part: skMat, qty: 4 }] })
  await reserve(skProd.id, skMat, 4)
  await issue(skProd.id, skMat, 1, `${RUN}-b4-sk-issue-0001`)
  const skKey = `${RUN}-b4-samekey-consume-0001`
  const skResults = await Promise.allSettled([
    consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: skProd.id, warehouseItemId: skMat.stockId, quantityMicros: 400_000n, actorId: actor.id, idempotencyKey: skKey }),
    consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: skProd.id, warehouseItemId: skMat.stockId, quantityMicros: 400_000n, actorId: actor.id, idempotencyKey: skKey }),
  ])
  assert(skResults.every(r => r.status === 'fulfilled'), `B4.6 both concurrent same-key requests fulfilled (${skResults.map(r => r.status === 'rejected' ? String((r as any).reason) : 'ok').join(';')})`)
  const skOk = skResults.map(r => (r as PromiseFulfilledResult<any>).value)
  assert(skOk[0].operationId === skOk[1].operationId && skOk[0].movementId === skOk[1].movementId && skOk[0].valueKopecks === 40_000n && skOk[1].valueKopecks === 40_000n, 'B4.6 concurrent same-key returns same operation/movement/value')
  assert(skOk.filter(r => r.replayed).length === 1 && await root.workshopWipMovement.count({ where: { operationId: skOk[0].operationId } }) === 1, 'B4.6 same-key race creates exactly one movement')
  const skLot = await root.workshopWipLot.findFirstOrThrow({ where: { sourceIssueMovement: { productionId: skProd.id } } })
  assert(skLot.remainingQuantityMicros === 600_000n && skLot.remainingValueKopecks === 60_000n, 'B4.6 same-key race decrements lot once')
  console.log('B46_CONCURRENT_SAME_KEY_SINGLE_OPERATION_PASS')

  const rv05 = await newHundredLot('b4-review05-full')
  const rv05Key = `${RUN}-b4-review05-full-0001`
  const rv05Results = await Promise.allSettled([
    consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: rv05.prod.id, warehouseItemId: rv05.mat.stockId, quantityMicros: 100n * M, actorId: actor.id, idempotencyKey: rv05Key }),
    consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: rv05.prod.id, warehouseItemId: rv05.mat.stockId, quantityMicros: 100n * M, actorId: actor.id, idempotencyKey: rv05Key }),
  ])
  assert(rv05Results.every(r => r.status === 'fulfilled'), `B4.REVIEW-05 both concurrent identical 100-unit requests succeed (${rv05Results.map(r => r.status === 'rejected' ? String((r as any).reason) : 'ok').join(';')})`)
  const rv05Ok = rv05Results.map(r => (r as PromiseFulfilledResult<any>).value)
  assert(rv05Ok[0].operationId === rv05Ok[1].operationId && rv05Ok.filter(r => r.replayed).length === 1, 'B4.REVIEW-05 full depletion same-key creates one operation')
  assert((await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: rv05.lot.id } })).remainingQuantityMicros === 0n, 'B4.REVIEW-05 full depletion leaves zero without negative/conflict')
  console.log('B4REVIEW05_CONCURRENT_FULL_DEPLETION_REPLAY_PASS')

  const rv05b = await newHundredLot('b4-review05-overdraw')
  const rv05bResults = await Promise.allSettled([
    consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: rv05b.prod.id, warehouseItemId: rv05b.mat.stockId, quantityMicros: 100n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-review05-overdraw-a` }),
    consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: rv05b.prod.id, warehouseItemId: rv05b.mat.stockId, quantityMicros: 100n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-review05-overdraw-b` }),
  ])
  assert(rv05bResults.filter(r => r.status === 'fulfilled').length === 1 && rv05bResults.filter(r => r.status === 'rejected').length === 1, 'B4.REVIEW-05 concurrent different-key overdraw: exactly one succeeds')
  assert((await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: rv05b.lot.id } })).remainingQuantityMicros === 0n && await root.workshopWipMovement.count({ where: { productionId: rv05b.prod.id, kind: 'CONSUMPTION' } }) === 1, 'B4.REVIEW-05 losing concurrent request rolls back without negative lot or extra movement')
  console.log('B4REVIEW05_CONCURRENT_DIFFERENT_KEY_NO_OVERDRAW_PASS')

  // B4.REVIEW-07: nested attacker-style trigger must not bypass lot immutability via pg_trigger_depth().
  await root.$executeRawUnsafe('CREATE TABLE "_B4GuardProbe" (id int primary key)')
  await root.$executeRawUnsafe(`CREATE FUNCTION public._b4_guard_probe_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE "WorkshopWipLot" SET "remainingQuantityMicros"="remainingQuantityMicros"-1 WHERE "sourceIssueMovementId"='${rv05b.lot.id}'; RETURN NEW; END $$`)
  await root.$executeRawUnsafe('CREATE TRIGGER "_B4GuardProbe_trg" AFTER INSERT ON "_B4GuardProbe" FOR EACH ROW EXECUTE FUNCTION public._b4_guard_probe_fn()')
  let triggerBypassErr = ''
  try { await root.$executeRawUnsafe('INSERT INTO "_B4GuardProbe" VALUES (1)') } catch (error) { triggerBypassErr = errText(error) }
  await root.$executeRawUnsafe('DROP TRIGGER IF EXISTS "_B4GuardProbe_trg" ON "_B4GuardProbe"')
  await root.$executeRawUnsafe('DROP FUNCTION IF EXISTS public._b4_guard_probe_fn()')
  await root.$executeRawUnsafe('DROP TABLE IF EXISTS "_B4GuardProbe"')
  assert(triggerBypassErr.includes('FIN_WORKSHOP_WIP_LOT_IMMUTABLE'), `B4.REVIEW-07 nested trigger cannot mutate lot (${triggerBypassErr})`)
  console.log('B4REVIEW07_TRIGGER_DEPTH_BYPASS_REJECTED_PASS')

  const wcMat = await addMaterial('b4-wcr10-11', 1, 1, 100_000)
  const wcProd = await addProduction('b4-wcr10-11', { allocations: [{ part: wcMat, qty: 1 }] })
  await reserve(wcProd.id, wcMat, 1)
  await issue(wcProd.id, wcMat, 1, `${RUN}-b4-wcr10-issue-0001`)
  const wcLot = (await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: wcProd.id, kind: 'ISSUE_TO_WORKSHOP' } }))
  const wcr10 = await consumeWorkshopWip({ kind: 'SCRAP', productionId: wcProd.id, sourceIssueMovementId: wcLot.id, quantityMicros: 200_000n, actorId: actor.id, approvedBy: actor.id, reason: 'WCR-10 positive scrap', idempotencyKey: `${RUN}-b4-wcr10-scrap-0001`, businessDate: now })
  const wcr10ev = await root.costEvent.findUniqueOrThrow({ where: { id: wcr10.costEventId! }, include: { costRecognitions: true } })
  assert(wcr10.valueKopecks === 20_000n && wcr10ev.costClass === 'SCRAP' && wcr10ev.sourceType === 'SCRAP' && wcr10ev.sourceId === wcr10.movementId && wcr10ev.costRecognitions[0]?.location === 'WIP', 'WCR-10 positive SCRAP posts SCRAP CostEvent/costClass and WIP recognition')
  console.log('WCR10_POSITIVE_SCRAP_CLASS_AND_WIP_PASS')
  const wcr11 = await consumeWorkshopWip({ kind: 'WRITE_OFF', productionId: wcProd.id, sourceIssueMovementId: wcLot.id, quantityMicros: 200_000n, actorId: actor.id, approvedBy: actor.id, reason: 'WCR-11 positive write-off', idempotencyKey: `${RUN}-b4-wcr11-writeoff-0001`, businessDate: now })
  const wcr11ev = await root.costEvent.findUniqueOrThrow({ where: { id: wcr11.costEventId! }, include: { costRecognitions: true } })
  assert(wcr11.valueKopecks === 20_000n && wcr11ev.costClass === 'WRITE_OFF' && wcr11ev.sourceType === 'WORKSHOP_WRITE_OFF' && wcr11ev.costRecognitions[0]?.costClass === 'WRITE_OFF' && wcr11ev.sourceId === wcr11.movementId, 'WCR-11 positive WRITE_OFF distinct class/source and WIP recognition')
  console.log('WCR11_POSITIVE_WRITEOFF_DISTINCT_CLASS_PASS')
  const wcBeforeReturn = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: wcLot.id } })
  const wcStockBefore = (await root.warehouseTransaction.count({ where: { productionId: wcProd.id, type: 'in' } }))
  let wcr09Err = ''
  try { await returnWorkshopWipToWarehouse({ productionId: wcProd.id, sourceIssueMovementId: wcLot.id, quantityMicros: 700_000n, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr09-overreturn`, businessDate: now }) } catch (error) { wcr09Err = errText(error) }
  assert(wcr09Err.includes('превышает') || wcr09Err.includes('exceeds'), `WCR-09 return above remaining rejected (${wcr09Err})`)
  const wcAfterReturn = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: wcLot.id } })
  assert(wcAfterReturn.remainingQuantityMicros === wcBeforeReturn.remainingQuantityMicros && wcAfterReturn.remainingValueKopecks === wcBeforeReturn.remainingValueKopecks && await root.warehouseTransaction.count({ where: { productionId: wcProd.id, type: 'in' } }) === wcStockBefore, 'WCR-09 rejected over-return leaves WIP/stock unchanged')
  console.log('WCR09_RETURN_ABOVE_REMAINING_ATOMIC_REJECT_PASS')

  const wcr31Errors: string[] = []
  for (const st of ['MATERIAL_CONSUMPTION', 'SCRAP', 'WORKSHOP_WRITE_OFF']) {
    try { await financeCost.recordCost(projectId, `${RUN}-b4-wcr31-${st}-key`, { allocationId: `${RUN}-b4-wcr31-allocation`, costClass: 'MATERIALS', sourceType: st, sourceId: `${RUN}-b4-wcr31-${st}-source`, amountKopecks: '100' }, actor) } catch (error) { wcr31Errors.push(errText(error)) }
  }
  assert(wcr31Errors.length === 3 && wcr31Errors.every(e => e.length > 0), `WCR-31 manual automatic-material cost rejected for all automatic sources (${wcr31Errors.join(' | ')})`)
  console.log('WCR31_MANUAL_AUTOMATIC_MATERIAL_COST_REJECTED_PASS')

  const raceCr = async (firstKind: 'CONSUMPTION' | 'RETURN', attempt: number) => {
    const rr = await newHundredLot(`b4-race-cr-${firstKind.toLowerCase()}-${attempt}`)
    const call = (kind: 'CONSUMPTION' | 'RETURN') => kind === 'CONSUMPTION'
      ? consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: rr.prod.id, sourceIssueMovementId: rr.lot.id, quantityMicros: 100n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-racecr-${attempt}-${firstKind}-${kind}` })
      : returnWorkshopWipToWarehouse({ productionId: rr.prod.id, sourceIssueMovementId: rr.lot.id, quantityMicros: 100n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-racecr-${attempt}-${firstKind}-${kind}`, reason: 'WCR-27 race return' })
    const other: 'CONSUMPTION' | 'RETURN' = firstKind === 'CONSUMPTION' ? 'RETURN' : 'CONSUMPTION'
    const p1 = call(firstKind); await new Promise(r => setTimeout(r, 10)); const p2 = call(other)
    const results = await Promise.allSettled([p1, p2]); const fulfilled = results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>
    const winnerKind = fulfilled && 'recognitionIds' in fulfilled.value ? 'CONSUMPTION' : 'RETURN'
    return { rr, results, winnerKind }
  }
  const raceWinners = new Set<string>()
  for (let attempt = 0; attempt < 6 && raceWinners.size < 2; attempt++) {
    const race = await raceCr(attempt % 2 === 0 ? 'CONSUMPTION' : 'RETURN', attempt)
    const ok = race.results.filter(r => r.status === 'fulfilled').length === 1 && race.results.filter(r => r.status === 'rejected').length === 1
    assert(ok && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: race.rr.lot.id } })).remainingQuantityMicros === 0n, 'WCR-27 concurrent consumption/return: exactly one winner, lot zero, no overdraw')
    const stock = (await root.warehouseItem.findUniqueOrThrow({ where: { id: race.rr.mat.stockId } })).quantity
    assert(race.winnerKind === 'RETURN' ? stock === 100 : stock === 0, `WCR-27 winner ${race.winnerKind} leaves consistent stock ${stock}`)
    raceWinners.add(race.winnerKind)
    console.log(`WCR27_CONCURRENT_CONSUMPTION_RETURN_${race.winnerKind}_WINS_PASS`)
  }
  assert(raceWinners.size === 2, `WCR-27 both winner kinds observed (${[...raceWinners].join(',')})`)

  const clMat = await addMaterial('b4-wcr18-closed', 1, 1, 100_000)
  const clProd = await addProduction('b4-wcr18-closed', { allocations: [{ part: clMat, qty: 1 }] })
  await reserve(clProd.id, clMat, 1)
  await issue(clProd.id, clMat, 1, `${RUN}-b4-wcr18-issue-0001`)
  const clLot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: clProd.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const clPeriod = vladivostokBusinessPeriod(now).periodKey
  const clClosed = await periodCloses.close({ period: clPeriod, note: 'WCR-18 B4 closed-period verification' }, actor.id)
  const clLotBefore = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: clLot.id } })
  const clMovBefore = await root.workshopWipMovement.count({ where: { productionId: clProd.id } })
  const clCostBefore = await root.costEvent.count({ where: { projectId, costClass: 'MATERIALS' } })
  const clKey = `${RUN}-b4-wcr18-consume-closed`
  let clErr = ''
  try { await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: clProd.id, sourceIssueMovementId: clLot.id, quantityMicros: 400_000n, actorId: actor.id, idempotencyKey: clKey, businessDate: now }) } catch (error) { clErr = errText(error) }
  const clLotClosed = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: clLot.id } })
  assert(clErr.length > 0 && clLotClosed.remainingQuantityMicros === clLotBefore.remainingQuantityMicros && clLotClosed.remainingValueKopecks === clLotBefore.remainingValueKopecks && await root.workshopWipMovement.count({ where: { productionId: clProd.id } }) === clMovBefore && await root.costEvent.count({ where: { projectId, costClass: 'MATERIALS' } }) === clCostBefore, 'WCR-18 closed period rolls back B4 lot, movement, CostEvent and command')
  await periodCloses.reopen(clClosed.period.id, { reason: 'WCR-18 retry B4 consumption after reopen' }, actor.id)
  const clRetry = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: clProd.id, sourceIssueMovementId: clLot.id, quantityMicros: 400_000n, actorId: actor.id, idempotencyKey: clKey, businessDate: now })
  const clLotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: clLot.id } })
  assert(!clRetry.replayed && clRetry.valueKopecks === 40_000n && clLotAfter.remainingQuantityMicros === 600_000n && clLotAfter.remainingValueKopecks === 60_000n && await root.costEvent.count({ where: { projectId, costClass: 'MATERIALS' } }) === clCostBefore + 1, 'WCR-18 reopened period posts B4 consumption exactly once')
  console.log('WCR18_CLOSED_PERIOD_B4_ROLLBACK_AND_REOPEN_PASS')

  const avMat = await addMaterial('b4-wcr05-29', 2, 2, 200_000)
  const avProd = await addProduction('b4-wcr05-29', { allocations: [{ part: avMat, qty: 2 }] })
  await reserve(avProd.id, avMat, 2)
  await issue(avProd.id, avMat, 1, `${RUN}-b4-wcr05-issue-0001`)
  const avLot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: avProd.id, kind: 'ISSUE_TO_WORKSHOP' } })
  await root.$transaction(tx => warehouse.applyTransaction(avMat.stockId, { type: 'in', quantity: 1, notes: 'WCR-05/29 later receipt changes average' }, tx as any, undefined, undefined, undefined, {
    actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr05-later-receipt-0001`, valuation: { valueKopecks: 200_000n, businessDate: now },
  }))
  const avBeforeReturn = await valuation(avMat.stockId)
  assert(avBeforeReturn.quantityMicros === 2n * M && avBeforeReturn.valueKopecks === 300_000n, 'WCR-05/29 current warehouse average changed to 150000 per unit')
  const avRet = await returnWorkshopWipToWarehouse({ productionId: avProd.id, sourceIssueMovementId: avLot.id, quantityMicros: M, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr05-return-0001`, businessDate: now, reason: 'WCR-05/29 old lot return' })
  const avAfterReturn = await valuation(avMat.stockId)
  const avLedger = await root.inventoryValuationLedger.findFirstOrThrow({ where: { warehouseTransactionId: avRet.warehouseTransactionId } })
  assert(avRet.valueKopecks === 100_000n && avLedger.kind === 'WIP_RETURN' && avLedger.valueDeltaKopecks === 100_000n, 'WCR-05/29 return restores original issue-lot cost100000, not current average150000')
  assert(avAfterReturn.quantityMicros === 3n * M && avAfterReturn.valueKopecks === 400_000n && (await root.warehouseItem.findUniqueOrThrow({ where: { id: avMat.stockId } })).quantity === 3, 'WCR-29 stock/valuation after explicit original-cost return is exact 3 units/400000')
  console.log('WCR05_WCR29_RETURN_USES_ORIGINAL_LOT_AFTER_AVERAGE_CHANGE_PASS')

  const r28Mat = await addMaterial('b4-wcr28', 3, 3, 1)
  const r28Prod = await addProduction('b4-wcr28', { allocations: [{ part: r28Mat, qty: 3 }] })
  await reserve(r28Prod.id, r28Mat, 3)
  await issue(r28Prod.id, r28Mat, 3, `${RUN}-b4-wcr28-issue-0001`)
  const r28Lot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: r28Prod.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const r28First = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: r28Prod.id, sourceIssueMovementId: r28Lot.id, quantityMicros: 2n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr28-consume-1` })
  const r28LotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: r28Lot.id } })
  assert(r28First.valueKopecks === 1n && r28First.costEventId !== null && r28LotAfter.remainingQuantityMicros === M && r28LotAfter.remainingValueKopecks === 0n, 'WCR-28 3units/1kopeck partial service consumption takes round-half-up value1, leaves Q1/V0')
  const r28Last = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: r28Prod.id, sourceIssueMovementId: r28Lot.id, quantityMicros: M, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr28-consume-2` })
  assert(r28Last.valueKopecks === 0n && r28Last.costEventId === null && r28Last.movementId !== r28First.movementId && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: r28Lot.id } })).remainingQuantityMicros === 0n, 'WCR-28 final zero-value consumption exhausts Q1/V0 without zero-amount CostEvent')
  console.log('WCR28_ODD_RESIDUAL_SERVICE_EXHAUSTION_PASS')

  // WCR-33: injected CostEvent failure rolls back every B4 effect.
  const inj1Mat = await addMaterial('b4-wcr33', 1, 1, 100_000)
  const inj1Prod = await addProduction('b4-wcr33', { allocations: [{ part: inj1Mat, qty: 1 }] })
  await reserve(inj1Prod.id, inj1Mat, 1)
  await issue(inj1Prod.id, inj1Mat, 1, `${RUN}-b4-wcr33-issue-0001`)
  const inj1Lot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: inj1Prod.id, kind: 'ISSUE_TO_WORKSHOP' } })
  await root.$executeRawUnsafe(`CREATE FUNCTION public._b4_inject_cost_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."sourceType"::text = 'SCRAP' THEN RAISE EXCEPTION 'INJECT_COST_FAIL'; END IF; RETURN NEW; END $$`)
  await root.$executeRawUnsafe(`CREATE TRIGGER "_b4_inject_cost_fail" BEFORE INSERT ON "CostEvent" FOR EACH ROW EXECUTE FUNCTION public._b4_inject_cost_fail()`)
  const inj1Key = `${RUN}-b4-wcr33-scrap`
  let inj1Err = ''
  try { await consumeWorkshopWip({ kind: 'SCRAP', productionId: inj1Prod.id, sourceIssueMovementId: inj1Lot.id, quantityMicros: 400_000n, actorId: actor.id, approvedBy: actor.id, reason: 'WCR-33 injected cost failure', idempotencyKey: inj1Key, businessDate: now }) } catch (error) { inj1Err = errText(error) }
  await root.$executeRawUnsafe('DROP TRIGGER IF EXISTS "_b4_inject_cost_fail" ON "CostEvent"')
  await root.$executeRawUnsafe('DROP FUNCTION IF EXISTS public._b4_inject_cost_fail()')
  assert(inj1Err.includes('INJECT_COST_FAIL'), `WCR-33 injected CostEvent trigger fired (${inj1Err})`)
  const inj1LotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: inj1Lot.id } })
  assert(inj1LotAfter.remainingQuantityMicros === M && inj1LotAfter.remainingValueKopecks === 100_000n && await root.workshopWipMovement.count({ where: { productionId: inj1Prod.id } }) === 1 && await root.financialCommand.count({ where: { idempotencyKey: `workshop-wip:${inj1Key}` } }) === 0 && await root.costEvent.count({ where: { commandKey: `workshop-wip:${inj1Key}` } }) === 0, 'WCR-33 injected CostEvent failure rolls back lot, operation, movement, cost rows and FinancialCommand')
  console.log('WCR33_INJECTED_COSTEVENT_FAILURE_ATOMIC_ROLLBACK_PASS')

  // WCR-34: injected WIP_RETURN ledger failure rolls back warehouse and WIP changes.
  const inj2Mat = await addMaterial('b4-wcr34', 1, 1, 100_000)
  const inj2Prod = await addProduction('b4-wcr34', { allocations: [{ part: inj2Mat, qty: 1 }] })
  await reserve(inj2Prod.id, inj2Mat, 1)
  await issue(inj2Prod.id, inj2Mat, 1, `${RUN}-b4-wcr34-issue-0001`)
  const inj2Lot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: inj2Prod.id, kind: 'ISSUE_TO_WORKSHOP' } })
  await root.$executeRawUnsafe(`CREATE FUNCTION public._b4_inject_return_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."kind"::text = 'WIP_RETURN' THEN RAISE EXCEPTION 'INJECT_RETURN_FAIL'; END IF; RETURN NEW; END $$`)
  await root.$executeRawUnsafe(`CREATE TRIGGER "_b4_inject_return_fail" BEFORE INSERT ON "InventoryValuationLedger" FOR EACH ROW EXECUTE FUNCTION public._b4_inject_return_fail()`)
  const inj2Key = `${RUN}-b4-wcr34-return`
  let inj2Err = ''
  try { await returnWorkshopWipToWarehouse({ productionId: inj2Prod.id, sourceIssueMovementId: inj2Lot.id, quantityMicros: M, actorId: actor.id, idempotencyKey: inj2Key, businessDate: now, reason: 'WCR-34 injected return failure' }) } catch (error) { inj2Err = errText(error) }
  await root.$executeRawUnsafe('DROP TRIGGER IF EXISTS "_b4_inject_return_fail" ON "InventoryValuationLedger"')
  await root.$executeRawUnsafe('DROP FUNCTION IF EXISTS public._b4_inject_return_fail()')
  assert(inj2Err.includes('INJECT_RETURN_FAIL'), `WCR-34 injected WIP_RETURN ledger trigger fired (${inj2Err})`)
  const inj2LotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: inj2Lot.id } })
  const inj2Val = await valuation(inj2Mat.stockId)
  assert(inj2LotAfter.remainingQuantityMicros === M && inj2LotAfter.remainingValueKopecks === 100_000n && (await root.warehouseItem.findUniqueOrThrow({ where: { id: inj2Mat.stockId } })).quantity === 0 && inj2Val.quantityMicros === 0n && inj2Val.valueKopecks === 0n && await root.workshopWipMovement.count({ where: { productionId: inj2Prod.id } }) === 1 && await root.warehouseTransaction.count({ where: { productionId: inj2Prod.id, type: 'in' } }) === 0 && await root.financialCommand.count({ where: { idempotencyKey: `workshop-wip:${inj2Key}` } }) === 0, 'WCR-34 injected return valuation failure rolls back WIP decrease, warehouse IN, stock, ledger and FinancialCommand')
  console.log('WCR34_INJECTED_WIP_RETURN_FAILURE_ATOMIC_ROLLBACK_PASS')

  const signedAct = await acceptanceActs.create(projectId, {}, actor)
  const signedOb = await financeRecognition.createObligation(projectId, { code: `OB-B4-${RUN}`, amountKopecks: '10000000' }, actor)
  const signedAlloc = await financeRecognition.createAllocation(projectId, { acceptanceActId: signedAct.data.id, obligationId: signedOb.id, amountKopecks: '10000000' }, actor)
  await acceptanceActs.sign(signedAct.data.id, {}, actor)
  const sgMat = await addMaterial('b4-wcr02-signed', 1, 1, 100_000)
  const sgProd = await addProduction('b4-wcr02-signed', { allocations: [{ part: sgMat, qty: 1 }] })
  await reserve(sgProd.id, sgMat, 1)
  await issue(sgProd.id, sgMat, 1, `${RUN}-b4-wcr02-issue-0001`)
  const sgLot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: sgProd.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const sgConsume = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: sgProd.id, sourceIssueMovementId: sgLot.id, allocationId: signedAlloc.id, quantityMicros: 400_000n, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr02-consume-0001`, businessDate: now })
  const sgEvent = await root.costEvent.findUniqueOrThrow({ where: { id: sgConsume.costEventId! }, include: { costRecognitions: true } })
  assert(sgConsume.location === 'COGS' && sgConsume.valueKopecks === 40_000n && sgEvent.allocationId === signedAlloc.id && sgEvent.costRecognitions[0]?.location === 'COGS' && sgEvent.costRecognitions[0]?.amountKopecks === 40_000n, 'WCR-02 consumption allocated to signed act posts COGS at exact WIP value decrease')
  console.log('WCR02_SIGNED_ACT_CONSUMPTION_COGS_PASS')

  const relAct = await acceptanceActs.createAdditional(projectId, `${RUN}-b4-wcr36-additional-act-0001`, {}, actor)
  const relOb = await financeRecognition.createObligation(projectId, { code: `OB-B4-REL-${RUN}`, amountKopecks: '10000000' }, actor)
  const relAlloc = await financeRecognition.createAllocation(projectId, { acceptanceActId: relAct.data.id, obligationId: relOb.id, amountKopecks: '10000000' }, actor)
  const relMat = await addMaterial('b4-wcr36-release', 1, 1, 100_000)
  const relProd = await addProduction('b4-wcr36-release', { allocations: [{ part: relMat, qty: 1 }] })
  await reserve(relProd.id, relMat, 1)
  await issue(relProd.id, relMat, 1, `${RUN}-b4-wcr36-issue-0001`)
  const relLot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: relProd.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const relConsume = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: relProd.id, sourceIssueMovementId: relLot.id, allocationId: relAlloc.id, quantityMicros: 400_000n, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr36-consume-0001`, businessDate: now })
  assert(relConsume.location === 'WIP' && relConsume.valueKopecks === 40_000n, 'WCR-12 draft act B4 consumption posts financial WIP, never COGS before signing')
  await acceptanceActs.sign(relAct.data.id, {}, actor)
  const relRecsBeforeReplay = await root.costRecognition.findMany({ where: { costEventId: relConsume.costEventId! } })
  const relCogs = relRecsBeforeReplay.filter(r => r.location === 'COGS').reduce((s, r) => s + r.amountKopecks, 0n)
  const relWip = relRecsBeforeReplay.filter(r => r.location === 'WIP').reduce((s, r) => s + r.amountKopecks, 0n)
  assert(relCogs === 40_000n && relWip === 0n, 'WCR-36 signing act after B4 consumption releases WIP to COGS once, net WIP0/COGS40000')
  await acceptanceActs.sign(relAct.data.id, {}, actor).catch(() => null)
  const relRecsAfterReplay = await root.costRecognition.findMany({ where: { costEventId: relConsume.costEventId! } })
  assert(relRecsAfterReplay.filter(r => r.location === 'COGS').reduce((s, r) => s + r.amountKopecks, 0n) === 40_000n && relRecsAfterReplay.length === relRecsBeforeReplay.length, 'WCR-36 repeated signing does not double-recognize COGS')
  console.log('WCR12_WCR36_DRAFT_CONSUMPTION_THEN_SIGN_RELEASES_WIP_TO_COGS_ONCE_PASS')

  const shMat = await addMaterial('b4-wcr17-shared', 4, 4, 400_000)
  const shP1 = await addProduction('b4-wcr17-a', { allocations: [{ part: shMat, qty: 2 }] })
  const shP2 = await addProduction('b4-wcr17-b', { allocations: [{ part: shMat, qty: 2 }] })
  await reserve(shP1.id, shMat, 2); await reserve(shP2.id, shMat, 2)
  await issue(shP1.id, shMat, 1, `${RUN}-b4-wcr17-a-issue-0001`)
  await issue(shP2.id, shMat, 1, `${RUN}-b4-wcr17-b-issue-0001`)
  const shLot1 = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: shP1.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const shLot2 = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: shP2.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const shResults = await Promise.allSettled([
    returnWorkshopWipToWarehouse({ productionId: shP1.id, sourceIssueMovementId: shLot1.id, quantityMicros: M, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr17-return-a`, businessDate: now, reason: 'WCR-17 shared item return A' }),
    returnWorkshopWipToWarehouse({ productionId: shP2.id, sourceIssueMovementId: shLot2.id, quantityMicros: M, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr17-return-b`, businessDate: now, reason: 'WCR-17 shared item return B' }),
  ])
  assert(shResults.every(r => r.status === 'fulfilled'), `WCR-17 two productions returning shared warehouse item both succeed without deadlock (${shResults.map(r => r.status === 'rejected' ? String((r as any).reason) : 'ok').join(';')})`)
  const shVal = await valuation(shMat.stockId)
  assert(shVal.quantityMicros === 4n * M && shVal.valueKopecks === 400_000n && (await root.warehouseItem.findUniqueOrThrow({ where: { id: shMat.stockId } })).quantity === 4 && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: shLot1.id } })).remainingQuantityMicros === 0n && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: shLot2.id } })).remainingQuantityMicros === 0n, 'WCR-17 shared warehouse valuation/quantity and both WIP lots reconcile exactly')
  console.log('WCR17_TWO_PRODUCTIONS_SHARED_WAREHOUSE_ITEM_RETURN_SERIALIZATION_PASS')

  const mix = await newHundredLot('b4-wcr16-mixed')
  const mixResults = await Promise.allSettled([
    consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: mix.prod.id, sourceIssueMovementId: mix.lot.id, quantityMicros: 30n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr16-consume` }),
    returnWorkshopWipToWarehouse({ productionId: mix.prod.id, sourceIssueMovementId: mix.lot.id, quantityMicros: 30n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-wcr16-return`, businessDate: now, reason: 'WCR-16 mixed outflow' }),
  ])
  assert(mixResults.every(r => r.status === 'fulfilled'), `WCR-16 concurrent consumption+return same production/item both reconcile (${mixResults.map(r => r.status === 'rejected' ? String((r as any).reason) : 'ok').join(';')})`)
  const mixLot = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: mix.lot.id } })
  assert(mixLot.remainingQuantityMicros === 40n * M && (await root.warehouseItem.findUniqueOrThrow({ where: { id: mix.mat.stockId } })).quantity === 30 && await root.workshopWipMovement.count({ where: { productionId: mix.prod.id, kind: 'CONSUMPTION' } }) === 1 && await root.workshopWipMovement.count({ where: { productionId: mix.prod.id, kind: 'RETURN_TO_WAREHOUSE' } }) === 1, 'WCR-16 concurrent mixed outflow leaves lot40, stock30, one movement per kind')
  console.log('WCR16_CONCURRENT_MIXED_OUTFLOW_SAME_PRODUCTION_RECONCILES_PASS')

  // FINAL-T13: runtime role cannot spoof internal token and mutate WorkshopWipLot.
  const guardProbe = await newHundredLot('b4-final-t13-runtime')
  let runtimeSpoofErr = ''
  try {
    await root.$transaction(async tx => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`)
      await tx.$executeRawUnsafe(`SELECT set_config('app.workshop_wip_internal','b4-lot-internal-6f1c9d0a3e2b4c7f',true)`)
      await tx.$executeRawUnsafe(`UPDATE "WorkshopWipLot" SET "remainingQuantityMicros"="remainingQuantityMicros"-1 WHERE "sourceIssueMovementId"='${guardProbe.lot.id}'`)
    })
  } catch (error) { runtimeSpoofErr = errText(error) }
  assert(runtimeSpoofErr.toLowerCase().includes('permission denied') && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: guardProbe.lot.id } })).remainingQuantityMicros === 100n * M, `FINAL-T13 runtime token spoof still denied by PostgreSQL privilege and lot unchanged (${runtimeSpoofErr})`)
  console.log('FINALT13_RUNTIME_TOKEN_SPOOF_DENIED_BY_PRIVILEGE_PASS')

  // FINAL-T09: replay after a controlled next-day clock still uses original business date/period and makes no new movement.
  const nd = await newHundredLot('b4-final-t09-next-day')
  const ndKey = `${RUN}-b4-t09-nextday-replay`
  const ndFirst = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: nd.prod.id, sourceIssueMovementId: nd.lot.id, quantityMicros: 10n * M, actorId: actor.id, idempotencyKey: ndKey })
  const ndOp = await root.workshopWipOperation.findUniqueOrThrow({ where: { idempotencyKey: ndKey } })
  const ndMoves = await root.workshopWipMovement.count({ where: { productionId: nd.prod.id } })
  const RealDate = Date
  const nextDayMs = RealDate.now() + 24 * 60 * 60 * 1000
  class NextDayDate extends RealDate {
    constructor(...args: any[]) { if (args.length === 0) super(nextDayMs); else super(...(args as [any])); }
    static override now() { return nextDayMs }
  }
  let ndReplay: any
  try { (globalThis as any).Date = NextDayDate; ndReplay = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: nd.prod.id, sourceIssueMovementId: nd.lot.id, quantityMicros: 10n * M, actorId: actor.id, idempotencyKey: ndKey }) } finally { (globalThis as any).Date = RealDate }
  const ndOpAfter = await root.workshopWipOperation.findUniqueOrThrow({ where: { idempotencyKey: ndKey } })
  assert(ndReplay.replayed && ndReplay.movementId === ndFirst.movementId && ndOpAfter.businessDate.getTime() === ndOp.businessDate.getTime() && ndOpAfter.periodKey === ndOp.periodKey && await root.workshopWipMovement.count({ where: { productionId: nd.prod.id } }) === ndMoves, 'FINAL-T09 next-day replay returns identical original-date result and adds no movement')
  assert((await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: nd.lot.id } })).remainingQuantityMicros === 90n * M, 'FINAL-T09 next-day replay does not decrement lot again')
  console.log('FINALT09_NEXT_DAY_REPLAY_PRESERVES_ORIGINAL_DATE_AND_RESULT_PASS')

  // FINAL-T12: failure on the second FIFO slice rolls back the already-processed first slice and all operation/cost rows.
  const t12mat = await addMaterial('b4-final-t12', 2, 1, 10_000)
  const t12prod = await addProduction('b4-final-t12', { allocations: [{ part: t12mat, qty: 2 }] })
  await reserve(t12prod.id, t12mat, 1)
  await issue(t12prod.id, t12mat, 1, `${RUN}-b4-t12-issue-0001`)
  await root.$transaction(tx => warehouse.applyTransaction(t12mat.stockId, { type: 'in', quantity: 1, notes: 'T12 second-lot receipt' }, tx as any, undefined, undefined, undefined, {
    actorId: actor.id, idempotencyKey: `${RUN}-b4-t12-receipt-0001`, valuation: { valueKopecks: 5_000n, businessDate: now },
  }))
  await reserve(t12prod.id, t12mat, 1)
  await issue(t12prod.id, t12mat, 1, `${RUN}-b4-t12-issue-0002`)
  const t12lots = await root.workshopWipLot.findMany({ where: { sourceIssueMovement: { productionId: t12prod.id } }, orderBy: { sourceIssueMovement: { createdAt: 'asc' } } })
  assert(t12lots.length === 2 && t12lots.some(l => l.remainingValueKopecks === 10_000n) && t12lots.some(l => l.remainingValueKopecks === 5_000n), 'T12 fixture has two lots at10000 and5000')
  const t12key = `${RUN}-b4-final-t12-consume-both`
  await root.$executeRawUnsafe(`CREATE FUNCTION public._b4_inject_second_lot_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."amountKopecks" = 5000 THEN RAISE EXCEPTION 'INJECT_SECOND_LOT_FAIL'; END IF; RETURN NEW; END $$`)
  await root.$executeRawUnsafe(`CREATE TRIGGER "_b4_inject_second_lot_fail" BEFORE INSERT ON "CostEvent" FOR EACH ROW EXECUTE FUNCTION public._b4_inject_second_lot_fail()`)
  let t12err = ''
  try { await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: t12prod.id, warehouseItemId: t12mat.stockId, quantityMicros: 2n * M, actorId: actor.id, idempotencyKey: t12key, businessDate: now }) } catch (error) { t12err = errText(error) }
  await root.$executeRawUnsafe('DROP TRIGGER IF EXISTS "_b4_inject_second_lot_fail" ON "CostEvent"')
  await root.$executeRawUnsafe('DROP FUNCTION IF EXISTS public._b4_inject_second_lot_fail()')
  assert(t12err.includes('INJECT_SECOND_LOT_FAIL'), `T12 second-slice injected failure fired (${t12err})`)
  const t12After = await root.workshopWipLot.findMany({ where: { sourceIssueMovement: { productionId: t12prod.id } } })
  const t12IssueMoves = await root.workshopWipMovement.count({ where: { productionId: t12prod.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const t12AllMoves = await root.workshopWipMovement.count({ where: { productionId: t12prod.id } })
  assert(t12After.length === 2 && t12After.some(l => l.remainingQuantityMicros === M && l.remainingValueKopecks === 10_000n) && t12After.some(l => l.remainingQuantityMicros === M && l.remainingValueKopecks === 5_000n) && t12IssueMoves === 2 && t12AllMoves === 2, 'T12 failure on second slice rolls back first slice and both lots remain intact')
  assert(await root.costEvent.count({ where: { commandKey: `workshop-wip:${t12key}` } }) === 0 && await root.financialCommand.count({ where: { idempotencyKey: `workshop-wip:${t12key}` } }) === 0 && await root.workshopWipOperation.count({ where: { idempotencyKey: t12key } }) === 0, 'T12 second-slice failure leaves no CostEvent/command/operation')
  console.log('FINALT12_SECOND_LOT_FAILURE_ROLLS_BACK_FIRST_LOT_PASS')

  // FINAL-T02: concurrent purchase receipt (+5/6000) and WIP return (+3/2400) on one warehouse card.
  const t02mat = await addMaterial('b4-final-t02', 6, 3, 2_400)
  const t02prod = await addProduction('b4-final-t02', { allocations: [{ part: t02mat, qty: 3 }] })
  await reserve(t02prod.id, t02mat, 3)
  await issue(t02prod.id, t02mat, 3, `${RUN}-b4-t02-issue-0001`)
  const t02lotRow = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: t02prod.id, kind: 'ISSUE_TO_WORKSHOP' } })
  await root.$transaction(tx => warehouse.applyTransaction(t02mat.stockId, { type: 'in', quantity: 10, notes: 'T02 establish starting 10/10000' }, tx as any, undefined, undefined, undefined, {
    actorId: actor.id, idempotencyKey: `${RUN}-b4-t02-open-stock`, valuation: { valueKopecks: 10_000n, businessDate: now },
  }))
  const t02before = await valuation(t02mat.stockId)
  assert(t02before.quantityMicros === 10n * M && t02before.valueKopecks === 10_000n, 'T02 fixture starts at10 units/10000')
  const t02results = await Promise.allSettled([
    root.$transaction(tx => warehouse.applyTransaction(t02mat.stockId, { type: 'in', quantity: 5, notes: 'T02 concurrent purchase receipt' }, tx as any, undefined, undefined, undefined, {
      actorId: actor.id, idempotencyKey: `${RUN}-b4-t02-purchase`, valuation: { valueKopecks: 6_000n, businessDate: now },
    })),
    returnWorkshopWipToWarehouse({ productionId: t02prod.id, sourceIssueMovementId: t02lotRow.id, quantityMicros: 3n * M, actorId: actor.id, idempotencyKey: `${RUN}-b4-t02-return`, businessDate: now, reason: 'T02 concurrent WIP return' }),
  ])
  assert(t02results.every(r => r.status === 'fulfilled'), `T02 concurrent purchase receipt + WIP return both succeed (${t02results.map(r => r.status === 'rejected' ? String((r as any).reason) : 'ok').join(';')})`)
  const t02after = await valuation(t02mat.stockId)
  const t02stock = await root.warehouseItem.findUniqueOrThrow({ where: { id: t02mat.stockId } })
  const t02lot = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: t02lotRow.id } })
  assert(t02after.quantityMicros === 18n * M && t02after.valueKopecks === 18_400n && t02stock.quantity === 18 && t02lot.remainingQuantityMicros === 0n && t02lot.remainingValueKopecks === 0n, 'T02 final stock18/18400 and WIP lot reduced by3/2400')
  assert(await root.warehouseTransaction.count({ where: { warehouseItemId: t02mat.stockId, type: 'in' } }) === 3, 'T02 exactly three IN movements (initial stock, purchase, return) no duplicates')
  console.log('FINALT02_CONCURRENT_PURCHASE_RECEIPT_AND_WIP_RETURN_PASS')

  // FINAL-T03: concurrent consumption (10000 to a draft-act allocation) and signing; both orders end COGS10000/WIP0, no double.
  const runT03 = async (tag: string, signFirst: boolean) => {
    const act = await acceptanceActs.createAdditional(projectId, `${RUN}-b4-t03-${tag}-act`, {}, actor)
    const ob = await financeRecognition.createObligation(projectId, { code: `OB-B4-T03-${tag}-${RUN}`, amountKopecks: '10000' }, actor)
    const alloc = await financeRecognition.createAllocation(projectId, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000' }, actor)
    const item = await addMaterial(`b4-t03-${tag}`, 1, 1, 10_000)
    const prod = await addProduction(`b4-t03-${tag}`, { allocations: [{ part: item, qty: 1 }] })
    await reserve(prod.id, item, 1)
    await issue(prod.id, item, 1, `${RUN}-b4-t03-${tag}-issue-0001`)
    const lot = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: prod.id, kind: 'ISSUE_TO_WORKSHOP' } })
    const consumeP = () => consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: prod.id, sourceIssueMovementId: lot.id, allocationId: alloc.id, quantityMicros: M, actorId: actor.id, idempotencyKey: `${RUN}-b4-t03-${tag}-consume-0001`, businessDate: now })
    const signP = () => acceptanceActs.sign(act.data.id, {}, actor)
    let results: PromiseSettledResult<any>[]
    if (signFirst) { const s = signP(); await new Promise(r => setTimeout(r, 20)); results = await Promise.allSettled([s, consumeP()]) }
    else { const c = consumeP(); await new Promise(r => setTimeout(r, 20)); results = await Promise.allSettled([c, signP()]) }
    assert(results.every(r => r.status === 'fulfilled'), `T03 ${tag} concurrent consumption/sign both settle fulfilled (${results.map(r => r.status === 'rejected' ? String((r as any).reason) : 'ok').join(';')})`)
    const cval = (results[signFirst ? 1 : 0] as PromiseFulfilledResult<any>).value
    const recs = await root.costRecognition.findMany({ where: { costEventId: cval.costEventId } })
    const cogs = recs.filter(r => r.location === 'COGS').reduce((s, r) => s + r.amountKopecks, 0n)
    const wip = recs.filter(r => r.location === 'WIP').reduce((s, r) => s + r.amountKopecks, 0n)
    assert(cogs === 10_000n && wip === 0n, `T03 ${tag} final COGS10000/WIP0 no double (COGS${cogs}, WIP${wip})`)
    return { recs, tag }
  }
  const t03first = await runT03('first', false)
  console.log(`WCR-T03_CONCURRENT_CONSUME_SIGN_ORDER_A_PASS recognitions=${t03first.recs.length}`)
  const t03second = await runT03('second', true)
  console.log(`WCR-T03_CONCURRENT_CONSUME_SIGN_ORDER_B recognitions=${t03second.recs.length}`)
  assert(t03first.recs.some(r => r.entryType === 'ORIGINAL' && r.location === 'WIP') || t03first.recs.some(r => r.location === 'WIP' && r.amountKopecks < 0n), 'T03 first scenario recorded consumption-to-release or direct COGS path')
  assert(t03second.recs.length > 0 && t03second.recs.filter(r => r.location === 'COGS').reduce((s, r) => s + r.amountKopecks, 0n) === 10_000n, 'T03 second scenario ends COGS10000 exactly once')
  console.log('FINALT03_CONCURRENT_CONSUMPTION_ACT_SIGN_BOTH_ORDERS_PASS')

  // T14-23A/B: forged return WT/ledger with wrong warehouse or wrong BOM card must be rejected by DB invariant, no changes.
  const t1423mat = await addMaterial('b4-t14-23', 1, 1, 100_000)
  const t1423prod = await addProduction('b4-t14-23', { allocations: [{ part: t1423mat, qty: 1 }] })
  await reserve(t1423prod.id, t1423mat, 1)
  await issue(t1423prod.id, t1423mat, 1, `${RUN}-b4-t14-23-issue-0001`)
  const t1423source = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: t1423prod.id, kind: 'ISSUE_TO_WORKSHOP' } })
  const t1423wrongVal = await valuation(matA.stockId)
  const t1423srcVal = await valuation(t1423mat.stockId)
  const forgeReturn = async (label: string, wrongWarehouse: boolean) => {
    const opId = `${RUN}-b4-t14-23-${label}-op`, wtId = `${RUN}-b4-t14-23-${label}-wt`, ledId = `${RUN}-b4-t14-23-${label}-ledger`
    const vals = wrongWarehouse ? t1423wrongVal : t1423srcVal
    let err = ''
    try {
      await root.$transaction(async tx => {
        await tx.workshopWipOperation.create({ data: { id: opId, kind: 'RETURN_TO_WAREHOUSE', productionId: t1423prod.id, projectId, actorId: actor.id, idempotencyKey: `${RUN}-b4-t14-23-${label}-key`, requestHash: `t1423-${label}`, businessDate: t1423source.businessDate, periodKey: t1423source.periodKey } })
        await tx.warehouseTransaction.create({ data: { id: wtId, warehouseItemId: wrongWarehouse ? matA.stockId : t1423mat.stockId, bomItemId: wrongWarehouse ? t1423source.bomItemId : matA.partId, projectId, type: 'in', quantity: 1, notes: `T14-23 forged ${label}`, createdAt: now } })
        await tx.inventoryValuationLedger.create({ data: { id: ledId, valuationId: vals.id, warehouseTransactionId: wtId, kind: 'WIP_RETURN', quantityDeltaMicros: M, valueDeltaKopecks: 100_000n, quantityAfterMicros: vals.quantityMicros + M, valueAfterKopecks: vals.valueKopecks + 100_000n, sequence: 999, commandKey: ledgerA1.commandKey, entryKey: `${RUN}-b4-t14-23-${label}-ledger-entry`, businessDate: t1423source.businessDate, periodKey: t1423source.periodKey } })
        await tx.workshopWipMovement.create({ data: { id: `${RUN}-b4-t14-23-${label}-mov`, kind: 'RETURN_TO_WAREHOUSE', warehouseTransactionId: wtId, inventoryValuationLedgerId: ledId, operationId: opId, sourceIssueMovementId: t1423source.id, costEventId: null, warehouseItemId: t1423source.warehouseItemId, productionId: t1423prod.id, projectId, bomItemId: t1423source.bomItemId, quantityMicros: M, valueKopecks: 100_000n, businessDate: t1423source.businessDate, periodKey: t1423source.periodKey, createdBy: actor.id } })
      })
    } catch (error) { err = errText(error) }
    assert(err.includes('FIN_WORKSHOP_WIP_RETURN_WAREHOUSE_MISMATCH'), `T14-23 ${label} forged return rejected by warehouse/BOM invariant (${err})`)
  }
  await forgeReturn('wrong-warehouse', true)
  await forgeReturn('wrong-bom', false)
  const t1423lot = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: t1423source.id } })
  assert(t1423lot.remainingQuantityMicros === M && t1423lot.remainingValueKopecks === 100_000n && await root.workshopWipMovement.count({ where: { productionId: t1423prod.id } }) === 1, 'T14-23 both forged returns rolled back; WIP quantity/value and movement count unchanged; no partial WT/ledger/CostEvent')
  console.log('T14_23A_23B_FORGED_RETURN_WRONG_WAREHOUSE_AND_BOM_REJECTED_NO_CHANGE_PASS')

  // FIN-B.5.2 G01/G02/G04: release existing B4 financial WIP through the real signing hook.
  const b5draft = async (tag: string, amountKopecks: string) => {
    const act = await acceptanceActs.createAdditional(projectId, `${RUN}-b5-${tag}-act-key`, {}, actor)
    const ob = await financeRecognition.createObligation(projectId, { code: `OB-B5-${tag}-${RUN}`, amountKopecks }, actor)
    const allocation = await financeRecognition.createAllocation(projectId, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks }, actor)
    return { actId: act.data.id, allocationId: allocation.id }
  }
  const b5recs = (eventIds: string[]) => root.costRecognition.findMany({ where: { costEventId: { in: eventIds } } })
  const b5sum = (rows: Array<{ location: string; amountKopecks: bigint }>, location: string) => rows.filter(r => r.location === location).reduce((s, r) => s + r.amountKopecks, 0n)

  // G01: two B4 FIFO slices allocated to one draft act release separately and exactly once.
  const g01act = await b5draft('g01', '100000')
  const g01mat = await addMaterial('b5-g01-multi-slice', 2, 2, 100_000)
  const g01prod = await addProduction('b5-g01-multi-slice', { allocations: [{ part: g01mat, qty: 2 }] })
  await reserve(g01prod.id, g01mat, 2)
  await issue(g01prod.id, g01mat, 1, `${RUN}-b5-g01-issue-0001`)
  await issue(g01prod.id, g01mat, 1, `${RUN}-b5-g01-issue-0002`)
  const g01res = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: g01prod.id, warehouseItemId: g01mat.stockId, allocationId: g01act.allocationId, quantityMicros: 2n * M, actorId: actor.id, idempotencyKey: `${RUN}-b5-g01-consume-0001`, businessDate: now })
  assert(g01res.movements.length === 2 && g01res.valueKopecks === 100_000n && g01res.movements.every((m: any) => m.valueKopecks === 50_000n && !!m.costEventId), 'G01 fixture: two FIFO slices created two WIP cost events')
  const g01eventIds: string[] = g01res.movements.map((m: any) => m.costEventId!).filter((x: string | null): x is string => !!x)
  assert((await b5recs(g01eventIds)).every(r => r.location === 'WIP' && r.amountKopecks === 50_000n), 'G01 before sign both slices are WIP')
  await acceptanceActs.sign(g01act.actId, {}, actor)
  for (const eventId of g01eventIds) {
    const rows = await b5recs([eventId])
    assert(b5sum(rows, 'WIP') === 0n && b5sum(rows, 'COGS') === 50_000n && rows.some(r => r.amountKopecks === -50_000n && r.revenueRecognitionId) && rows.some(r => r.amountKopecks === 50_000n && r.location === 'COGS' && r.revenueRecognitionId), `G01 event ${eventId.slice(0, 8)} released once with linked revenue`)
  }
  console.log('B5_2_G01_MULTI_SLICE_CONSUMPTION_SIGN_RELEASE_PASS')

  // G02: signing an allocated act must leave unallocated WIP untouched.
  const g02act = await b5draft('g02', '100000')
  const g02am = await addMaterial('b5-g02-allocated', 1, 1, 100_000)
  const g02ap = await addProduction('b5-g02-allocated', { allocations: [{ part: g02am, qty: 1 }] })
  await reserve(g02ap.id, g02am, 1); await issue(g02ap.id, g02am, 1, `${RUN}-b5-g02-alloc-issue`)
  const g02ar = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: g02ap.id, warehouseItemId: g02am.stockId, allocationId: g02act.allocationId, quantityMicros: M, actorId: actor.id, idempotencyKey: `${RUN}-b5-g02-consume-alloc`, businessDate: now })
  const g02um = await addMaterial('b5-g02-unallocated', 1, 1, 70_000)
  const g02up = await addProduction('b5-g02-unallocated', { allocations: [{ part: g02um, qty: 1 }] })
  await reserve(g02up.id, g02um, 1); await issue(g02up.id, g02um, 1, `${RUN}-b5-g02-unalloc-issue`)
  const g02ur = await consumeWorkshopWip({ kind: 'CONSUMPTION', productionId: g02up.id, warehouseItemId: g02um.stockId, quantityMicros: M, actorId: actor.id, idempotencyKey: `${RUN}-b5-g02-consume-unalloc`, businessDate: now })
  const g02uEvent = await root.costEvent.findUniqueOrThrow({ where: { id: g02ur.costEventId! } })
  assert(g02uEvent.allocationId === null && (await b5recs([g02uEvent.id])).some(r => r.location === 'WIP' && r.amountKopecks === 70_000n), 'G02 unallocated B4 WIP has null allocation')
  await acceptanceActs.sign(g02act.actId, {}, actor)
  const g02aRows = await b5recs([g02ar.costEventId!]), g02uRows = await b5recs([g02uEvent.id])
  assert(b5sum(g02aRows, 'WIP') === 0n && b5sum(g02aRows, 'COGS') === 100_000n && b5sum(g02uRows, 'WIP') === 70_000n && b5sum(g02uRows, 'COGS') === 0n && g02uRows.length === 1, 'G02 sign releases allocated cost only; unallocated WIP70k untouched')
  console.log('B5_2_G02_UNALLOCATED_WIP_REMAINS_WIP_PASS')

  // G04: allocated SCRAP and WRITE_OFF keep original cost classes and release WIP->COGS on sign.
  const g04act = await b5draft('g04', '200000')
  const g04mat = await addMaterial('b5-g04-scrap-writeoff', 2, 2, 200_000)
  const g04prod = await addProduction('b5-g04-scrap-writeoff', { allocations: [{ part: g04mat, qty: 2 }] })
  await reserve(g04prod.id, g04mat, 2); await issue(g04prod.id, g04mat, 2, `${RUN}-b5-g04-issue`)
  const g04scrap = await consumeWorkshopWip({ kind: 'SCRAP', productionId: g04prod.id, warehouseItemId: g04mat.stockId, quantityMicros: M, allocationId: g04act.allocationId, reason: 'B5.2 G04 scrap', approvedBy: actor.id, actorId: actor.id, idempotencyKey: `${RUN}-b5-g04-scrap-0001`, businessDate: now })
  const g04wo = await consumeWorkshopWip({ kind: 'WRITE_OFF', productionId: g04prod.id, warehouseItemId: g04mat.stockId, quantityMicros: M, allocationId: g04act.allocationId, reason: 'B5.2 G04 write-off', approvedBy: actor.id, actorId: actor.id, idempotencyKey: `${RUN}-b5-g04-writeoff-0001`, businessDate: now })
  assert(g04scrap.valueKopecks === 100_000n && g04wo.valueKopecks === 100_000n, 'G04 fixture scrap/writeoff each100k')
  assert((await b5recs([g04scrap.costEventId!])).every(r => r.location === 'WIP' && r.costClass === 'SCRAP') && (await b5recs([g04wo.costEventId!])).every(r => r.location === 'WIP' && r.costClass === 'WRITE_OFF'), 'G04 draft allocations in financial WIP with original classes')
  await acceptanceActs.sign(g04act.actId, {}, actor)
  for (const [eventId, cls] of [[g04scrap.costEventId!, 'SCRAP'], [g04wo.costEventId!, 'WRITE_OFF']] as const) {
    const rows = await b5recs([eventId])
    assert(b5sum(rows, 'WIP') === 0n && b5sum(rows, 'COGS') === 100_000n && rows.every(r => r.costClass === cls), `G04 ${cls} released to COGS preserving class`)
  }
  console.log('B5_2_G04_ALLOCATED_SCRAP_WRITEOFF_CLASS_PRESERVED_RELEASED_PASS')

  console.log(JSON.stringify({ run: RUN, wipRows: await root.workshopWipMovement.count(), wipValueKopecks: (await root.workshopWipMovement.aggregate({ _sum: { valueKopecks: true } }))._sum.valueKopecks?.toString() }))
  console.log('FIN_B3_WIP_DB PASS')
}

main().catch(error => { console.error('FIN_B3_WIP_DB FAIL', error?.stack || error); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
