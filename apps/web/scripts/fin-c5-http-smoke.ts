/** FIN-C.5.3 T14 real HTTP: existing recordPayment + new client-credit offset. */
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, ''), RUN = process.env.HTTP_SMOKE_RUN || `c53-${Date.now()}`, now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C53_HTTP_ASSERT: ${m}`) }
function cookieOf(r: Response) { const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} (${r.status})`); return cookieOf(r) }
async function call(path: string, body: unknown, cookie?: string, method = 'POST') { const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }); const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 300) } }
async function project(tag: string, amount: string, stages: Array<[string, string]>) { const id = `${RUN}-${tag}`, c = `${id}-contact`, ct = `${id}-contract`; await root.contact.create({ data: { id: c, type: 'company', companyName: id, updatedAt: now } }); await root.contract.create({ data: { id: ct, number: `C53H-${id}`, contactId: c, title: id, amount, status: 'signed', signedAt: now, updatedAt: now } }); await root.project.create({ data: { id, externalNumber: `C53H-${id}`, name: id, contractId: ct, contactId: c, contractAmount: amount, managerId: adminId, updatedAt: now } }); for (const [sid, planned] of stages) await root.projectPayment.create({ data: { id: sid, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: planned, receivedAmount: '0.00', status: 'planned', updatedAt: now } }); return id }
let adminId = ''
async function main() {
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } }); adminId = admin.id
  const p = await project('p', '5000.00', [[`${RUN}-a`, '5000.00'], [`${RUN}-b`, '1000.00']]), foreign = await project('foreign', '5000.00', [[`${RUN}-foreign-stage`, '1000.00']])
  const adminCookie = await login('admin@local', 'admin123')
  const recordPath = `/api/project-payments/${RUN}-a/record`, recordKey = `${RUN}-http-record-key`
  const anonRecord = await call(recordPath, { amount: 5500, idempotencyKey: recordKey }); assert(anonRecord.status === 401, `anonymous record401 got${anonRecord.status}`)
  const ok = await call(recordPath, { amount: 5500, paymentMethod: 'bank', idempotencyKey: recordKey }, adminCookie)
  assert(ok.status === 201 && ok.json?.data?.receivedAmount == 5000 && ok.json?.data?.status === 'paid', `admin record201 ${ok.status} ${ok.text}`)
  const tx = await root.transaction.findFirstOrThrow({ where: { projectId: p } }), doc = await root.financeCashDocument.findFirstOrThrow({ where: { transactionId: tx.id } }), credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p } })
  assert(tx.source === 'client_receipt' && tx.amount.toString() === '5500' && doc.kind === 'CLIENT_RECEIPT' && doc.amountKopecks === 550_000n && credit.originalKopecks === 50_000n && credit.remainingKopecks === 50_000n, 'recordPayment HTTP explicit typed cash + split credit')
  const replay = await call(recordPath, { amount: 5500, paymentMethod: 'bank', idempotencyKey: recordKey }, adminCookie)
  assert(replay.status === 201 && await root.transaction.count({ where: { projectId: p } }) === 1 && await root.financeCashDocument.count({ where: { projectId: p } }) === 1 && await root.financeCredit.count({ where: { projectId: p } }) === 1, 'HTTP replay no duplicate')
  const changed = await call(recordPath, { amount: 5400, paymentMethod: 'bank', idempotencyKey: recordKey }, adminCookie)
  assert(changed.status === 409 && await root.transaction.count({ where: { projectId: p } }) === 1, `changed record payload409 got${changed.status}`)
  console.log('C53_HTTP_RECORD_ADMIN_REPLAY_CHANGED_PASS')
  // Unauthorized role/anonymous denied before any rows.
  const skEmail = `${RUN}-sk@local`, skPass = 'Temp-c53-sk-123!'
  const skRole = await root.role.findUniqueOrThrow({ where: { code: 'storekeeper' } }), skId = `${RUN}-sk`
  await root.user.create({ data: { id: skId, email: skEmail, name: 'C53 storekeeper', passwordHash: await hashPassword(skPass), updatedAt: now } }); await root.userRole.create({ data: { userId: skId, roleId: skRole.id } })
  const skCookie = await login(skEmail, skPass), offsetPath = `/api/finance-credits/${credit.id}/offset`
  assert((await call(`/api/project-payments/${RUN}-b/record`, { amount: 500, idempotencyKey: `${RUN}-sk-record-key-denied` }, skCookie)).status === 403, 'storekeeper record403')
  assert((await call(offsetPath, { stageId: `${RUN}-b`, amount: 100, idempotencyKey: `${RUN}-sk-offset-key-denied` }, skCookie)).status === 403, 'storekeeper offset403')
  assert((await call(offsetPath, { stageId: `${RUN}-b`, amount: 100, idempotencyKey: `${RUN}-anon-offset-key-denied` })).status === 401, 'anonymous offset401')
  assert(await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === 0 && await root.transaction.count({ where: { projectId: p } }) === 1, 'denied HTTP no rows')
  console.log('C53_HTTP_FORBIDDEN_ANON_NO_ROWS_PASS')
  const fk = `${RUN}-foreign-offset-denied`
  const foreignTry = await call(offsetPath, { stageId: `${RUN}-foreign-stage`, amount: 100, idempotencyKey: fk }, adminCookie)
  assert(foreignTry.status === 403 && (await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })).remainingKopecks === 50_000n && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === 0, `foreign target403 got${foreignTry.status} ${foreignTry.text}`)
  const validKey = `${RUN}-http-offset-key`
  const off = await call(offsetPath, { stageId: `${RUN}-b`, amount: 500, idempotencyKey: validKey, description: 'C53 HTTP offset' }, adminCookie)
  assert(off.status === 201 && off.json?.data?.creditRemainingKopecks === '0', `admin offset201 got${off.status} ${off.text}`)
  const stageB = await root.projectPayment.findUniqueOrThrow({ where: { id: `${RUN}-b` } }), credAfter = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
  assert(stageB.receivedAmount.toString() === '0' && stageB.status === 'partial' && credAfter.remainingKopecks === 0n && credAfter.status === 'CLOSED' && await root.transaction.count({ where: { projectId: p } }) === 1 && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === 1, 'HTTP partial offset marks partial, no cash/splits independent credit/stage')
  const offReplay = await call(offsetPath, { stageId: `${RUN}-b`, amount: 500, idempotencyKey: validKey, description: 'C53 HTTP offset' }, adminCookie)
  assert(offReplay.status === 200 && offReplay.json?.data?.replay === true && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === 1, 'HTTP offset replay200 same movement')
  const offChanged = await call(offsetPath, { stageId: `${RUN}-b`, amount: 100, idempotencyKey: validKey, description: 'C53 HTTP offset' }, adminCookie)
  assert(offChanged.status === 409 && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === 1, `HTTP offset changed409 got${offChanged.status}`)
  console.log('C53_HTTP_OFFSET_SCOPE_REPLAY_CHANGED_NO_CASH_PASS')
  console.log('FIN_C5_HTTP PASS')
}
main().catch(e => { console.error('FIN_C5_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
