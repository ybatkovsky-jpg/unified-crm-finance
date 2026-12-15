import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { SessionUser } from '@/lib/auth/session'
import type { RoleCode } from '@/lib/auth/roles'

const { session, repo } = vi.hoisted(() => ({
  session: { getSession: vi.fn() },
  repo: { create: vi.fn(), findById: vi.fn(), update: vi.fn(), softDelete: vi.fn() },
}))
vi.mock('@/lib/auth/session', () => session)
vi.mock('@/lib/db/transactions', () => ({ transactions: repo }))
import { POST as create } from '@/app/api/transactions/route'
import { PATCH as patch, DELETE as remove } from '@/app/api/transactions/[id]/route'
const req = (body: unknown, method = 'POST') => new NextRequest('http://localhost/api/transactions', { method, headers: { 'Content-Type': 'application/json' }, ...(body === null ? {} : { body: JSON.stringify(body) }) })
const params = () => ({ params: Promise.resolve({ id: 'tx-1' }) })
const user = (role: RoleCode): SessionUser => ({ id: 'real-user', name: 'Test', email: 'test@example.test', isActive: true, roleCodes: [role] })
const manual = { id: 'tx-1', createdBy: 'real-user', source: 'manual', invoiceId: null, paymentType: null, externalId: null }
const valid = { categoryId: 'cat', date: '2026-12-15', amount: 100.25, type: 'expense' }
beforeEach(() => {
  vi.resetAllMocks()
  session.getSession.mockResolvedValue(user('accountant'))
  repo.findById.mockResolvedValue(manual)
  repo.create.mockResolvedValue(manual)
  repo.update.mockResolvedValue(manual)
  repo.softDelete.mockResolvedValue(manual)
})
describe('generic finance mutations', () => {
  it.each(['manager_designer', 'supply', 'installer', 'technologist', 'storekeeper'] as RoleCode[])('rejects all mutations by %s', async role => {
    session.getSession.mockResolvedValue(user(role))
    expect((await create(req(valid))).status).toBe(403)
    expect((await patch(req({ amount: 2 }, 'PATCH'), params())).status).toBe(403)
    expect((await remove(req(null, 'DELETE'), params())).status).toBe(403)
    expect(repo.create).not.toHaveBeenCalled()
    expect(repo.findById).not.toHaveBeenCalled()
  })
  it.each([{ invoiceId: 'invoice' }, { source: 'import' }, { source: 'invoice_payment' }, { paymentType: 'final' }, { externalId: 'forged' }])('rejects forged specialized fields %j', async fields => {
    expect((await create(req({ ...valid, ...fields }))).status).toBe(409)
    expect((await patch(req(fields, 'PATCH'), params())).status).toBe(409)
    expect(repo.create).not.toHaveBeenCalled()
    expect(repo.update).not.toHaveBeenCalled()
  })
  it.each([{ source: 'import' }, { source: 'invoice_payment' }, { invoiceId: 'invoice' }, { paymentType: 'final' }, { externalId: 'bank-id' }])('protects linked transaction %j', async fields => {
    repo.findById.mockResolvedValue({ ...manual, ...fields })
    expect((await patch(req({ amount: 2 }, 'PATCH'), params())).status).toBe(409)
    expect((await remove(req(null, 'DELETE'), params())).status).toBe(409)
    expect(repo.update).not.toHaveBeenCalled()
    expect(repo.softDelete).not.toHaveBeenCalled()
  })
  it.each([0, -1, 0.001, '123'])('rejects invalid amount %j', async amount => {
    expect((await create(req({ ...valid, amount }))).status).toBe(400)
    expect((await patch(req({ amount }, 'PATCH'), params())).status).toBe(400)
    expect(repo.create).not.toHaveBeenCalled()
    expect(repo.update).not.toHaveBeenCalled()
  })
  it('allows ordinary manual operations by an accountant', async () => {
    expect((await create(req(valid))).status).toBe(201)
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'manual', invoiceId: null, paymentType: null, createdBy: 'real-user' }))
    expect((await patch(req({ amount: 2 }, 'PATCH'), params())).status).toBe(400)
    expect((await remove(req(null, 'DELETE'), params())).status).toBe(400)
    expect((await patch(req({ amount: 2,reason:'Исправление' }, 'PATCH'), params())).status).toBe(200)
    expect(repo.update).toHaveBeenCalledWith('tx-1',{amount:2},{actorId:'real-user',admin:false,reason:'Исправление'})
    expect((await remove(req({reason:'Дубликат'}, 'DELETE'), params())).status).toBe(200)
    expect(repo.softDelete).toHaveBeenCalledWith('tx-1',{actorId:'real-user',admin:false,reason:'Дубликат'})
  })
})
