/** FIN-C.5.5.3 real HTTP: client-overpayment refund approval create/decide + refund execute/replay + receivable position. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'
import { projectPayments } from '@/lib/db/project-payments'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c55rh-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55R_HTTP_ASSERT: ${m}`) }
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
  console.log(`FIN_C55R_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const adminCookie = await login('admin@local', 'admin123')
  async function mkUser(tag: string, roleCode: string, pass: string) {
    const id = `${RUN}-${tag}`, email = `${id}@local`.toLowerCase()
    const role = await root.role.findUniqueOrThrow({ where: { code: roleCode } })
    await root.user.create({ data: { id, email, name: `C55R ${tag}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: role.id } })
    return { id, email, pass, cookie: await login(email, pass) }
  }
  const director = await mkUser('director', 'director', 'Temp-c55r-dir-123!')
  const accountant = await mkUser('accountant', 'accountant', 'Temp-c55r-acc-123!')
  const storekeeper = await mkUser('storekeeper', 'storekeeper', 'Temp-c55r-store-123!')

  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55 Возврат', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55RH-${RUN}`.slice(0, 120), contactId, title: 'C55R HTTP', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55RH-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: admin.id, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 120000, paymentMethod: 'bank', idempotencyKey: key('receipt'), description: 'C55R HTTP receipt' }, admin.id)
  const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: id, kind: 'CLIENT_OVERPAYMENT' } })
  assert(credit.remainingKopecks === 2_000_000n, 'HTTP fixture credit 20000')

  const approvalBody = { type: 'client_refund', creditId: credit.id, amount: 5000, description: 'C55 HTTP refund', comment: 'C55R HTTP request' }
  assert((await call('/api/approvals', approvalBody)).status === 401, 'anonymous approval create 401')
  assert((await call('/api/approvals', approvalBody, storekeeper.cookie)).status === 403, 'storekeeper approval create 403')
  const created = await call('/api/approvals', approvalBody, accountant.cookie)
  assert(created.status === 201 && created.json?.data?.id && created.json.data.status === 'pending' && created.json.data.type === 'client_refund', `accountant creates client_refund approval 201 (${created.status} ${created.text})`)
  const approvalId = String(created.json.data.id)
  const b = created.json.data.binding
  assert(b?.kind === 'client_refund' && b.projectId === id && b.creditId === credit.id && b.amountKopecks === 500_000 && b.sourceCashDocumentId === credit.sourceCashDocumentId && b.recipient?.bankAccount === '40702810000000000001' && b.recipient?.contactId === contactId, 'approval JSON binding includes credit/source/recipient snapshot')
  const decPath = `/api/approvals/${approvalId}/decide`
  assert((await call(decPath, { decision: 'approved' }, accountant.cookie)).status === 403, 'accountant cannot decide 403')
  assert((await call(decPath, { decision: 'approved' }, adminCookie)).status === 403, 'admin without director cannot decide 403')
  const decided = await call(decPath, { decision: 'approved', comment: 'C55R HTTP approved' }, director.cookie)
  assert(decided.status === 200 && decided.json?.data?.status === 'approved' && decided.json.data.decidedBy === director.id, `director approves 200 (${decided.status} ${decided.text})`)
  assert((await call(decPath, { decision: 'approved' }, director.cookie)).status === 409, 'second decision 409')

  const refundPath = `/api/finance-credits/${credit.id}/refund`
  const rb = { amount: 5000, idempotencyKey: key('refund'), approvalId, description: 'C55 HTTP refund' }
  assert((await call(refundPath, rb)).status === 401, 'anonymous refund 401')
  assert((await call(refundPath, rb, storekeeper.cookie)).status === 403, 'storekeeper refund 403')
  assert((await call(refundPath, { ...rb, approvalId: undefined }, accountant.cookie)).status === 400, 'refund without approvalId 400')
  const wrong = await call(refundPath, { ...rb, amount: 4900, idempotencyKey: key('refund-wrong') }, accountant.cookie)
  assert(wrong.status === 409, `refund amount mismatch 409 (${wrong.status} ${wrong.text})`)
  assert(await root.transaction.count({ where: { projectId: id, source: 'client_refund' } }) === 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).consumedAt === null, 'mismatch created nothing and did not consume')
  const byApprover = await call(refundPath, rb, director.cookie)
  assert(byApprover.status === 403, `approver as executor 403 (${byApprover.status} ${byApprover.text})`)
  assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).consumedAt === null, 'rejected executor did not consume approval')

  const posted = await call(refundPath, rb, accountant.cookie)
  assert(posted.status === 201 && posted.json?.data?.replay === false && posted.json.data.creditRemainingKopecks === '1500000' && posted.json.data.approvalId === approvalId, `accountant refund 201 (${posted.status} ${posted.text})`)
  const { transactionId, cashDocumentId, movementId } = posted.json.data as Record<string, string>
  const tx = await root.transaction.findUniqueOrThrow({ where: { id: transactionId } })
  const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId } })
  const mv = await root.financeCreditMovement.findUniqueOrThrow({ where: { id: movementId } })
  const afterCredit = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
  assert(tx.source === 'client_refund' && tx.type === 'expense' && tx.status === 'confirmed' && tx.projectId === id && doc.id === cashDocumentId && doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 500_000n && mv.kind === 'REFUND' && mv.creditId === credit.id && mv.amountKopecks === 500_000n && mv.cashDocumentId === doc.id && afterCredit.remainingKopecks === 1_500_000n && afterCredit.status === 'PARTIAL', 'HTTP refund posted exact tx/doc/movement and reduced credit')
  const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })
  assert(ap.status === 'consumed' && ap.consumedBy === accountant.id && ap.consumedCommandKey === tx.externalId, 'HTTP approval consumed by accountant linked to command')

  const replay = await call(refundPath, rb, accountant.cookie)
  assert(replay.status === 200 && replay.json?.data?.replay === true && replay.json.data.transactionId === transactionId && replay.json.data.movementId === movementId, `HTTP replay 200 same ids (${replay.status} ${replay.text})`)
  assert(await root.transaction.count({ where: { projectId: id, source: 'client_refund' } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: credit.id, kind: 'REFUND' } }) === 1, 'HTTP replay created no new tx/movement')
  const reuse = await call(refundPath, { ...rb, idempotencyKey: key('refund-reuse') }, accountant.cookie)
  assert(reuse.status === 409, `HTTP consumed approval reuse with new key 409 (${reuse.status} ${reuse.text})`)
  const changed = await call(refundPath, { ...rb, amount: 4000 }, accountant.cookie)
  assert(changed.status === 409, 'HTTP same key changed amount 409')

  const posRes = await fetch(`${base}/api/projects/${id}/finance/receivable-position`, { headers: { cookie: adminCookie } })
  const pos = posRes.status === 200 ? (await posRes.json()).data : null
  assert(posRes.status === 200 && pos && pos.grossClientReceiptsKopecks === '12000000' && pos.clientRefundsKopecks === '500000' && pos.netClientReceiptsKopecks === '11500000' && pos.receivedKopecks === '11500000' && pos.overpaymentKopecks === '1500000', `HTTP receivable-position exposes split gross/refunds/net (${posRes.status})`)
  console.log('C55R_HTTP_CREATE_DECIDE_EXECUTE_REPLAY_REUSE_SEPARATION_RECEIVABLE_NET_PASS')
  console.log('FIN_C55R_HTTP PASS')
}
main().catch(e => { console.error('FIN_C55R_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
