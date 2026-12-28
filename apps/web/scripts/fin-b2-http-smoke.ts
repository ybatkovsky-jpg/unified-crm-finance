import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { invoices } from '@/lib/db/invoices'
import { deliveries } from '@/lib/db/deliveries'
import { approvals } from '@/lib/db/approvals'
import { isRoleCode } from '@/lib/auth/roles'

const root = new PrismaClient()
const baseUrl = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3107').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `b2http-${Date.now()}`
const now = new Date()
const M = 1_000_000n
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`HTTP SMOKE ASSERT: ${m}`) }
async function json(response: Response) {
  const text = await response.text()
  try { return JSON.parse(text) } catch { throw new Error(`Non-JSON HTTP response ${response.status}: ${text.slice(0, 400)}`) }
}
function sessionCookie(headers: Headers) {
  const raw = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [headers.get('set-cookie') || '']
  const cookie = raw.flatMap(value => value.split(/,(?=\s*pro_session=)/)).find(value => value.trim().startsWith('pro_session='))
  assert(cookie, 'login returns pro_session cookie')
  return cookie.split(';')[0].trim()
}

async function main() {
  const admin = await root.user.findUniqueOrThrow({
    where: { email: 'admin@local' },
    include: { UserRole: { select: { Role: { select: { code: true } } } } },
  })
  const roleCodes = admin.UserRole.map(row => row.Role.code).filter(isRoleCode)
  assert(roleCodes.includes('admin'), 'seeded admin has admin DB role')
  const actor: any = { id: admin.id, email: admin.email, name: admin.name, roleCodes, isActive: admin.isActive }

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@local', password: 'admin123' }),
  })
  assert(login.status === 200, `real HTTP login succeeds (${login.status})`)
  const cookie = sessionCookie(login.headers)
  console.log('HTTP_LOGIN_OK')

  const contactId = `${RUN}-contact`, contractId = `${RUN}-contract`, projectId = `${RUN}-project`
  const supplierId = `${RUN}-supplier`, bomId = `${RUN}-bom`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'B2 HTTP customer', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `B2H-${RUN}`, contactId, title: 'B2 HTTP smoke', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `B2H-${RUN}`, name: 'B2 HTTP smoke', contractId, contactId, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  await root.counterparty.create({ data: { id: supplierId, name: `B2 HTTP supplier ${RUN}`, type: 'supplier', updatedAt: now } })
  await root.bOM.create({ data: { id: bomId, projectId, status: 'draft', updatedAt: now } })
  async function addPart(tag: string, quantity: number, price: number, withStock: boolean) {
    const partId = `${RUN}-${tag}-part`, article = `B2H-${RUN}-${tag}`, name = `B2 HTTP material ${RUN} ${tag}`, stockId = `${RUN}-${tag}-stock`
    await root.bOMItem.create({ data: { id: partId, bomId, rowNumber: tag === 'direct' ? 1 : 2, name, article, quantity, unit: 'шт', price, isFromWarehouse: true, updatedAt: now } })
    if (withStock) {
      await root.warehouseItem.create({ data: { id: stockId, name, article, unit: 'шт', quantity: 0, reservedQty: 0, availableQty: 0, updatedAt: now } })
      await root.$transaction(tx => initializeInventoryValuation(tx as any, { warehouseItemId: stockId, actorId: actor.id, entryKey: `${RUN}-${tag}-opening`, quantityMicros: 0n, valueKopecks: 0n, businessDate: now }))
    }
    return { partId, article, name, stockId }
  }

  // DIRECT: existing ACTIVE card, real PATCH HTTP route, replay over HTTP.
  const directPart = await addPart('direct', 10, 10, true)
  const directRequestId = `${RUN}-direct-request`, directItemId = `${RUN}-direct-item`
  await root.purchaseRequest.create({ data: { id: directRequestId, number: `B2H-DIRECT-${RUN}`, projectId, supplierId, status: 'sent', updatedAt: now } })
  await root.purchaseRequestItem.create({ data: { id: directItemId, requestId: directRequestId, bomItemId: directPart.partId, quantity: 10, price: 10, itemStatus: 'ordered', availableQty: 0 } })
  const directUrl = `${baseUrl}/api/purchase-requests/items/${directItemId}/receive`
  const directKey = `${RUN}-http-direct-0001`
  const directBody = JSON.stringify({ quantityMicros: (4n * M).toString(), valueKopecks: '50200', sourceDocumentRef: 'HTTP UPD 125' })
  const directResponse = await fetch(directUrl, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': directKey }, body: directBody })
  const directJson = await json(directResponse)
  assert(directResponse.status === 200 && directJson.data?.itemStatus === 'partial' && directJson.data?.replayed === false, 'real HTTP DIRECT PATCH returns partial receipt')
  const replayResponse = await fetch(directUrl, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': directKey }, body: directBody })
  const replayJson = await json(replayResponse)
  assert(replayResponse.status === 200 && replayJson.data?.replayed === true, 'real HTTP DIRECT replay returns stored result')
  const directSaved = await root.purchaseRequestItem.findUniqueOrThrow({ where: { id: directItemId } })
  assert(directSaved.receivedQuantityMicros === 4n * M && directSaved.receivedValueKopecks === 50_200n && directSaved.itemStatus === 'partial', 'HTTP DIRECT cumulative DB totals are 4 units / 50,200 kopecks')
  assert(await root.purchaseItemReceipt.count({ where: { purchaseRequestItemId: directItemId } }) === 1, 'HTTP DIRECT + replay creates exactly one journal row')
  console.log('HTTP_DIRECT_PATCH_PASS')

  // DELIVERY: real HTTP delivery-status POST, approved linked invoice for the remaining request line.
  const deliveryPart = await addPart('delivery', 5, 50, true)
  const deliveryRequestId = `${RUN}-delivery-request`, deliveryItemId = `${RUN}-delivery-item`
  await root.purchaseRequest.create({ data: { id: deliveryRequestId, number: `B2H-DELIVERY-${RUN}`, projectId, supplierId, status: 'sent', updatedAt: now } })
  await root.purchaseRequestItem.create({ data: { id: deliveryItemId, requestId: deliveryRequestId, bomItemId: deliveryPart.partId, quantity: 5, price: 50, itemStatus: 'ordered', availableQty: 0 } })
  const invoice = await invoices.create({ projectId, supplierId, purchaseRequestId: deliveryRequestId, items: [{ name: deliveryPart.name, quantity: 5, price: 50 }] })
  const invoiceItem = await root.invoiceItem.findFirstOrThrow({ where: { invoiceId: invoice.id } })
  await invoices.matchItem(invoiceItem.id, deliveryPart.partId)
  await invoices.recomputeStatus(invoice.id)
  await invoices.approve(invoice.id, actor.id)
  const delivery = await deliveries.create({ projectId, supplierId, invoiceId: invoice.id }, actor)
  const deliveryResponse = await fetch(`${baseUrl}/api/deliveries/${delivery.id}/status`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ status: 'delivered' }),
  })
  const deliveryJson = await json(deliveryResponse)
  assert(deliveryResponse.status === 200 && deliveryJson.data?.status === 'delivered', 'real HTTP DELIVERY status PATCH returns delivered')
  const deliverySaved = await root.purchaseRequestItem.findUniqueOrThrow({ where: { id: deliveryItemId } })
  assert(deliverySaved.receivedQuantityMicros === 5n * M && deliverySaved.receivedValueKopecks === 25_000n && deliverySaved.itemStatus === 'received', 'HTTP DELIVERY cumulative DB totals are 5 units / 25,000 kopecks')
  const deliveryReceipt = await root.purchaseItemReceipt.findFirstOrThrow({ where: { purchaseRequestItemId: deliveryItemId } })
  assert(deliveryReceipt.sourceKind === 'DELIVERY' && deliveryReceipt.deliveryId === delivery.id && deliveryReceipt.invoiceLineId === invoiceItem.id, 'HTTP DELIVERY journal links delivery and invoice line')
  const deliveryValuation = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: deliveryPart.stockId } })
  assert(deliveryValuation.quantityMicros === 5n * M && deliveryValuation.valueKopecks === 25_000n, 'HTTP DELIVERY valuation is 5 units / 25,000 kopecks')
  console.log('HTTP_DELIVERY_STATUS_PASS')

  // FINAL-05: partial supplier payment through the real authenticated HTTP payment route.
  if (await root.category.count({ where: { type: 'expense', isActive: true } }) === 0) {
    await root.category.create({ data: { id: randomUUID(), name: 'B2 HTTP expense', type: 'expense', isActive: true, updatedAt: now } })
  }
  const paymentApproval = await approvals.create({ type: 'payment', entityId: invoice.id, requestedBy: actor.id, projectManagerId: actor.id })
  await approvals.decide(paymentApproval.id, { decision: 'approved', decidedBy: actor.id, comment: 'FINAL-05 partial supplier payment' })
  const valuationBefore = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: deliveryPart.stockId }, include: { ledgerRows: true } })
  const receiptsBefore = await root.purchaseItemReceipt.count({ where: { purchaseRequestItemId: deliveryItemId } })
  const totalKopecks = Math.round(Number(invoice.totalAmount) * 100)
  const partialAmount = totalKopecks / 2 / 100
  assert(Number.isSafeInteger(totalKopecks / 2) && partialAmount > 0, 'partial payment amount is valid')
  const paymentResponse = await fetch(`${baseUrl}/api/invoices/${invoice.id}/pay`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ amount: partialAmount, idempotencyKey: `${RUN}-http-payment-0001` }),
  })
  const paymentJson = await json(paymentResponse)
  assert(paymentResponse.status === 200, `real HTTP partial supplier payment succeeds (${paymentResponse.status})`)
  assert(paymentJson.data?.updatedInvoice?.paidAt === null, 'HTTP partial payment leaves invoice.paidAt null')
  const valuationAfter = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: deliveryPart.stockId }, include: { ledgerRows: true } })
  assert(valuationAfter.quantityMicros === valuationBefore.quantityMicros && valuationAfter.valueKopecks === valuationBefore.valueKopecks && valuationAfter.ledgerRows.length === valuationBefore.ledgerRows.length, 'FINAL05 partial HTTP supplier payment does not change valuation or ledger')
  assert(await root.purchaseItemReceipt.count({ where: { purchaseRequestItemId: deliveryItemId } }) === receiptsBefore, 'FINAL05 partial HTTP supplier payment does not change receipt journal')
  assert(await root.transaction.count({ where: { invoiceId: invoice.id, type: 'expense', status: 'confirmed', source: 'invoice_payment' } }) === 1, 'FINAL05 exactly one real partial payment transaction exists')
  console.log('HTTP_PARTIAL_PAYMENT_INVARIANCE_PASS')

  console.log(JSON.stringify({ run: RUN, baseUrl, directItemId, deliveryId: delivery.id, invoiceId: invoice.id, partialAmount, paidAt: paymentJson.data.updatedInvoice.paidAt }))
  console.log('FIN_B2_HTTP_SMOKE PASS')
}

main()
  .catch(error => { console.error('FIN_B2_HTTP_SMOKE FAIL', error?.stack || error); process.exitCode = 1 })
  .finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
