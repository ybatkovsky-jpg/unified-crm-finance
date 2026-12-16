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
    where: expect.objectContaining({ Project: { deletedAt:null, managerId: 'manager-1' }, projectId: 'project-1' }),
  }))
  expect((await transactions(request(reports[2].path))).status).toBe(200)
  expect(db.transaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ Project: { deletedAt:null, managerId: 'manager-1' }, projectId: 'project-1' }),
  }))
})

it('supply sees active projects, not organizational balances', async () => {
  session.getSession.mockResolvedValue(user('supply'))
  expect((await cashflow(request('analytics/cashflow'))).status).toBe(200)
  expect(db.cashFlowPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({Project:{deletedAt:null}})}))
  expect((await transactions(request('analytics/transactions-summary'))).status).toBe(200)
  const where=db.transaction.findMany.mock.calls[0][0].where
  expect(where).toMatchObject({Project:{deletedAt:null},deletedAt:null,status:'confirmed'})
  expect(where).not.toHaveProperty('OR')
})
it('accountant sees organization and active project totals', async()=>{
  session.getSession.mockResolvedValue(user('accountant'))
  expect((await transactions(request('analytics/transactions-summary'))).status).toBe(200)
  expect(db.transaction.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({OR:[{projectId:null},{Project:{deletedAt:null}}],status:'confirmed'})}))
  expect((await cashflow(request('analytics/cashflow'))).status).toBe(200)
  expect(db.cashFlowPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({OR:[{projectId:null},{Project:{deletedAt:null}}]})}))
})
it.each(['0','-1','37','1.5','NaN','1abc'])('rejects invalid cashflow months %s',async months=>{
  session.getSession.mockResolvedValue(user('accountant'))
  expect((await cashflow(request('analytics/cashflow?months='+months))).status).toBe(400)
  expect(db.cashFlowPayment.findMany).not.toHaveBeenCalled()
})

it('sums confirmed transactions in exact kopecks without float drift',async()=>{
 session.getSession.mockResolvedValue(user('accountant'))
 db.transaction.findMany.mockResolvedValue([
  {id:'a',type:'income',amount:0.1,Category:{name:'A'}},
  {id:'b',type:'income',amount:0.2,Category:{name:'B'}},
  {id:'c',type:'expense',amount:0.1,Category:{name:'B'}},
 ])
 const result=await (await transactions(request('analytics/transactions-summary'))).json()
 expect(result.summary).toMatchObject({totalIncome:0.3,totalExpense:0.1,netAmount:0.2,transactionCount:3})
})
it('sums planned cashflow in exact kopecks across months',async()=>{
 session.getSession.mockResolvedValue(user('accountant'))
 db.cashFlowPayment.findMany.mockResolvedValue([
  {type:'income',amount:0.1,date:new Date(2026,0,1)},
  {type:'income',amount:0.2,date:new Date(2026,1,1)},
  {type:'expense',amount:0.1,date:new Date(2026,1,1)},
 ])
 const result=await (await cashflow(request('analytics/cashflow'))).json()
 expect(result.summary).toMatchObject({totalIncome:0.3,totalExpense:0.1,netCashFlow:0.2})
})
