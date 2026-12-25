/** FIN-C.5.5.5C-D HTTP role/permission matrix for client advance approvals/refunds/receivable position. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'
import { projectPayments } from '@/lib/db/project-payments'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c55cdh-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55CD_HTTP_ASSERT: ${m}`) }
function cookieOf(r: Response) { const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
let loginIpSeq = 0
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.55.0.${++loginIpSeq}` }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} (${r.status})`); return cookieOf(r) }
type HttpResult = { status: number; json: any; text: string }
async function call(path: string, body: unknown, cookie?: string, method = 'POST'): Promise<HttpResult> {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 300) }
}
async function get(path: string, cookie?: string): Promise<HttpResult> {
  const r = await fetch(`${base}${path}`, { headers: cookie ? { cookie } : {} }); const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 200) }
}
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-key` }

async function main() {
  console.log(`FIN_C55CD_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const adminCookie = await login('admin@local', 'admin123')
  const ROLE_CODES = ['director', 'accountant', 'manager_designer', 'storekeeper', 'supply', 'technologist', 'installer'] as const
  const cookies: Record<string, string> = { admin: adminCookie }
  const ids: Record<string, string> = { admin: admin.id }
  for (const roleCode of ROLE_CODES) {
    const id = `${RUN}-${roleCode}`, email = `${id}@local`.toLowerCase(), pass = `Temp-c55cd-${roleCode}-123!`
    const role = await root.role.findUniqueOrThrow({ where: { code: roleCode } })
    await root.user.create({ data: { id, email, name: `C55CD ${roleCode}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: role.id } })
    cookies[roleCode] = await login(email, pass); ids[roleCode] = id
  }

  const id = `${RUN}-project`, contractId = `${id}-contract`, contactId = `${id}-contact`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55CD Roles', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55CDH-${RUN}`.slice(0, 120), contactId, title: 'C55CD HTTP roles', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55CDH-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: admin.id, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 100000, paymentMethod: 'bank', idempotencyKey: key('receipt'), description: 'C55CD HTTP roles receipt' }, admin.id)

  const plan = (tag: string) => ({ type: 'client_refund', projectId: id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 5_000_000 }], description: `C55CD role plan ${tag}`, comment: 'C55CD HTTP role matrix' })
  const unauthenticated = [await call('/api/approvals', plan('anon')), await call('/api/approvals/none/decide', { decision: 'approved' }), await call('/api/finance-credits/refund', { amount: 1000, idempotencyKey: key('anon'), approvalId: 'none' }), await call(`/api/finance-credits/${id}/refund`, { amount: 1000, idempotencyKey: key('anon2'), approvalId: 'none' }), await get(`/api/projects/${id}/finance/receivable-position`)]
  assert(unauthenticated.every(r => r.status === 401), `anonymous matrix all 401 (${unauthenticated.map(r => r.status).join(',')})`)

  const allowedCreate = new Set(['admin', 'director', 'accountant'])
  const createdIds: Record<string, string> = {}
  for (const role of ['admin', ...ROLE_CODES]) {
    const res = await call('/api/approvals', plan(role), cookies[role])
    if (allowedCreate.has(role)) assert(res.status === 201 && res.json?.data?.id, `${role} approval create allowed 201 (${res.status} ${res.text})`)
    else assert(res.status === 403, `${role} approval create denied 403 (${res.status} ${res.text})`)
    if (res.json?.data?.id) createdIds[role] = res.json.data.id
  }
  // A pending approval for decision matrix: accountant created it; director approves it.
  const decId = createdIds['accountant']; assert(!!decId, 'accountant-created pending approval id available')
  for (const role of ['admin', 'accountant', 'manager_designer', 'storekeeper', 'supply', 'technologist', 'installer']) {
    const res = await call(`/api/approvals/${decId}/decide`, { decision: 'approved' }, cookies[role])
    assert(res.status === 403, `${role} cannot decide financial approval 403 (${res.status} ${res.text})`)
  }
  const decided = await call(`/api/approvals/${decId}/decide`, { decision: 'approved' }, cookies['director'])
  assert(decided.status === 200 && decided.json?.data?.status === 'approved', `director decides approval 200 (${decided.status} ${decided.text})`)
  assert(!!createdIds['director'], 'director-created approval exists')
  const selfDecision = await call(`/api/approvals/${createdIds['director']}/decide`, { decision: 'approved' }, cookies['director'])
  assert(selfDecision.status === 409, `director requester cannot self-approve 409 (${selfDecision.status} ${selfDecision.text})`)

  // Refund endpoints: non-finance roles denied 403; admin/director/accountant pass auth and reach service (404 for no-such approval).
  const allowedFinance = new Set(['admin', 'director', 'accountant'])
  for (const role of ['admin', ...ROLE_CODES]) {
    for (const path of ['/api/finance-credits/refund', `/api/finance-credits/${id}/refund`]) {
      const body = { amount: 1000, idempotencyKey: key(`probe-${role}`), approvalId: 'no-such-approval', description: 'role probe', directRefunds: [] }
      const res = await call(path, body, cookies[role])
      if (allowedFinance.has(role)) assert(res.status === 404, `${role} passes finance auth on ${path} then no-such-approval 404 (${res.status} ${res.text})`)
      else assert(res.status === 403, `${role} denied refund ${path} 403 (${res.status} ${res.text})`)
    }
  }

  // Receivable-position read role matrix (finance section write access).
  const allowedRead = new Set(['admin', 'director', 'accountant', 'manager_designer', 'supply'])
  for (const role of ['admin', ...ROLE_CODES]) {
    const res = await get(`/api/projects/${id}/finance/receivable-position`, cookies[role])
    if (role === 'manager_designer') assert(res.status === 404, `manager_designer passes finance read gate but project is outside manager scope -> 404 (${res.status} ${res.text})`)
    else if (allowedRead.has(role)) assert(res.status === 200, `${role} receivable position read 200 (${res.status} ${res.text})`)
    else assert(res.status === 403, `${role} receivable position read denied 403 (${res.status} ${res.text})`)
  }

  // Fresh director authority at HTTP: an old director session cannot decide after director role is removed.
  const decId2 = createdIds['admin']
  await root.userRole.deleteMany({ where: { userId: ids['director'], roleId: (await root.role.findUniqueOrThrow({ where: { code: 'director' } })).id } })
  const revoked = await call(`/api/approvals/${decId2}/decide`, { decision: 'approved' }, cookies['director'])
  assert(revoked.status === 401 || revoked.status === 403 || revoked.status === 409, `removed director session cannot decide (${revoked.status} ${revoked.text})`)
  assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: decId2 } })).status === 'pending', 'removed director did not decide approval (still pending)')
  console.log('C55CD_HTTP_ROLE_MATRIX_ANON401_CREATE_DECIDE_REFUND_RECEIVABLE_AND_REVOKED_DIRECTOR_PASS')
  console.log('FIN_C55CD_HTTP PASS')
}
main().catch(e => { console.error('FIN_C55CD_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
