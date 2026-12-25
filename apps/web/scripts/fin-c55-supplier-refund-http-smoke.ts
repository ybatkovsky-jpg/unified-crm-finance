/** FIN-C.5.5.4 real HTTP: supplier advance refund (Q3 no approval), actual date, scope mismatch, replay, role guards. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { requestSupplierAdvanceApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { currentPaymentFingerprint } from '@/lib/db/payment-fingerprint'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c55sh-${Date.now()}`
const now = new Date()
const TODAY = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55S_HTTP_ASSERT: ${m}`) }
function cookieOf(r: Response) { const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} (${r.status})`); return cookieOf(r) }
type HttpResult = { status: number; json: any; text: string }
async function call(path: string, body: unknown, cookie?: string): Promise<HttpResult> {
  const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 300) }
}
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }

async function main() {
  console.log(`FIN_C55S_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  async function mkUser(tag: string, roleCode: string, pass: string) {
    const id = `${RUN}-${tag}`, email = `${id}@local`.toLowerCase()
    const role = await root.role.findUniqueOrThrow({ where: { code: roleCode } })
    await root.user.create({ data: { id, email, name: `C55S HTTP ${tag}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: role.id } })
    return { id, email, pass, cookie: await login(email, pass) }
  }
  const director = await mkUser('director', 'director', 'Temp-c55s-dir-123!')
  const accountant = await mkUser('accountant', 'accountant', 'Temp-c55s-acc-123!')
  const storekeeper = await mkUser('storekeeper', 'storekeeper', 'Temp-c55s-store-123!')

  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, supplierId = `${RUN}-supplier`, invoiceId = `${RUN}-invoice`, planId = `${RUN}-plan`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55S Клиент', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55SH-${RUN}`.slice(0, 120), contactId, title: 'C55S HTTP', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55SH-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: admin.id, updatedAt: now } })
  await root.counterparty.create({ data: { id: supplierId, name: 'C55S HTTP supplier', type: 'supplier', updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C55S HTTP expense', type: 'expense', isActive: true, updatedAt: now } })
  const req = await requestSupplierAdvanceApproval({ projectId: id, counterpartyId: supplierId, amount: 100000, description: 'C55S HTTP advance' }, admin.id)
  await decideFinancialApproval(req.id, 'approved', director.id)
  const adv = await financeSupplierCredits.createAdvance({ projectId: id, counterpartyId: supplierId, amount: 100000, idempotencyKey: key('advance'), approvalId: req.id, description: 'C55S HTTP advance' }, admin.id)
  await root.invoice.create({ data: { id: invoiceId, number: `C55SH-INV-${RUN}`.slice(0, 120), projectId: id, supplierId, totalAmount: '100000.00', status: 'approved', updatedAt: now } })
  const invoiceRow = await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
  await root.approvalRequest.create({ data: { id: `${RUN}-invoice-approval`, type: 'payment', entityId: invoiceId, status: 'approved', amount: '100000.00', paymentFingerprint: await currentPaymentFingerprint(root as any, invoiceRow), requestedBy: admin.id, decidedBy: admin.id, decidedAt: now } })
  await root.cashFlowPayment.create({ data: { id: planId, date: now, amount: '100000.00', type: 'expense', counterpartyId: supplierId, projectId: id, invoiceId, description: 'C55S HTTP plan', status: 'planned', updatedAt: now } })
  await financeSupplierCredits.offsetSupplierCreditToInvoice(adv.creditId, { invoiceId, amount: 60000, idempotencyKey: key('offset'), description: 'C55S HTTP offset' }, admin.id)
  const credit = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  assert(credit.remainingKopecks === 4_000_000n && credit.status === 'PARTIAL', 'HTTP fixture: remaining 40000 after offset60000')

  const path = `/api/finance-supplier-credits/${adv.creditId}/refund`
  const body = { amount: 30000, idempotencyKey: key('http-refund'), date: TODAY, description: 'C55S HTTP refund', projectId: id, counterpartyId: supplierId }
  assert((await call(path, body)).status === 401, 'anonymous supplier refund 401')
  assert((await call(path, body, storekeeper.cookie)).status === 403, 'storekeeper supplier refund 403')
  assert((await call(path, { ...body, date: undefined }, accountant.cookie)).status === 400, 'missing actual receipt date 400')
  assert((await call(path, { ...body, date: 'not-a-date' }, accountant.cookie)).status === 400 || (await call(path, { ...body, date: 'not-a-date' }, accountant.cookie)).status === 409, 'invalid date rejected')
  const wrongProject = await call(path, { ...body, projectId: `${RUN}-other-project` }, accountant.cookie)
  assert(wrongProject.status === 409, `wrong projectId 409 (${wrongProject.status} ${wrongProject.text})`)
  const wrongSupplier = await call(path, { ...body, counterpartyId: `${RUN}-other-supplier` }, accountant.cookie)
  assert(wrongSupplier.status === 409, `wrong counterpartyId 409 (${wrongSupplier.status} ${wrongSupplier.text})`)
  const over = await call(path, { ...body, amount: 40001, idempotencyKey: key('http-over') }, accountant.cookie)
  assert(over.status === 409, `over remaining 409 (${over.status} ${over.text})`)
  assert(await root.transaction.count({ where: { projectId: id, source: 'supplier_refund' } }) === 0 && (await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })).remainingKopecks === 4_000_000n, 'denied HTTP calls created no refund rows and did not consume credit')

  const posted = await call(path, body, accountant.cookie)
  assert(posted.status === 201 && posted.json?.data?.replay === false && posted.json.data.creditRemainingKopecks === '1000000' && posted.json.data.date === `${TODAY}T00:00:00.000Z`, `accountant supplier refund 201 (${posted.status} ${posted.text})`)
  const r = posted.json.data as Record<string, string>
  const tx = await root.transaction.findUniqueOrThrow({ where: { id: r.transactionId } })
  const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: tx.id } })
  const mv = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: r.movementId } })
  const cAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  const dedicated = await root.category.findFirstOrThrow({ where: { name: 'Возврат от поставщика', type: 'income', isActive: true } })
  assert(tx.source === 'supplier_refund' && tx.type === 'income' && tx.status === 'confirmed' && Number(tx.amount) === 30000 && tx.categoryId === dedicated.id && tx.counterpartyId === supplierId && tx.projectId === id, 'HTTP refund: income Transaction supplier_refund 30000, dedicated category')
  assert(doc.kind === 'SUPPLIER_REFUND' && doc.amountKopecks === 3_000_000n && doc.counterpartyId === supplierId && mv.kind === 'REFUND' && mv.amountKopecks === 3_000_000n && mv.cashDocumentId === doc.id && mv.creditId === adv.creditId, 'HTTP refund: doc + REFUND movement tied to credit')
  assert(cAfter.remainingKopecks === 1_000_000n && cAfter.status === 'PARTIAL', 'HTTP refund: credit remaining 10000')
  assert(await root.approvalRequest.count({ where: { type: 'supplier_refund' } }) === 0, 'Q3: supplier refund performed without director approval request')
  const inv = await root.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
  const plan = await root.cashFlowPayment.findUniqueOrThrow({ where: { id: planId } })
  assert(inv.paidAt === null && plan.amount.toString() === '40000' && await root.revenueRecognition.count({ where: { projectId: id } }) === 0 && await root.costEvent.count({ where: { projectId: id } }) === 0, 'HTTP refund: invoice/plan unchanged, no revenue/cost')
  const replay = await call(path, body, accountant.cookie)
  assert(replay.status === 200 && replay.json?.data?.replay === true && replay.json.data.transactionId === r.transactionId && replay.json.data.movementId === r.movementId, `HTTP replay 200 same ids (${replay.status} ${replay.text})`)
  assert(await root.transaction.count({ where: { projectId: id, source: 'supplier_refund' } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: adv.creditId, kind: 'REFUND' } }) === 1, 'HTTP replay no new rows')
  assert((await call(path, { ...body, amount: 10001 }, accountant.cookie)).status === 409, 'HTTP same key changed amount 409')
  assert((await call(path, { ...body, idempotencyKey: key('http-over2'), amount: 10001 }, accountant.cookie)).status === 409, 'HTTP different key over remaining 409')
  console.log('C55S_HTTP_REFUND_NO_APPROVAL_DATE_SCOPE_OVER_REPLAY_SEPARATION_INVOICE_UNCHANGED_PASS')
  console.log('FIN_C55S_HTTP PASS')
}
main().catch(e => { console.error('FIN_C55S_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
