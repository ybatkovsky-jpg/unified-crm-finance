/** FIN-C.5.5.2 real HTTP: supplier advance approval create/decide/revoke/consume + role separation. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c55h-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55_HTTP_ASSERT: ${m}`) }
function cookieOf(r: Response) { const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} (${r.status})`); return cookieOf(r) }
async function call(path: string, body: unknown, cookie?: string) { const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }); const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 300) } }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-key` }

async function main() {
  console.log(`FIN_C55_APPROVAL_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const adminCookie = await login('admin@local', 'admin123')
  async function mkUser(tag: string, roleCode: string, pass: string) {
    const id = `${RUN}-${tag}`, email = `${id}@local`
    const role = await root.role.findUniqueOrThrow({ where: { code: roleCode } })
    await root.user.create({ data: { id, email, name: `C55 ${tag}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: role.id } })
    return { id, email, pass, cookie: await login(email, pass) }
  }
  const director = await mkUser('director', 'director', 'Temp-c55-dir-123!')
  const accountant = await mkUser('accountant', 'accountant', 'Temp-c55-acc-123!')
  const storekeeper = await mkUser('storekeeper', 'storekeeper', 'Temp-c55-store-123!')
  const supplierId = `${RUN}-supplier`
  await root.counterparty.create({ data: { id: supplierId, name: 'C55 HTTP supplier', type: 'supplier', updatedAt: now } })
  const projectId = `${RUN}-project`
  await root.project.create({ data: { id: projectId, externalNumber: `C55H-${RUN}`, name: 'C55 HTTP project', managerId: admin.id, updatedAt: now } })

  // A01/A02: create pending approval (finance initiator only), decide only by director, self-approval denied.
  const reqBody = { type: 'supplier_advance', projectId, counterpartyId: supplierId, amount: 50000, description: 'C55 HTTP advance', comment: 'C55 HTTP request' }
  assert((await call('/api/approvals', reqBody)).status === 401, 'A01 anonymous approval create 401')
  assert((await call('/api/approvals', reqBody, storekeeper.cookie)).status === 403, 'A01 storekeeper approval create 403')
  const created = await call('/api/approvals', reqBody, accountant.cookie)
  assert(created.status === 201 && created.json?.data?.id && created.json?.data?.status === 'pending' && created.json?.data?.type === 'supplier_advance', `A01 accountant approval create 201 (${created.status} ${created.text})`)
  const approvalId = String(created.json.data.id)
  const decPath = `/api/approvals/${approvalId}/decide`
  assert((await call(decPath, { decision: 'approved' }, accountant.cookie)).status === 403, 'A02 accountant cannot decide 403')
  assert((await call(decPath, { decision: 'approved' }, adminCookie)).status === 403, 'A02 admin without director cannot decide 403')
  assert((await call(decPath, { decision: 'bogus' }, director.cookie)).status === 400, 'A02 invalid decision body 400')
  const decided = await call(decPath, { decision: 'approved', comment: 'C55 approved' }, director.cookie)
  assert(decided.status === 200 && decided.json?.data?.status === 'approved' && decided.json?.data?.decidedBy === director.id, `A02 director approves 200 (${decided.status} ${decided.text})`)
  assert((await call(decPath, { decision: 'approved' }, director.cookie)).status === 409, 'A02 second decision 409')
  const selfReq = await call('/api/approvals', { ...reqBody, description: 'C55 HTTP self', comment: 'self request' }, director.cookie)
  assert(selfReq.status === 201, `A02 director can create own request (${selfReq.status} ${selfReq.text})`)
  assert((await call(`/api/approvals/${selfReq.json.data.id}/decide`, { decision: 'approved' }, director.cookie)).status === 409, 'A02 self-approval via HTTP 409')
  const revokeSelf = await call(`/api/approvals/${selfReq.json.data.id}/revoke`, { comment: 'director cancels own pending request' }, director.cookie)
  assert(revokeSelf.status === 200 && revokeSelf.json?.data?.status === 'revoked', `A07 director revokes pending 200 (${revokeSelf.status} ${revokeSelf.text})`)
  assert((await call(`/api/approvals/${selfReq.json.data.id}/decide`, { decision: 'approved' }, director.cookie)).status === 409, 'A07 revoked cannot be decided 409')
  console.log('C55_HTTP_A01_A02_A07_CREATE_DIRECTOR_DECIDE_SELF_REVOKE_PASS')

  // A04/B01: advance requires approved approvalId; binding mismatch denied; approval stays available for exact execution.
  const advPath = '/api/finance-supplier-advances'
  const advBody = { projectId, counterpartyId: supplierId, amount: 50000, idempotencyKey: key('adv'), approvalId, description: 'C55 HTTP advance' }
  const noApproval = await call(advPath, { ...advBody, approvalId: undefined }, accountant.cookie)
  assert(noApproval.status === 400, `B01 advance without approvalId 400 (${noApproval.status} ${noApproval.text})`)
  const wrongAmount = await call(advPath, { ...advBody, amount: 49000, idempotencyKey: key('adv-wrong') }, accountant.cookie)
  assert(wrongAmount.status === 409, `A04 amount mismatch 409 (${wrongAmount.status} ${wrongAmount.text})`)
  assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).consumedAt === null && await root.transaction.count({ where: { projectId } }) === 0, 'A04 mismatch consumed nothing and created no rows')
  const notDirector = await call(advPath, advBody, storekeeper.cookie)
  assert(notDirector.status === 403, 'B05 storekeeper advance 403')
  // C55-A03: approver cannot execute; executed by accountant (canRecordFinance, != approver).
  const byApprover = await call(advPath, advBody, director.cookie)
  assert(byApprover.status === 403, `A03 approver as executor 403 (${byApprover.status} ${byApprover.text})`)
  const posted = await call(advPath, advBody, accountant.cookie)
  assert(posted.status === 201 && posted.json?.data?.replay === false && posted.json?.data?.creditId, `B02 exact approved advance 201 (${posted.status} ${posted.text})`)
  const txId = String(posted.json.data.transactionId)
  const tx = await root.transaction.findUniqueOrThrow({ where: { id: txId } })
  const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: txId } })
  const credit = await root.financeCredit.findUniqueOrThrow({ where: { id: posted.json.data.creditId } })
  const ap = await root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })
  assert(tx.source === 'supplier_advance' && tx.type === 'expense' && Number(tx.amount) === 50000 && doc.kind === 'SUPPLIER_ADVANCE' && doc.amountKopecks === 5_000_000n && credit.originalKopecks === 5_000_000n && credit.remainingKopecks === 5_000_000n, 'B02 HTTP one cash/doc/credit exact')
  assert(ap.status === 'consumed' && ap.consumedBy === accountant.id && ap.consumedCommandKey === tx.externalId, 'B02 approval consumed by accountant command')
  const replay = await call(advPath, advBody, accountant.cookie)
  assert(replay.status === 200 && replay.json?.data?.replay === true && replay.json?.data?.transactionId === txId, `A08 replay 200 replay:true same txn (${replay.status} ${replay.text})`)
  const reuse = await call(advPath, { ...advBody, idempotencyKey: key('adv-reuse') }, accountant.cookie)
  assert(reuse.status === 409, `A06 same approval with new command key 409 (${reuse.status} ${reuse.text})`)
  assert(await root.transaction.count({ where: { projectId, source: 'supplier_advance' } }) === 1, 'A06/A08 no duplicate advance transaction')
  console.log('C55_HTTP_A03_A04_A06_A08_B01_B02_B05_ADVANCE_APPROVAL_CONSUMPTION_REPLAY_REUSE_PASS')

  // A05/B04: requisites change invalidates approval before execution.
  const req2 = await call('/api/approvals', { ...reqBody, amount: 12000, description: 'C55 HTTP requisites' }, accountant.cookie)
  assert(req2.status === 201, 'A05 request2 201')
  await call(`/api/approvals/${req2.json.data.id}/decide`, { decision: 'approved' }, director.cookie)
  await root.counterparty.update({ where: { id: supplierId }, data: { name: 'C55 HTTP supplier changed' } })
  const stale = await call(advPath, { projectId, counterpartyId: supplierId, amount: 12000, idempotencyKey: key('adv-stale'), approvalId: req2.json.data.id, description: 'C55 HTTP requisites' }, accountant.cookie)
  assert(stale.status === 409 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: req2.json.data.id } })).consumedAt === null, `A05 changed requisites -> 409, approval unconsumed (${stale.status} ${stale.text})`)
  await root.counterparty.update({ where: { id: supplierId }, data: { name: 'C55 HTTP supplier' } })
  const stale2 = await call(advPath, { projectId, counterpartyId: supplierId, amount: 12000, idempotencyKey: key('adv-stale2'), approvalId: req2.json.data.id, description: 'C55 HTTP requisites' }, accountant.cookie)
  assert(stale2.status === 409, 'A05 change back still invalid (paymentRevision)')
  console.log('C55_HTTP_A05_REQUISITES_CHANGE_INVALIDATES_APPROVAL_PASS')

  // A07: director revoke of approved -> cannot execute.
  const req3 = await call('/api/approvals', { ...reqBody, amount: 13000, description: 'C55 HTTP revoke approved' }, accountant.cookie)
  assert(req3.status === 201, 'A07 request3 201')
  await call(`/api/approvals/${req3.json.data.id}/decide`, { decision: 'approved' }, director.cookie)
  assert((await call(`/api/approvals/${req3.json.data.id}/revoke`, { comment: 'initiator cannot' }, accountant.cookie)).status === 403, 'A07 initiator cannot revoke approved 403')
  const rev3 = await call(`/api/approvals/${req3.json.data.id}/revoke`, { comment: 'director revokes approved' }, director.cookie)
  assert(rev3.status === 200 && rev3.json?.data?.status === 'revoked', `A07 director revokes approved 200 (${rev3.status} ${rev3.text})`)
  const revExec = await call(advPath, { projectId, counterpartyId: supplierId, amount: 13000, idempotencyKey: key('adv-revoked'), approvalId: req3.json.data.id, description: 'C55 HTTP revoke approved' }, accountant.cookie)
  assert(revExec.status === 409, `A07 revoked approval execution 409 (${revExec.status} ${revExec.text})`)
  console.log('C55_HTTP_A07_REVOKE_APPROVED_AND_EXECUTION_DENIED_PASS')

  // A03 fresh decider role: remove director role after approval -> execution denied; restore -> allowed.
  const req4 = await call('/api/approvals', { ...reqBody, amount: 14000, description: 'C55 HTTP fresh decider' }, accountant.cookie)
  assert(req4.status === 201, 'A03 request4 201')
  await call(`/api/approvals/${req4.json.data.id}/decide`, { decision: 'approved' }, director.cookie)
  const directorRole = await root.role.findUniqueOrThrow({ where: { code: 'director' } })
  await root.userRole.deleteMany({ where: { userId: director.id, roleId: directorRole.id } })
  const freshDeny = await call(advPath, { projectId, counterpartyId: supplierId, amount: 14000, idempotencyKey: key('adv-fresh'), approvalId: req4.json.data.id, description: 'C55 HTTP fresh decider' }, accountant.cookie)
  assert(freshDeny.status === 409 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: req4.json.data.id } })).consumedAt === null, `A03 revoked decider role -> 409 unconsumed (${freshDeny.status} ${freshDeny.text})`)
  await root.userRole.create({ data: { userId: director.id, roleId: directorRole.id } })
  const freshOk = await call(advPath, { projectId, counterpartyId: supplierId, amount: 14000, idempotencyKey: key('adv-fresh2'), approvalId: req4.json.data.id, description: 'C55 HTTP fresh decider' }, accountant.cookie)
  assert(freshOk.status === 201, `A03 restored director role -> 201 (${freshOk.status} ${freshOk.text})`)
  console.log('C55_HTTP_A03_FRESH_DECIDER_ROLE_AND_REVOKED_ROLE_REPLAY_DENIED_PASS')

  // A07 pending rejection: decide rejected -> execution denied.
  const req5 = await call('/api/approvals', { ...reqBody, amount: 15000, description: 'C55 HTTP reject' }, accountant.cookie)
  assert(req5.status === 201, 'A07 request5 201')
  const rej = await call(`/api/approvals/${req5.json.data.id}/decide`, { decision: 'rejected', comment: 'no' }, director.cookie)
  assert(rej.status === 200 && rej.json?.data?.status === 'rejected', 'A07 rejected 200')
  const rejExec = await call(advPath, { projectId, counterpartyId: supplierId, amount: 15000, idempotencyKey: key('adv-rejected'), approvalId: req5.json.data.id, description: 'C55 HTTP reject' }, accountant.cookie)
  assert(rejExec.status === 409, 'A07 rejected approval execution 409')
  console.log('C55_HTTP_A07_REJECTED_APPROVAL_EXECUTION_DENIED_PASS')

  console.log('FIN_C55_APPROVAL_HTTP PASS')
}
main().catch(e => { console.error('FIN_C55_APPROVAL_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
