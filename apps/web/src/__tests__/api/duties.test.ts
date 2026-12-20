import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), load: vi.fn(), change: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ getSession: mocks.session }))
vi.mock('@/lib/db/duties', () => ({ duties: mocks.load, changeDuties: mocks.change }))
import { GET, POST } from '@/app/api/org/duties/route'

const url = 'http://localhost/api/org/duties'
const post = () => POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'cancel', createdBy: 'other' }) }))

describe('Доступ к функциям', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.session.mockResolvedValue({ id: 'employee', roleCodes: ['installer'] })
  })
  it('requires authentication', async () => {
    mocks.session.mockResolvedValue(null)
    expect((await GET(new Request(url))).status).toBe(401)
    expect((await post()).status).toBe(401)
  })
  it('limits the view to the session identity and does not allow assignment changes', async () => {
    expect((await GET(new Request(url + '?userId=other'))).status).toBe(200)
    expect(mocks.load).toHaveBeenCalledWith('employee', ['installer'], false)
    expect((await GET(new Request(url + '?manage=1'))).status).toBe(403)
    expect((await post()).status).toBe(403)
    expect(mocks.change).not.toHaveBeenCalled()
  })
  it('uses the director session for change history', async () => {
    mocks.session.mockResolvedValue({ id: 'director', roleCodes: ['director'] })
    expect((await post()).status).toBe(200)
    expect(mocks.change).toHaveBeenCalledWith('director', expect.anything())
  })
})
