/** FIN-C.5.5.5B real HTTP: v2 plan approval via /api/approvals and unified direct-advance refund via /api/finance-credits/refund. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'
import { projectPayments } from '@/lib/db/project-payments'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c55bh-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55B_HTTP_ASSERT: ${m}`) }
function cookieOf(r: Response) { const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} (${r.status})`); return cookieOf(r) }
type HttpResult = { status: number; json: any; text: string }
async function call(path: string, body: unknown, cookie?: string, method = 'POST'): Promise<HttpResult> {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 300) }
}
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-key` }

async function main() {
  console.log(`FIN_C55B_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const adminCookie = await login('admin@local', 'admin123')
  async function mkUser(tag: string, roleCode: string, pass: string) {
    const id = `${RUN}-${tag}`, email = `${id}@local`.toLowerCase()
    const role = await root.role.findUniqueOrThrow({ where: { code: roleCode } })
    await root.user.create({ data: { id, email, name: `C55B ${tag}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: role.id } })
    return { id, email, pass, cookie: await login(email, pass) }
  }
  const director = await mkUser('director', 'director', 'Temp-c55b-dir-123!')
  const accountant = await mkUser('accountant', 'accountant', 'Temp-c55b-acc-123!')
  const storekeeper = await mkUser('storekeeper', 'storekeeper', 'Temp-c55b-store-123!')

  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55B Возврат', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55BH-${RUN}`.slice(0, 120), contactId, title: 'C55B HTTP', amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55BH-${id}`, name: id, contractId, contactId, contractAmount: '500000.00', managerId: admin.id, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '500000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 200000, paymentMethod: 'bank', idempotencyKey: key('receipt'), description: 'C55B HTTP receipt' }, admin.id)

  const plan = { creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 5_000_000 }] }
  const approvalBody = { type: 'client_refund', projectId: id, amount: 50000, ...plan, description: 'C55B HTTP direct advance refund', comment: 'C55B HTTP request' }
  assert((await call('/api/approvals', approvalBody)).status === 401, 'anonymous approval create 401')
  assert((await call('/api/approvals', approvalBody, storekeeper.cookie)).status === 403, 'storekeeper approval create 403')
  const created = await call('/api/approvals', approvalBody, accountant.cookie)
  assert(created.status === 201 && created.json?.data?.id && created.json.data.status === 'pending' && created.json.data.type === 'client_refund', `accountant creates v2 plan approval 201 (${created.status} ${created.text})`)
  const approvalId = String(created.json.data.id), b = created.json.data.binding
  assert(b?.version === 2 && b.kind === 'client_refund' && b.projectId === id && b.creditId === null && b.creditRefundKopecks === 0 && b.directRefunds?.length === 1 && b.directRefunds[0]?.stageId === stageId && b.directRefunds[0]?.amountKopecks === 5_000_000 && b.amountKopecks === 5_000_000 && b.recipient?.bankAccount === '40702810000000000001', 'approval JSON binding v2 direct plan + recipient snapshot')
  const decPath = `/api/approvals/${approvalId}/decide`
  assert((await call(decPath, { decision: 'approved' }, accountant.cookie)).status === 403, 'accountant cannot decide 403')
  assert((await call(decPath, { decision: 'approved' }, adminCookie)).status === 403, 'admin without director cannot decide 403')
  const decided = await call(decPath, { decision: 'approved', comment: 'C55B HTTP approved' }, director.cookie)
  assert(decided.status === 200 && decided.json?.data?.status === 'approved' && decided.json.data.decidedBy === director.id, `director approves 200 (${decided.status} ${decided.text})`)

  const refundPath = '/api/finance-credits/refund'
  const rb = { amount: 50000, idempotencyKey: key('refund'), approvalId, description: 'C55B HTTP direct advance refund', ...plan }
  assert((await call(refundPath, rb)).status === 401, 'anonymous refund 401')
  assert((await call(refundPath, rb, storekeeper.cookie)).status === 403, 'storekeeper refund 403')
  assert((await call(refundPath, { ...rb, approvalId: undefined }, accountant.cookie)).status === 400, 'refund without approvalId 400')
  const wrong = await call(refundPath, { ...rb, amount: 40000, directRefunds: [{ stageId, amountKopecks: 4_000_000 }], idempotencyKey: key('refund-wrong') }, accountant.cookie)
  assert(wrong.status === 409, `changed allocation vs approval 409 (${wrong.status} ${wrong.text})`)
  assert(await root.transaction.count({ where: { projectId: id, source: 'client_refund' } }) === 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).consumedAt === null, 'mismatch created nothing and did not consume')
  const posted = await call(refundPath, rb, accountant.cookie)
  assert(posted.status === 201 && posted.json?.data?.replay === false && posted.json.data.directRefundIds?.length === 1 && posted.json.data.refundMovementId === null && posted.json.data.releaseMovementIds?.length === 0 && posted.json.data.creditId === null && posted.json.data.amountKopecks === '5000000', `accountant direct-only v2 refund 201 (${posted.status} ${posted.text})`)
  const { transactionId, cashDocumentId, directRefundIds } = posted.json.data as Record<string, any>
  const tx = await root.transaction.findUniqueOrThrow({ where: { id: transactionId } }), doc = await root.financeCashDocument.findUniqueOrThrow({ where: { id: cashDocumentId } }), alloc = await root.projectPaymentRefund.findUniqueOrThrow({ where: { id: directRefundIds[0] } })
  assert(tx.source === 'client_refund' && tx.type === 'expense' && tx.status === 'confirmed' && Number(tx.amount) === 50000 && doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 5_000_000n && alloc.targetPaymentId === stageId && alloc.amountKopecks === 5_000_000n && alloc.cashDocumentId === doc.id, 'HTTP direct refund exact Transaction/doc/ProjectPaymentRefund')
  assert(await root.financeCreditMovement.count({ where: { commandKey: doc.commandKey } }) === 0 && await root.financeCredit.count({ where: { projectId: id } }) === 0, 'HTTP direct-only created no movement/credit')
  assert((await root.projectPayment.findUniqueOrThrow({ where: { id: stageId } })).receivedAmount.toString() === '150000', 'HTTP direct refund receivedAmount 200000→150000')
  const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })
  assert(ap.status === 'consumed' && ap.consumedBy === accountant.id && ap.consumedCommandKey === doc.commandKey, 'HTTP approval consumed by accountant linked to command')
  const replay = await call(refundPath, rb, accountant.cookie)
  assert(replay.status === 200 && replay.json?.data?.replay === true && replay.json.data.transactionId === transactionId && replay.json.data.directRefundIds?.[0] === directRefundIds[0], `HTTP replay 200 same ids (${replay.status} ${replay.text})`)
  assert(await root.transaction.count({ where: { projectId: id, source: 'client_refund' } }) === 1, 'HTTP replay created no new refund transaction')
  const reuse = await call(refundPath, { ...rb, idempotencyKey: key('refund-reuse') }, accountant.cookie)
  assert(reuse.status === 409, `HTTP consumed approval reuse with new key 409 (${reuse.status} ${reuse.text})`)
  const changed = await call(refundPath, { ...rb, amount: 40000, directRefunds: [{ stageId, amountKopecks: 4_000_000 }] }, accountant.cookie)
  assert(changed.status === 409, 'HTTP same key changed plan 409')
  const posRes = await fetch(`${base}/api/projects/${id}/finance/receivable-position`, { headers: { cookie: adminCookie } })
  const pos = posRes.status === 200 ? (await posRes.json()).data : null
  assert(posRes.status === 200 && pos && pos.grossClientReceiptsKopecks === '20000000' && pos.clientRefundsKopecks === '5000000' && pos.netClientReceiptsKopecks === '15000000' && pos.receivedKopecks === '15000000' && pos.contractRemainderKopecks === '35000000' && pos.recognizedRevenueKopecks === '0' && pos.receivableKopecks === '0', 'HTTP receivable-position net receipts150000, remainder350000, recognized0')
  console.log('C55B_HTTP_V2_PLAN_APPROVAL_CREATE_DECIDE_DIRECT_REFUND_REPLAY_REUSE_RECEIVABLE_PASS')
  console.log('FIN_C55B_HTTP PASS')
}
main().catch(e => { console.error('FIN_C55B_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
