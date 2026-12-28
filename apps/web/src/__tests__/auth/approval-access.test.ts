import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { RoleCode } from '@/lib/auth/roles'
import type { SessionUser } from '@/lib/auth/session'
const { session, repo, approvalType } = vi.hoisted(() => ({
  approvalType: vi.fn(),
  session: { getSession: vi.fn() },
  repo: { findMany: vi.fn(), findById: vi.fn(), create: vi.fn(), decide: vi.fn() },
}))
vi.mock('@/lib/auth/session', () => session)
vi.mock('@/lib/db/prisma', () => ({ prisma: { approvalRequest: { findUnique: approvalType } } }))
vi.mock('@/lib/db/approvals', () => ({ approvals: repo }))
import { GET as list, POST as create } from '@/app/api/approvals/route'
import { GET as detail } from '@/app/api/approvals/[id]/route'
import { POST as decide } from '@/app/api/approvals/[id]/decide/route'
const user = (role: RoleCode): SessionUser => ({ id: 'real-user', name: 'Test', email: 'test@example.test', isActive: true, roleCodes: [role] })
const req = (body?: unknown) => new NextRequest('http://localhost/api/approvals', body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const params = () => ({ params: Promise.resolve({ id: 'approval-1' }) })
beforeEach(() => {
  vi.resetAllMocks()
  approvalType.mockResolvedValue({ type: 'payment' })
  repo.findMany.mockResolvedValue([])
  repo.findById.mockResolvedValue({ id: 'approval-1', requestedBy: 'other-user', decidedBy: null })
  repo.create.mockResolvedValue({ id: 'approval-1' })
  repo.decide.mockResolvedValue({ id: 'approval-1', status: 'approved' })
})
describe('approval access', () => {
  it('does not let an admin without director authority approve a client refund', async () => {
    session.getSession.mockResolvedValue(user('admin'))
    approvalType.mockResolvedValue({ type: 'client_refund' })
    expect((await decide(req({ decision: 'approved' }), params())).status).toBe(403)
    expect(repo.decide).not.toHaveBeenCalled()
  })
  it('requires a current session on all four operations', async () => {
    session.getSession.mockResolvedValue(null)
    expect((await list(req())).status).toBe(401)
    expect((await create(req({}))).status).toBe(401)
    expect((await detail(req(), params())).status).toBe(401)
    expect((await decide(req({}), params())).status).toBe(401)
    for (const fn of Object.values(repo)) expect(fn).not.toHaveBeenCalled()
  })
  it.each(['installer', 'technologist', 'manager_designer', 'supply', 'accountant', 'storekeeper'] as RoleCode[])('denies decisions by %s', async role => {
    session.getSession.mockResolvedValue(user(role))
    expect((await decide(req({ decision: 'approved' }), params())).status).toBe(403)
    expect(repo.decide).not.toHaveBeenCalled()
  })
  it.each(['admin', 'director'] as RoleCode[])('uses actual session identity for %s decisions', async role => {
    session.getSession.mockResolvedValue(user(role))
    expect((await decide(req({ decision: 'approved', decidedBy: 'other-user' }), params())).status).toBe(200)
    expect(repo.decide).toHaveBeenCalledWith('approval-1', expect.objectContaining({ decidedBy: 'real-user' }))
  })
  it('rejects invalid decision', async () => {
    session.getSession.mockResolvedValue(user('director'))
    expect((await decide(req({ decision: 'invalid' }), params())).status).toBe(400)
    expect(repo.decide).not.toHaveBeenCalled()
  })
  it('uses the session requester and ignores client notification recipient', async () => {
    session.getSession.mockResolvedValue(user('supply'))
    expect((await create(req({ type: 'payment', entityId: 'invoice-1', requestedBy: 'other-user', notifyUserId: 'other-user' }))).status).toBe(201)
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ requestedBy: 'real-user' }))
    expect(repo.create.mock.calls[0][0]).not.toHaveProperty('notifyUserId')
  })
  it.each([null, {}, { type: 'other', entityId: 'invoice-1' }, { type: 'payment', entityId: 1 }, { type: 'payment', entityId: ' ' }, { type: 'payment', entityId: 'invoice-1', comment: 123 }])('rejects invalid approval payload %j', async body => {
    session.getSession.mockResolvedValue(user('supply'))
    expect((await create(req(body))).status).toBe(400)
    expect(repo.create).not.toHaveBeenCalled()
  })
  it('derives project scope from the current manager, not the payload', async () => {
    session.getSession.mockResolvedValue(user('manager_designer'))
    expect((await create(req({ type: 'payment', entityId: 'invoice-1', projectManagerId: 'other-user' }))).status).toBe(201)
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ projectManagerId: 'real-user' }))
  })
  it('returns 409 for conflicting approval creation', async () => {
    session.getSession.mockResolvedValue(user('supply'))
    repo.create.mockRejectedValue(Object.assign(new Error('duplicate'), { statusCode: 409 }))
    expect((await create(req({ type: 'payment', entityId: 'invoice-1' }))).status).toBe(409)
  })
  it('filters non-director list and denies unrelated detail', async () => {
    session.getSession.mockResolvedValue(user('supply'))
    expect((await list(req())).status).toBe(200)
    expect(repo.findMany).toHaveBeenCalledWith(expect.objectContaining({ participantId: 'real-user' }))
    const foreign=await detail(req(),params())
    expect(foreign.status).toBe(404)
    expect(repo.findById).toHaveBeenCalledWith('approval-1','real-user')
    repo.findById.mockResolvedValueOnce(null)
    const missing=await detail(req(),{params:Promise.resolve({id:'missing'})})
    expect(missing.status).toBe(404)
    expect(await foreign.json()).toEqual(await missing.json())
  })
  it.each(['requestedBy','decidedBy'])('allows participant by %s',async field=>{
    session.getSession.mockResolvedValue(user('supply'))
    repo.findById.mockResolvedValue({id:'approval-1',requestedBy:'other-user',decidedBy:null,[field]:'real-user'})
    expect((await detail(req(),params())).status).toBe(200)
    expect(repo.findById).toHaveBeenCalledWith('approval-1','real-user')
  })
  it('allows director to read pending requests from others', async () => {
    session.getSession.mockResolvedValue(user('director'))
    expect((await detail(req(), params())).status).toBe(200)
    expect((await list(req())).status).toBe(200)
    expect(repo.findMany).toHaveBeenCalledWith(expect.objectContaining({ participantId: undefined }))
  })
  it('denies list and create outside procurement', async () => {
    session.getSession.mockResolvedValue(user('installer'))
    expect((await list(req())).status).toBe(403)
    expect((await create(req({}))).status).toBe(403)
    expect(repo.findMany).not.toHaveBeenCalled()
    expect(repo.create).not.toHaveBeenCalled()
  })
})
