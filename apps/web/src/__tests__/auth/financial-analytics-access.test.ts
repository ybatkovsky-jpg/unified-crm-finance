import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { SessionUser } from '@/lib/auth/session'
import type { RoleCode } from '@/lib/auth/roles'

const { db, session } = vi.hoisted(() => ({
  db: {
    transaction: { findMany: vi.fn() },
    budget: { findMany: vi.fn() },
    cashFlowPayment: { findMany: vi.fn() },
    project: { findUnique: vi.fn() },
  },
  session: { getSession: vi.fn() },
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))
vi.mock('@/lib/auth/session', () => session)

import { GET as budget } from '@/app/api/analytics/budget-vs-actual/route'
import { GET as cashflow } from '@/app/api/analytics/cashflow/route'
import { GET as transactions } from '@/app/api/analytics/transactions-summary/route'

const user = (...roleCodes: RoleCode[]): SessionUser => ({
  id: 'manager-1', email: 'test@example.test', name: 'Тест', roleCodes, isActive: true,
})
const request = (path: string) => new NextRequest('http://localhost/api/' + path)
const reports = [
  { path: 'analytics/budget-vs-actual?projectId=project-1', get: budget },
  { path: 'analytics/cashflow?projectId=project-1', get: cashflow },
  { path: 'analytics/transactions-summary?projectId=project-1', get: transactions },
]
beforeEach(() => {
  vi.resetAllMocks()
  db.transaction.findMany.mockResolvedValue([])
  db.budget.findMany.mockResolvedValue([])
  db.cashFlowPayment.findMany.mockResolvedValue([])
  db.project.findUnique.mockResolvedValue({ managerId: 'manager-1' })
})
describe.each(reports)('$path', ({ path, get }) => {
  const noRead = () => {
    expect(db.project.findUnique).not.toHaveBeenCalled()
    expect(db.budget.findMany).not.toHaveBeenCalled()
    expect(db.transaction.findMany).not.toHaveBeenCalled()
    expect(db.cashFlowPayment.findMany).not.toHaveBeenCalled()
  }
  it('401 без сессии', async () => {
    session.getSession.mockResolvedValue(null)
    expect((await get(request(path))).status).toBe(401)
    noRead()
  })
  it.each(['technologist', 'installer', 'storekeeper'] as RoleCode[])('403 для %s до чтения данных', async (role) => {
    session.getSession.mockResolvedValue(user(role))
    expect((await get(request(path))).status).toBe(403)
    noRead()
  })
  it.each(['admin', 'director', 'accountant', 'supply', 'manager_designer'] as RoleCode[])('200 для %s', async (role) => {
    session.getSession.mockResolvedValue(user(role))
    expect((await get(request(path))).status).toBe(200)
  })
})
it('не раскрывает бюджет чужого проекта менеджеру', async () => {
  session.getSession.mockResolvedValue(user('manager_designer'))
  db.project.findUnique.mockResolvedValue({ managerId: 'other-manager' })
  expect((await budget(request(reports[0].path))).status).toBe(403)
  expect(db.budget.findMany).not.toHaveBeenCalled()
  expect(db.transaction.findMany).not.toHaveBeenCalled()
})
it('сохраняет фильтр владельца в финансовой аналитике', async () => {
  session.getSession.mockResolvedValue(user('manager_designer'))
  expect((await cashflow(request(reports[1].path))).status).toBe(200)
  expect(db.cashFlowPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ Project: { managerId: 'manager-1' }, projectId: 'project-1' }),
  }))
  expect((await transactions(request(reports[2].path))).status).toBe(200)
  expect(db.transaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ Project: { managerId: 'manager-1' }, projectId: 'project-1' }),
  }))
})
