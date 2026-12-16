import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findProject: vi.fn(), findOperations: vi.fn() }))
vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    project: { findFirst: mocks.findProject },
    transaction: { findMany: mocks.findOperations },
  },
}))

// Finance aggregation is tested against an injected DB, not JWT/session parsing.
// warehouseIssueSelect now imports the BOM authorization guard transitively.
vi.mock('@/lib/auth/session', () => ({ getSession: vi.fn() }))

import { getOrderFinances } from '@/lib/db/order-finances'

it('показывает фактические оплаты и остаток частично оплаченного счёта', async () => {
  mocks.findProject.mockResolvedValue({
    contractAmount: 100000,
    currency: 'RUB',
    managerId: 'manager-1',
    Delivery: [],
    Installation: [],
    DesignerBonus: null,
    Invoice: [
      { id: 'invoice-1', number: '104', totalAmount: 55000, paidAt: null, Transaction: [{ amount: 30000 }], Counterparty: { name: 'Партнёр' } },
      { id: 'invoice-2', number: '105', totalAmount: 16000, status: 'cancelled', Transaction: [], Counterparty: { name: 'Партнёр' } },
    ],
  })
  mocks.findOperations.mockResolvedValue([
    { type: 'income', amount: 70000 },
    { type: 'expense', invoiceId: 'invoice-1', amount: 30000 },
  ])

  const result = await getOrderFinances('project-1')

  expect(result?.data).toMatchObject({
    received: 70000,
    spent: 30000,
    receivable: 30000,
    payable: 25000,
    cashResult: 40000,
    bills: [{ id: 'invoice-1', outstanding: 25000 }],
  })
  expect(mocks.findOperations).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ deletedAt: null, status: 'confirmed' }),
  }))
})

it('reconciles multiple linked payments independently of unlinked project expenses', async () => {
  mocks.findProject.mockResolvedValue({
    contractAmount: 0.31, currency: 'RUB', managerId: 'm', Delivery: [], Installation: [], DesignerBonus: null,
    Invoice: [
      {id:'partial',number:'1',status:'approved',paidAt:null,totalAmount:0.31,Transaction:[{amount:0.1},{amount:0.2}],Counterparty:{name:'A'}},
      {id:'settled',number:'2',status:'approved',paidAt:new Date(),totalAmount:0.3,Transaction:[{amount:0.1},{amount:0.2}],Counterparty:{name:'B'}},
      {id:'cancelled',number:'3',status:'cancelled',paidAt:null,totalAmount:9,Transaction:[],Counterparty:{name:'C'}},
    ],
  })
  mocks.findOperations.mockResolvedValue([
    {type:'income',amount:0.1},{type:'income',amount:0.2},
    {type:'expense',amount:0.1,invoiceId:'partial'},{type:'expense',amount:0.2,invoiceId:'partial'},
    {type:'expense',amount:0.1,invoiceId:'settled'},{type:'expense',amount:0.2,invoiceId:'settled'},
    {type:'expense',amount:0.5,invoiceId:null},
  ])
  const result=await getOrderFinances('p')
  expect(result?.data).toMatchObject({received:0.3,receivable:0.01,overpayment:0,spent:1.1,payable:0.01,cashResult:-0.8,bills:[{id:'partial',outstanding:0.01}],invoicePaymentMismatches:[]})
  expect(mocks.findProject).toHaveBeenLastCalledWith(expect.objectContaining({where:{id:'p',deletedAt:null},select:expect.objectContaining({Invoice:expect.objectContaining({select:expect.objectContaining({Transaction:{where:{type:'expense',status:'confirmed',deletedAt:null},select:{amount:true}}})})})}))
})
it('reports overpayment without negative receivable and exposes inconsistent legacy paid marker', async () => {
  mocks.findProject.mockResolvedValue({
    contractAmount:0.2,currency:'RUB',managerId:'m',Delivery:[],Installation:[],DesignerBonus:null,
    Invoice:[{id:'legacy',number:'1',status:'paid',paidAt:new Date(),totalAmount:0.3,Transaction:[],Counterparty:{name:'A'}}],
  })
  mocks.findOperations.mockResolvedValue([{type:'income',amount:0.3}])
  expect((await getOrderFinances('p'))?.data).toMatchObject({receivable:0,overpayment:0.1,payable:0.3,invoicePaymentMismatches:[{refId:'legacy',confirmedPaid:0,outstanding:0.3}],result:{expense:0.3}})
})
it('rejects project finance aggregates outside exact JSON range', async () => {
  mocks.findProject.mockResolvedValue({contractAmount:1,currency:'RUB',managerId:'m',Delivery:[],Installation:[],DesignerBonus:null,Invoice:[]})
  mocks.findOperations.mockResolvedValue(Array.from({length:10},()=>({type:'income',amount:9999999999999.99})))
  await expect(getOrderFinances('p')).rejects.toThrow(/exact numeric range/)
})
it('returns no balances for deleted or missing project',async()=>{
  mocks.findProject.mockResolvedValue(null)
  expect(await getOrderFinances('deleted')).toBeNull()
  expect(mocks.findProject).toHaveBeenLastCalledWith(expect.objectContaining({where:{id:'deleted',deletedAt:null}}))
})

it('uses the supplied transaction client for all finance reads',async()=>{
 const project={contractAmount:1,currency:'RUB',managerId:'m',Delivery:[],Installation:[],DesignerBonus:null,Invoice:[]}
 const db={project:{findFirst:vi.fn().mockResolvedValue(project)},transaction:{findMany:vi.fn().mockResolvedValue([{type:'income',amount:1}])}}
 mocks.findProject.mockClear();mocks.findOperations.mockClear()
 expect((await getOrderFinances('p',db as unknown as NonNullable<Parameters<typeof getOrderFinances>[1]>))?.data.receivable).toBe(0)
 expect(db.project.findFirst).toHaveBeenCalledOnce()
 expect(db.transaction.findMany).toHaveBeenCalledOnce()
 expect(mocks.findProject).not.toHaveBeenCalled()
 expect(mocks.findOperations).not.toHaveBeenCalled()
})
