import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { SessionUser } from '@/lib/auth/session'
import type { RoleCode } from '@/lib/auth/roles'

const { db, session } = vi.hoisted(() => ({
  db: {
    transaction: { findMany: vi.fn() },
    budget: { findMany: vi.fn() },
    cashFlowPayment: { findMany: vi.fn() },
  },
  session: { getSession: vi.fn() },
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))
vi.mock('@/lib/auth/session', () => session)

import { GET as pnl } from '@/app/api/accounting/pnl/route'
import { GET as planFact } from '@/app/api/accounting/plan-fact/route'
import { GET as cashflow } from '@/app/api/accounting/cashflow/route'

const routes = [
  { path: 'pnl', get: pnl },
  { path: 'plan-fact', get: planFact },
  { path: 'cashflow', get: cashflow },
]

const makeUser = (roleCodes: RoleCode[]): SessionUser => ({
  id: 'test-user', email: 'accounting@example.test', name: 'Тест', roleCodes, isActive: true,
})

beforeEach(() => {
  vi.resetAllMocks()
  db.transaction.findMany.mockResolvedValue([])
  db.budget.findMany.mockResolvedValue([])
  db.cashFlowPayment.findMany.mockResolvedValue([])
})

describe.each(routes)('GET accounting/$path', ({ path, get }) => {
  const request = () => new NextRequest('http://localhost/api/accounting/' + path + '?period=2026-01')
  const noDataAccess = () => {
    expect(db.transaction.findMany).not.toHaveBeenCalled()
    expect(db.budget.findMany).not.toHaveBeenCalled()
    expect(db.cashFlowPayment.findMany).not.toHaveBeenCalled()
  }

  it('401 без действующей сессии, в том числе для отключённого пользователя', async () => {
    session.getSession.mockResolvedValue(null)
    expect((await get(request())).status).toBe(401)
    noDataAccess()
  })

  it.each((['manager_designer', 'technologist', 'supply', 'installer', 'storekeeper'] as RoleCode[]))(
    '403 для %s без чтения финансовых данных',
    async (role) => {
      session.getSession.mockResolvedValue(makeUser([role]))
      expect((await get(request())).status).toBe(403)
      noDataAccess()
    }
  )

  it.each((['admin', 'director', 'accountant'] as RoleCode[]))('200 для %s', async (role) => {
    session.getSession.mockResolvedValue(makeUser([role]))
    const res = await get(request())
    expect(res.status).toBe(200)
    expect((await res.json()).data).toBeDefined()
    expect(db.transaction.findMany).toHaveBeenCalledTimes(1)
  })

  it('учитывает объединение ролей', async () => {
    session.getSession.mockResolvedValue(makeUser(['storekeeper', 'accountant']))
    expect((await get(request())).status).toBe(200)
  })
})
