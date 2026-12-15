import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { SessionUser } from '@/lib/auth/session'
import type { RoleCode } from '@/lib/auth/roles'

const { session, statements } = vi.hoisted(() => ({
  session: { getSession: vi.fn() },
  statements: { findById: vi.fn(), delete: vi.fn(), list:vi.fn() },
}))
vi.mock('@/lib/auth/session', () => session)
vi.mock('@/lib/db/bank-statements', () => ({ bankStatements: statements }))
import { GET, DELETE } from '@/app/api/finance/statements/[id]/route'
import { GET as list } from '@/app/api/finance/statements/route'

const user = (...roleCodes: RoleCode[]): SessionUser => ({
  id: 'test-user', email: 'test@example.test', name: 'Тест', roleCodes, isActive: true,
})
const request = () => new NextRequest('http://localhost/api/finance/statements/test-statement')
const params = () => ({ params: Promise.resolve({ id: 'test-statement' }) })

beforeEach(() => {
  vi.resetAllMocks()
  statements.findById.mockResolvedValue({ id: 'test-statement' })
  statements.list.mockResolvedValue([])
})

describe('bank statement access', () => {
  it('401 without current session', async () => {
    session.getSession.mockResolvedValue(null)
    expect((await GET(request(), params())).status).toBe(401)
    expect(statements.findById).not.toHaveBeenCalled()
  })
  it.each(['technologist', 'installer', 'storekeeper','supply','manager_designer'] as RoleCode[])('403 for %s', async role => {
    session.getSession.mockResolvedValue(user(role))
    expect((await GET(request(), params())).status).toBe(403)
    expect(statements.findById).not.toHaveBeenCalled()
    expect((await list(request())).status).toBe(403)
    expect(statements.list).not.toHaveBeenCalled()
  })
  it.each(['admin', 'director', 'accountant'] as RoleCode[])('200 for finance role %s', async role => {
    session.getSession.mockResolvedValue(user(role))
    expect((await GET(request(), params())).status).toBe(200)
    expect(statements.findById).toHaveBeenCalledWith('test-statement')
    expect((await list(request())).status).toBe(200)
  })
  it('404 for absent statement', async () => {
    session.getSession.mockResolvedValue(user('accountant'))
    statements.findById.mockResolvedValue(null)
    expect((await GET(request(), params())).status).toBe(404)
  })
  it('delete remains admin-only', async () => {
    session.getSession.mockResolvedValue(user('accountant'))
    expect((await DELETE(request(), params())).status).toBe(403)
    expect(statements.delete).not.toHaveBeenCalled()
  })
})
