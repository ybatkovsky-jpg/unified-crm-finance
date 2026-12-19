import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  hasLiveLeadership: vi.fn(),
  lockUserAdministration: vi.fn(),
  saveProgram: vi.fn(),
  publishProgram: vi.fn(),
  assignPublishedPrograms: vi.fn(),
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
vi.mock('@/lib/db/prisma', () => ({ prisma: { $transaction: (fn: (tx: object) => unknown) => fn({}) } }))
vi.mock('@/lib/db/learning', () => ({
  ...mocks, acknowledge: vi.fn(), learningOverview: vi.fn(), previewPublication: vi.fn(), saveAnswers: vi.fn(), startAttempt: vi.fn(),
}))
vi.mock('@/lib/api/error-mapping', () => ({ mapErrorToResponse: () => new Response(null, { status: 500 }) }))
import { POST } from '@/app/api/learning/route'
const request = (action: string) => new Request('http://localhost/api/learning', { method: 'POST', body: JSON.stringify({ action, id: 'p', userId: 'u', program: {} }) })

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
