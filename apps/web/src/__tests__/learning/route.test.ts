import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  hasLiveLeadership: vi.fn(),
  lockUserAdministration: vi.fn(),
  saveProgram: vi.fn(),
  publishProgram: vi.fn(),
  assignPublishedPrograms: vi.fn(),
  bulkAssign: vi.fn(),
  transaction: vi.fn(async (fn: (tx: object) => unknown) => fn({})),
}))
vi.mock('@/lib/auth/session', () => ({ getSession: mocks.getSession }))
vi.mock('@/lib/auth/permissions', () => ({
  requireSectionAccess: () => null,
  requireSectionWrite: () => null,
  isAdminOrDirector: (session: { roleCodes: string[] }) => session.roleCodes.some(r => r === 'admin' || r === 'director'),
}))
vi.mock('@/lib/auth/user-mutation', () => ({
  hasLiveLeadership: mocks.hasLiveLeadership,
  lockUserAdministration: mocks.lockUserAdministration,
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: { $transaction: mocks.transaction } }))
vi.mock('@/lib/db/learning', () => ({
  ...mocks, acknowledge: vi.fn(), learningOverview: vi.fn(), previewPublication: vi.fn(), saveAnswers: vi.fn(), startAttempt: vi.fn(),
}))
vi.mock('@/lib/api/error-mapping', () => ({ mapErrorToResponse: () => new Response(null, { status: 500 }) }))
import { POST } from '@/app/api/learning/route'
const request = (action: string) => new Request('http://localhost/api/learning', { method: 'POST', body: JSON.stringify({ action, id: 'p', userId: 'u', userIds: ['a', 'b'], program: {} }) })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.hasLiveLeadership.mockResolvedValue(true)
  mocks.saveProgram.mockResolvedValue({ id: 'p' })
  mocks.publishProgram.mockResolvedValue(0)
  mocks.assignPublishedPrograms.mockResolvedValue(0)
})

describe('learning management route', () => {
  it.each(['create', 'publish', 'assign', 'sales-draft-v2'])('denies manager action %s', async action => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: ['manager_designer'] })
    expect((await POST(request(action))).status).toBe(403)
    expect(mocks.saveProgram).not.toHaveBeenCalled()
    expect(mocks.publishProgram).not.toHaveBeenCalled()
    expect(mocks.assignPublishedPrograms).not.toHaveBeenCalled()
  })
  it.each(['create', 'publish', 'assign'])('denies stale leadership for %s', async action => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: ['director'] })
    mocks.hasLiveLeadership.mockResolvedValue(false)
    expect((await POST(request(action))).status).toBe(403)
    expect(mocks.saveProgram).not.toHaveBeenCalled()
    expect(mocks.publishProgram).not.toHaveBeenCalled()
    expect(mocks.assignPublishedPrograms).not.toHaveBeenCalled()
  })
  it.each(['admin', 'director'])('allows live %s to import v2 only as draft', async role => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: [role] })
    expect((await POST(request('sales-draft-v2'))).status).toBe(201)
    expect(mocks.saveProgram).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ version: 2 }), 'u')
    expect(mocks.publishProgram).not.toHaveBeenCalled()
    expect(mocks.assignPublishedPrograms).not.toHaveBeenCalled()
  })
  it.each(['admin', 'director'])('allows live %s to create, publish and assign', async role => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: [role] })
    expect((await POST(request('create'))).status).toBe(201)
    expect((await POST(request('publish'))).status).toBe(200)
    expect((await POST(request('assign'))).status).toBe(200)
    expect(mocks.saveProgram).toHaveBeenCalledTimes(1)
    expect(mocks.publishProgram).toHaveBeenCalledTimes(1)
    expect(mocks.assignPublishedPrograms).toHaveBeenCalledTimes(1)
  })
})

describe('bulk management route', () => {
  const actions = ['preview-bulk-assign', 'assign-bulk']
  it.each(actions)('denies manager %s', async action => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: ['manager_designer'] })
    expect((await POST(request(action))).status).toBe(403)
    expect(mocks.bulkAssign).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
  it.each(actions.flatMap(action => ['admin', 'director'].map(role => ({ action, role }))))('denies stale $role for $action', async ({ action, role }) => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: [role] })
    mocks.hasLiveLeadership.mockResolvedValue(false)
    expect((await POST(request(action))).status).toBe(403)
    expect(mocks.bulkAssign).not.toHaveBeenCalled()
  })
  it.each(actions.flatMap(action => ['admin', 'director'].map(role => ({ action, role }))))('allows live $role for $action', async ({ action, role }) => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: [role] })
    const summary = { assigned: 2, skipped: 0, usersWithoutNew: 0, users: [] }
    mocks.bulkAssign.mockResolvedValueOnce(summary)
    const response = await POST(request(action))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(summary)
    expect(mocks.bulkAssign).toHaveBeenCalledWith(expect.anything(), ['a', 'b'], 'u', action === 'preview-bulk-assign')
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.lockUserAdministration.mock.invocationCallOrder[0]).toBeLessThan(mocks.hasLiveLeadership.mock.invocationCallOrder[0])
    expect(mocks.hasLiveLeadership.mock.invocationCallOrder[0]).toBeLessThan(mocks.bulkAssign.mock.invocationCallOrder[0])
    expect(mocks.publishProgram).not.toHaveBeenCalled()
  })
  it('returns an error when the transaction callback rejects', async () => {
    mocks.getSession.mockResolvedValue({ id: 'u', roleCodes: ['admin'] })
    mocks.bulkAssign.mockRejectedValueOnce(new Error('second user failure'))
    expect((await POST(request('assign-bulk'))).status).toBe(500)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
  })
})
