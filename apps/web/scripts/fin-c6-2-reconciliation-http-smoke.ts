/** FIN-C.6.2 HTTP RBAC/validation/manager-scope smoke for GET /api/finance/reconciliation. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c6http-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_HTTP_ASSERT: ${m}`) }
let ipSeq = 0
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.66.0.${++ipSeq}` }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} ${r.status}`); const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
async function get(path: string, cookie?: string) { const r = await fetch(`${base}${path}`, { headers: cookie ? { cookie } : {} }); const t = await r.text(); let j: any = null; try { j = JSON.parse(t) } catch {} return { status: r.status, json: j, text: t.slice(0, 200), cache: r.headers.get('cache-control') } }

async function main() {
  console.log(`FIN_C6_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const cookies: Record<string, string> = { admin: await login('admin@local', 'admin123') }
  const ids: Record<string, string> = { admin: admin.id }
  for (const roleCode of ['director', 'accountant', 'manager_designer', 'storekeeper']) {
    const id = `${RUN}-${roleCode}`, email = `${id}@local`.toLowerCase(), pass = `Temp-c6-${roleCode}-123!`
    const role = await root.role.findUniqueOrThrow({ where: { code: roleCode } })
    await root.user.create({ data: { id, email, name: `C6 ${roleCode}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: role.id } })
    cookies[roleCode] = await login(email, pass); ids[roleCode] = id
  }
  const id = `${RUN}-project`, idMgr = `${RUN}-manager-project`, contractId = `${id}-contract`, contractIdMgr = `${idMgr}-contract`, contactId = `${id}-contact`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 HTTP client', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6H-${RUN}`.slice(0, 120), contactId, title: 'C6 HTTP', amount: '600000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.contract.create({ data: { id: contractIdMgr, number: `C6HM-${RUN}`.slice(0, 120), contactId, title: 'C6 HTTP manager', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6H-${id}`, name: 'C6 HTTP project', contractId, contactId, contractAmount: '600000.00', managerId: admin.id, updatedAt: now } })
  await root.project.create({ data: { id: idMgr, externalNumber: `C6HM-${idMgr}`, name: 'C6 HTTP manager project', contractId: contractIdMgr, contactId, contractAmount: '100000.00', managerId: ids['manager_designer'], updatedAt: now } })

  for (const path of ['/api/finance/reconciliation', `/api/finance/reconciliation?projectId=${id}`, `/api/finance/reconciliation?projectId=${id}&period=2026-12`, '/api/finance/reconciliation?codes=INV-01,INV-09']) assert((await get(path)).status === 401, `anonymous 401 ${path}`)

  // Finance roles / all-project access.
  for (const role of ['admin', 'director', 'accountant']) {
    for (const q of [`?projectId=${id}`, '', '?codes=INV-02,INV-09', `?projectId=${id}&period=2026-12`]) {
      const r = await get('/api/finance/reconciliation' + q, cookies[role]); assert(r.status === 200, `${role} GET ${q} 200 (${r.status} ${r.text})`)
      assert(r.json?.data?.schemaVersion === 1 && r.json?.data?.snapshot?.readOnly === true && r.json?.data?.summary, `${role} response contract`)
      const s = r.json.data.summary; assert('historicalLimitation' in s && 'notApplicable' in s && 'insufficientData' in s, 'summary has all five counters')
    }
  }
  // storekeeper has no finance section.
  assert((await get(`/api/finance/reconciliation?projectId=${id}`, cookies['storekeeper'])).status === 403, 'storekeeper 403')
  // manager_designer has finance section but restricted manager scope: own project 200, foreign project 404, company without projectId rejected 400.
  const own = await get(`/api/finance/reconciliation?projectId=${idMgr}`, cookies['manager_designer']); assert(own.status === 200 && own.json?.data?.scope?.id === idMgr, `manager own project 200 (${own.status})`)
  assert((await get(`/api/finance/reconciliation?projectId=${id}`, cookies['manager_designer'])).status === 404, 'manager foreign project 404')
  assert((await get('/api/finance/reconciliation', cookies['manager_designer'])).status === 400, 'manager company scope without projectId rejected 400')
  for (const [q, label] of [['?period=2026-13', 'bad period'], ['?asOf=2026-02-30', 'bad asOf'], ['?codes=INV-11', 'bad code'], ['?codes=INV-01,bad', 'bad codes']]) {
    const r = await get('/api/finance/reconciliation' + q, cookies['admin']); assert(r.status === 400, `${label} 400 ${q} got ${r.status}`)
  }
  const c = await get('/api/finance/reconciliation', cookies['admin']); const codes = new Set((c.json?.data?.findings ?? []).map((f: any) => f.code)); assert(c.status === 200 && codes.size === 10, `company all 10 INV codes present (got ${codes.size})`)
  const pg = await get('/api/finance/reconciliation?limit=2&offset=0', cookies['admin']); assert(pg.status === 200 && pg.json.data.findings.length === 2 && pg.json.data.pagination.totalFindings >= 10 && pg.json.data.totalSummary && pg.cache === 'no-store', `pagination/limit/totalSummary/Cache-Control:no-store (${pg.status} cache=${pg.cache})`)
  for (const q of ['?limit=0', '?limit=201', '?limit=x', '?offset=-1', '?asOf=2999-01-01', '?period=2999-01']) assert((await get('/api/finance/reconciliation' + q, cookies['admin'])).status === 400, `invalid bound/future query 400 ${q}`)
  console.log('C6_HTTP_RECONCILIATION_ANON401_STOREKEEPER403_MANAGER_SCOPE_404_OWN200_COMPANY400_VALIDATION400_ROLES200_PASS')
  console.log('FIN_C6_HTTP PASS')
}
main().catch(e => { console.error('FIN_C6_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
