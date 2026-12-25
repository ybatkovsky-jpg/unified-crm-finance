/** FIN-C.5.5.5B R04/BRT09/BRT11 HTTP: invalid types on both refund endpoints; replay through both endpoints. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'
import { projectPayments } from '@/lib/db/project-payments'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c55brh-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55BR_HTTP_ASSERT: ${m}`) }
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
  console.log(`FIN_C55BR_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const adminCookie = await login('admin@local', 'admin123')
  async function mkUser(tag: string, roleCode: string, pass: string) {
    const id = `${RUN}-${tag}`, email = `${id}@local`.toLowerCase()
    const role = await root.role.findUniqueOrThrow({ where: { code: roleCode } })
    await root.user.create({ data: { id, email, name: `C55BR ${tag}`, passwordHash: await hashPassword(pass), updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: role.id } })
    return { id, email, pass, cookie: await login(email, pass) }
  }
  const director = await mkUser('director', 'director', 'Temp-c55br-dir-123!')
  const accountant = await mkUser('accountant', 'accountant', 'Temp-c55br-acc-123!')

  // Credit-based v2 plan for both-endpoint replay.
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C55BR', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55BRH-${RUN}`.slice(0, 120), contactId, title: 'C55BR HTTP', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55BRH-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: admin.id, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 120000, paymentMethod: 'bank', idempotencyKey: key('receipt'), description: 'C55BR HTTP receipt' }, admin.id)
  const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: id, kind: 'CLIENT_OVERPAYMENT' } })
  assert(credit.remainingKopecks === 2_000_000n, 'HTTP fixture credit remaining20000')
  async function makeApproval(amount: number, creditRefund: number, desc: string) {
    const created = await call('/api/approvals', { type: 'client_refund', projectId: id, creditId: credit.id, amount, creditRefund, description: desc, comment: 'C55BR HTTP plan' }, accountant.cookie)
    assert(created.status === 201 && created.json?.data?.binding?.version === 2 && created.json.data.binding.creditRefundKopecks === Math.round(creditRefund * 100), `v2 credit plan approval created (${created.status} ${created.text})`)
    const approvalId = String(created.json.data.id)
    const dec = await call(`/api/approvals/${approvalId}/decide`, { decision: 'approved' }, director.cookie)
    assert(dec.status === 200 && dec.json?.data?.status === 'approved', `director approves v2 plan (${dec.status})`)
    return approvalId
  }

  // Round 1: execute via NEW endpoint, replay via OLD endpoint.
  const ap1 = await makeApproval(10000, 10000, 'C55BR HTTP round1')
  const body1 = { amount: 10000, creditId: credit.id, creditRefund: 10000, idempotencyKey: key('round1'), approvalId: ap1, description: 'C55BR HTTP round1' }
  const r1 = await call('/api/finance-credits/refund', body1, accountant.cookie)
  assert(r1.status === 201 && r1.json?.data?.replay === false && r1.json.data.creditRemainingKopecks === '1000000' && r1.json.data.refundMovementId, `new endpoint executes v2 credit plan 201 (${r1.status} ${r1.text})`)
  const oldReplay = await call(`/api/finance-credits/${credit.id}/refund`, body1, accountant.cookie)
  assert(oldReplay.status === 200 && oldReplay.json?.data?.replay === true && oldReplay.json.data.transactionId === r1.json.data.transactionId && oldReplay.json.data.refundMovementId === r1.json.data.refundMovementId, `old endpoint replays same command 200 same ids (${oldReplay.status} ${oldReplay.text})`)
  // Round 2: execute via OLD endpoint, replay via NEW endpoint.
  const ap2 = await makeApproval(10000, 10000, 'C55BR HTTP round2')
  const body2 = { amount: 10000, creditRefund: 10000, idempotencyKey: key('round2'), approvalId: ap2, description: 'C55BR HTTP round2' }
  const r2 = await call(`/api/finance-credits/${credit.id}/refund`, body2, accountant.cookie)
  assert(r2.status === 201 && r2.json?.data?.replay === false && r2.json.data.creditRemainingKopecks === '0', `old endpoint executes v2 credit plan 201 (${r2.status} ${r2.text})`)
  const newReplay = await call('/api/finance-credits/refund', { ...body2, creditId: credit.id }, accountant.cookie)
  assert(newReplay.status === 200 && newReplay.json?.data?.replay === true && newReplay.json.data.transactionId === r2.json.data.transactionId && newReplay.json.data.refundMovementId === r2.json.data.refundMovementId, `new endpoint replays same command 200 same ids (${newReplay.status} ${newReplay.text})`)
  const replayRows = await root.transaction.count({ where: { projectId: id, source: 'client_refund' } })
  assert(replayRows === 2, 'BRT11 both-endpoint replays created no additional refund transactions (2 rounds = 2 rows)')
  console.log('C55BR_HTTP_BRT11_REPLAY_THROUGH_BOTH_ENDPOINTS_BOTH_DIRECTIONS_PASS')

  // BRT09 invalid types/sums on BOTH refund endpoints -> 400 and no financial rows.
  const before = await root.transaction.count({ where: { projectId: id, source: 'client_refund' } })
  const invalidBodies: Array<[string, any]> = [
    ['creditId-number', { amount: 100, idempotencyKey: key('bad'), approvalId: ap2, creditId: 123, creditRefund: 100 }],
    ['creditRefund-string', { amount: 100, idempotencyKey: key('bad'), approvalId: ap2, creditId: credit.id, creditRefund: '100' }],
    ['releases-string', { amount: 100, idempotencyKey: key('bad'), approvalId: ap2, creditId: credit.id, creditRefund: 100, releases: 'bad' }],
    ['directRefunds-object', { amount: 100, idempotencyKey: key('bad'), approvalId: ap2, creditRefund: 0, directRefunds: {} }],
    ['amount-zero', { amount: 0, idempotencyKey: key('bad'), approvalId: ap2, creditRefund: 100 }],
    ['amount-fraction-kopeck', { amount: 0.001, idempotencyKey: key('bad'), approvalId: ap2, creditRefund: 100 }],
    ['amount-unsafe', { amount: 1e15, idempotencyKey: key('bad'), approvalId: ap2, creditRefund: 100 }],
    ['allocation-fraction', { amount: 100, idempotencyKey: key('bad'), approvalId: ap2, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 1.5 }] }],
    ['allocation-negative', { amount: 100, idempotencyKey: key('bad'), approvalId: ap2, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: -1 }] }],
    ['duplicate-stage', { amount: 200, idempotencyKey: key('bad'), approvalId: ap2, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 100 }, { stageId, amountKopecks: 100 }] }],
  ]
  for (const [name, body] of invalidBodies) {
    const resNew = await call('/api/finance-credits/refund', body, accountant.cookie)
    assert(resNew.status === 400, `BRT09 new endpoint rejects ${name} with 400 (${resNew.status} ${resNew.text})`)
    const resOld = await call(`/api/finance-credits/${credit.id}/refund`, body, accountant.cookie)
    // old endpoint path supplies creditId=id; body creditId-number is a separate mismatch check at route (still 400)
    assert(resOld.status === 400, `BRT09 old endpoint rejects ${name} with 400 (${resOld.status} ${resOld.text})`)
  }
  // Old endpoint explicit mismatched creditId body must be 400.
  const mismatchId = await call(`/api/finance-credits/${credit.id}/refund`, { amount: 100, idempotencyKey: key('bad'), approvalId: ap2, creditId: 'another-credit', creditRefund: 100 }, accountant.cookie)
  assert(mismatchId.status === 400, `BRT09 old endpoint rejects mismatched creditId body 400 (${mismatchId.status})`)
  // invalid v2 plan approval request via /api/approvals must be 400, no approval created
  const badApprovalCount = await root.approvalRequest.count({ where: { projectId: id } })
  for (const body of [
    { type: 'client_refund', projectId: id, amount: 100, creditRefund: '100' },
    { type: 'client_refund', projectId: id, amount: 100, creditRefund: 0, releases: 'bad' },
    { type: 'client_refund', projectId: id, amount: 100, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 100 }, { stageId, amountKopecks: 100 }] },
  ]) {
    const res = await call('/api/approvals', body, accountant.cookie)
    assert(res.status === 400, `BRT09 /api/approvals invalid v2 plan 400 (${res.status} ${res.text})`)
  }
  assert(await root.transaction.count({ where: { projectId: id, source: 'client_refund' } }) === before && await root.approvalRequest.count({ where: { projectId: id } }) === badApprovalCount, 'BRT09 invalid requests created no refund transaction/approval')
  console.log('C55BR_HTTP_BRT09_BOTH_ENDPOINTS_INVALID_TYPES_AMOUNTS_DUPLICATES_400_NO_ROWS_PASS')
  console.log('FIN_C55BR_HTTP PASS')
}
main().catch(e => { console.error('FIN_C55BR_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
