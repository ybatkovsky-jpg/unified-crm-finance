/** Actual HTTP authorization and idempotency for financial claim proposals. */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'

const database = new URL(process.env.DATABASE_URL ?? '')
const base = new URL(process.env.FIN_D2A_HTTP_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname))
assert(['127.0.0.1', 'localhost'].includes(base.hostname) && base.protocol === 'http:')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const now = new Date()
const password = randomBytes(24).toString('hex')

async function request(path: string, method: string, cookie: string | null, body?: unknown, key?: string) {
  const response = await fetch(new URL(path, base), { method, redirect: 'manual', headers: {
    ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(key ? { 'Idempotency-Key': key } : {}),
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: response.status, data: await response.json().catch(() => null), headers: response.headers }
}

async function main() {
  const hash = await hashPassword(password)
  const actors = new Map<string, { id: string; cookie: string }>()
  for (const [name, code] of [['manager', 'manager_designer'], ['director', 'director'], ['accountant', 'accountant'], ['other', 'manager_designer'], ['admin', 'admin']]) {
    const role = await db.role.upsert({ where: { code }, update: {}, create: { id: randomUUID(), code, name: code, updatedAt: now } })
    const email = `d2b-http-${name}@invalid`
    const user = await db.user.create({ data: { id: randomUUID(), email, name, passwordHash: hash, updatedAt: now } })
    await db.userRole.create({ data: { userId: user.id, roleId: role.id } })
    const login = await request('/api/auth/login', 'POST', null, { email, password })
    assert.equal(login.status, 200)
    const cookie = login.headers.get('set-cookie')?.match(/pro_session=[^;]+/)?.[0]
    assert(cookie)
    actors.set(name, { id: user.id, cookie })
  }
  const manager = actors.get('manager')!, director = actors.get('director')!, accountant = actors.get('accountant')!, outsider = actors.get('other')!, admin = actors.get('admin')!
  const project = await db.project.create({ data: { id: randomUUID(), externalNumber: 'D2B-HTTP', name: 'HTTP financial authorization', managerId: manager.id, updatedAt: now } })
  const created = await request('/api/claims', 'POST', manager.cookie, { projectId: project.id, caseType: 'NON_WARRANTY', reasonCode: 'DEFECT', description: 'Финансовое урегулирование', discoveredAt: now.toISOString().slice(0, 10), lines: [{ lineKind: 'ADDITIONAL_MATERIAL', amountKopecks: '12345', description: 'Замена материала' }] })
  assert.equal(created.status, 201)
  const claimPath = `/api/claims/${created.data.data.id}`
  assert.equal((await request(`${claimPath}/submit`, 'POST', manager.cookie, { expectedVersion: 1 })).status, 200)
  assert.equal((await request(`${claimPath}/approve`, 'POST', director.cookie, { expectedVersion: 2 })).status, 200)
  const endpoint = `${claimPath}/settlements`
  const input = { expectedClaimVersion: 3, lines: [{ claimLineId: created.data.data.lines[0].id, binding: { sourceMode: 'CLAIM_COST' } }] }
  const key = 'd2b-http-proposal-0001'
  assert.equal((await request(endpoint, 'POST', outsider.cookie, input, key)).status, 404)
  assert.equal((await request(endpoint, 'POST', accountant.cookie, input)).status, 400)
  const proposal = await request(endpoint, 'POST', accountant.cookie, input, key)
  assert.equal(proposal.status, 201)
  assert.equal(proposal.data.data.status, 'SUBMITTED')
  assert.equal(proposal.data.data.lines[0].amountKopecks, '12345')
  const replay = await request(endpoint, 'POST', accountant.cookie, input, key)
  assert.equal(replay.status, 200); assert.equal(replay.data.replayed, true); assert.equal(replay.data.data.id, proposal.data.data.id)
  const approve = `${endpoint}/${proposal.data.data.id}/approve`
  assert.equal((await request(approve, 'POST', accountant.cookie, { expectedVersion: 1 })).status, 403)
  assert.equal((await request(approve, 'POST', admin.cookie, { expectedVersion: 1 })).status, 403)
  assert.equal((await request(approve, 'POST', director.cookie, { expectedVersion: 2 })).status, 409)
  const approved = await request(approve, 'POST', director.cookie, { expectedVersion: 1 })
  assert.equal(approved.status, 200); assert.equal(approved.data.data.status, 'APPROVED'); assert.equal(approved.data.data.approvedBy, director.id)
  assert.equal((await request(`${claimPath}/cancel`, 'POST', manager.cookie, { expectedVersion: 3, reason: 'Отмена' })).status, 409)
  assert.equal((await request(endpoint, 'GET', outsider.cookie)).status, 404)
  const list = await request(endpoint, 'GET', accountant.cookie)
  assert.equal(list.status, 200); assert.equal(list.data.data.length, 1)
  assert.equal((await request(claimPath, 'GET', accountant.cookie)).data.data.settlementStatus, 'PENDING')
  const voidPath = `${endpoint}/${proposal.data.data.id}/void`
  assert.equal((await request(voidPath, 'POST', accountant.cookie, { expectedVersion: 2, reason: 'Изменение' })).status, 403)
  const voided = await request(voidPath, 'POST', director.cookie, { expectedVersion: 2, reason: 'Изменение основания' })
  assert.equal(voided.status, 200); assert.equal(voided.data.data.status, 'VOIDED'); assert.equal(voided.data.data.approvedBy, director.id)
  assert.equal((await request(`${claimPath}/cancel`, 'POST', manager.cookie, { expectedVersion: 3, reason: 'Отмена' })).status, 200)
  assert.equal(await db.financialCommand.count(), 0)
  console.log('D2B_HTTP_AUTHORIZATION_PASS: real session, proposal replay, missing key, scoped reads, admin/accountant review denied, director review, cancellation blocked until void, zero financial commands')
}

main().catch(error => { console.error(error instanceof Error ? error.message : 'HTTP verification failed'); process.exitCode = 1 })
  .finally(() => db.$disconnect())
