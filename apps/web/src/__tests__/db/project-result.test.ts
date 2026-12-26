import { expect, it } from 'vitest'
import { projectResult, projectResultKopecks } from '@/lib/finance/project-result'

const date = new Date('2026-12-10')
const entry = (type: string, amount: number, invoiceId: string | null = null) =>
  ({ type, amount, invoiceId, date, source: 'manual', externalId: null })

it('учитывает выплату по обязательству дизайнера один раз и только у своего бонуса', () => {
  const payout = (amount: number, id = 'bonus-1') => ({
    ...entry('expense', amount), source: 'performer_payout',
    performerPayoutLedger: { costEvent: { sourceType: 'DESIGNER_BONUS_EARNED', sourceId: 'designer-bonus:' + id } },
  })
  const project = {
    Invoice: [], Delivery: [], Installation: [],
    DesignerBonus: { id: 'bonus-1', amount: 10000, status: 'paid', paidAt: date },
  }
  const payments = [entry('income', 100000), entry('expense', 65000), payout(4000), payout(6000)]
  expect(projectResult({ ...project, Transaction: payments })).toMatchObject({
    expense: 75000, profit: 25000, margin: 25, expenseBreakdown: { designerBonus: 0 },
  })
  expect(projectResult({ ...project, Transaction: [payout(4000), payout(1000, 'other')] })).toMatchObject({
    expense: 11000, expenseBreakdown: { designerBonus: 6000 },
  })
  const earlier = { ...payout(10000), date: new Date('2026-11-30') }
  expect(projectResult({ ...project, Transaction: [earlier] }, {
    start: new Date('2026-12-01'), end: new Date('2026-12-31'),
  }).expense).toBe(0)
})

it('складывает проведённые и отдельные расходы, не повторяя оплаченные счета', () => {
  const result = projectResult({
    Transaction: [entry('income', 240000), entry('expense', 100000, 'invoice-1'), entry('expense', 50000)],
    Invoice: [{ id: 'invoice-1', totalAmount: 100000, paidAt: date }],
    Delivery: [
      { id: 'delivery-1', cost: 20000, status: 'delivered', actualDate: date },
      { id: 'delivery-2', cost: 10000, status: 'pending', actualDate: null },
    ],
    Installation: [{ id: 'installation-1', cost: 10000, status: 'completed', actualEndDate: date }],
    DesignerBonus: { id: 'bonus-1', amount: 24000, status: 'paid', paidAt: date },
  })

  expect(result).toMatchObject({
    income: 240000, expense: 204000, profit: 36000, margin: 15,
    expenseBreakdown: { ledger: 150000, invoiceFallback: 0, delivery: 20000, installation: 10000, designerBonus: 24000 },
  })
})

it('не возвращает оплату из другого периода через итоговую отметку счёта', () => {
  const result = projectResult({
    Transaction: [entry('expense', 50, 'invoice-1')],
    Invoice: [{ id: 'invoice-1', totalAmount: 50, paidAt: new Date('2027-01-01') }],
    Delivery: [], Installation: [], DesignerBonus: null,
  }, { start: new Date('2027-01-01'), end: new Date('2027-01-31') })
  expect(result.expense).toBe(0)
})

it('учитывает стоимость выданного со склада количества без повторного учёта закупки по этому заказу', () => {
  const rows = [
    { id: 'hinges', bomItemId: 'hinges-bom', quantity: 12, unitCost: 350, createdAt: date },
    { id: 'boards', bomItemId: 'boards-bom', quantity: 2, unitCost: 4200, createdAt: date },
    { id: 'invoiced', bomItemId: 'invoiced-bom', quantity: 3, unitCost: 100, createdAt: date },
    { id: 'older', bomItemId: 'older-bom', quantity: 10, unitCost: null, createdAt: new Date('2026-11-30') },
    { id: 'unpriced', bomItemId: null, quantity: 1, unitCost: null, createdAt: date },
  ]
  const result = projectResult({
    Transaction: [entry('income', 118000), entry('expense', 48600, 'invoice-1')],
    Invoice: [{ id: 'invoice-1', totalAmount: 48600, paidAt: date, InvoiceItem: [{ bomItemId: 'invoiced-bom', quantity: 2 }] }],
    WarehouseTransaction: rows.map(row => ({
      ...row, WarehouseItem: { id: row.id, name: row.id, unit: 'шт' },
      BOMItem: row.bomItemId ? { price: 99 } : null,
    })),
    Delivery: [], Installation: [], DesignerBonus: null,
  }, { start: new Date('2026-12-01'), end: new Date('2026-12-31') })

  expect(result.expenseBreakdown.warehouseMaterials).toBe(12700)
  expect(result).toMatchObject({ expense: 61300, profit: 56700, margin: 48, transactionCount: 2 })
  expect(result.warehouseIssues.map(issue => [issue.id, issue.quantity, issue.unitCost, issue.amount])).toEqual([
    ['hinges', 12, 350, 4200], ['boards', 2, 4200, 8400], ['invoiced', 1, 100, 100], ['unpriced', 1, null, 0],
  ])
})

const emptyCosts = { Invoice: [], Delivery: [], Installation: [], DesignerBonus: null }

it('keeps kopecks exact through sums and negative margin', () => {
  const data = { ...emptyCosts, Transaction: [entry('income', 0.1), entry('income', 0.2), entry('expense', 0.4)] }
  expect(projectResultKopecks(data)).toMatchObject({income: 30n, expense: 40n, profit: -10n, margin: -33})
  expect(projectResult(data)).toMatchObject({income: 0.3, expense: 0.4, profit: -0.1, margin: -33})
})
it('rounds margin ties as Math.round, including negative ties', () => {
  expect(projectResult({...emptyCosts,Transaction:[entry('income',2),entry('expense',1.99)]}).margin).toBe(1)
  expect(projectResult({...emptyCosts,Transaction:[entry('income',2),entry('expense',2.01)]}).margin).toBe(0)
  expect(projectResult({...emptyCosts,Transaction:[entry('income',2),entry('expense',2.03)]}).margin).toBe(-1)
})
it('preserves a large exact aggregate and fails closed at JSON overflow', () => {
  const amount=9999999999999.99
  const safe={...emptyCosts,Transaction:Array.from({length:8},()=>entry('expense',amount))}
  expect(projectResultKopecks(safe).expense).toBe(7999999999999992n)
  // 8 rows may exceed exact numeric RUB round-trip even below MAX_SAFE_INTEGER.
  const overflow={...emptyCosts,Transaction:Array.from({length:10},()=>entry('expense',amount))}
  expect(projectResultKopecks(overflow).expense).toBe(9999999999999990n)
  expect(()=>projectResult(overflow)).toThrow(/exact numeric range/)
  const exact={...emptyCosts,Transaction:[entry('expense',9999999999999.99),entry('expense',0.01)]}
  expect(projectResult(exact).expense).toBe(10000000000000)
})
it('rounds each fractional warehouse issue exactly once', () => {
  const rows=[{id:'one',quantity:1.005,unitCost:1},{id:'two',quantity:0.5,unitCost:0.01}].map(row=>({...row,bomItemId:null,createdAt:date,WarehouseItem:{id:row.id,name:row.id,unit:'m'},BOMItem:null}))
  const result=projectResult({...emptyCosts,Transaction:[],WarehouseTransaction:rows})
  expect(result.warehouseIssues.map(i=>i.amount)).toEqual([1.01,0.01])
  expect(result.expense).toBe(1.02)
})
it('does not duplicate linked expenses and separates every surviving fallback', () => {
  const linked=(source:string,externalId:string,amount:number)=>({...entry('expense',amount),source,externalId})
  const result=projectResult({...emptyCosts,
    Transaction:[entry('expense',0.1,'paid'),linked('delivery_cost','d1',0.2),linked('installation_cost','i1',0.3),linked('designer_bonus','b1',0.4)],
    Invoice:[{id:'paid',totalAmount:0.1,paidAt:date},{id:'fallback',totalAmount:0.5,paidAt:date}],
    Delivery:[{id:'d1',cost:0.2,status:'delivered',actualDate:date},{id:'d2',cost:0.6,status:'delivered',actualDate:date}],
    Installation:[{id:'i1',cost:0.3,status:'completed',actualEndDate:date},{id:'i2',cost:0.7,status:'completed',actualEndDate:date}],
    DesignerBonus:{id:'b1',amount:0.4,status:'paid',paidAt:date},
    WarehouseTransaction:[{id:'w',bomItemId:null,quantity:1,unitCost:0.8,createdAt:date,WarehouseItem:{id:'w',name:'w',unit:'шт'},BOMItem:null}],
  })
  expect(result.expenseBreakdown).toEqual({ledger:1,invoiceFallback:0.5,delivery:0.6,installation:0.7,designerBonus:0,warehouseMaterials:0.8})
  expect(result.expense).toBe(3.6)
})

it('never invents fallback expense for cancelled invoice with a historical paid marker',()=>{
 const cancelled={id:'cancelled',status:'cancelled',totalAmount:0.4,paidAt:date}
 expect(projectResult({...emptyCosts,Invoice:[cancelled],Transaction:[]}).expense).toBe(0)
 // A genuinely confirmed expense is still a historical cash fact; cancellation is not a reversal.
 expect(projectResult({...emptyCosts,Invoice:[cancelled],Transaction:[entry('expense',0.1,'cancelled')]}).expense).toBe(0.1)
})
it('partial invoice uses actual payments only and pending bonus is not recognized as expense',()=>{
 const result=projectResult({...emptyCosts,Transaction:[entry('income',1),entry('expense',0.1,'partial'),entry('expense',0.2,'partial')],
 Invoice:[{id:'partial',status:'approved',totalAmount:0.9,paidAt:null}],
 DesignerBonus:{id:'b',amount:0.25,status:'pending',paidAt:null}})
 expect(result).toMatchObject({expense:0.3,profit:0.7,margin:70,expenseBreakdown:{ledger:0.3,invoiceFallback:0,designerBonus:0}})
})

it('documents existing partial-payment warehouse coverage rather than changing recognition policy',()=>{
 const result=projectResult({...emptyCosts,
 Transaction:[entry('expense',0.1,'partial'),entry('expense',0.2,'partial')],
 Invoice:[{id:'partial',status:'approved',totalAmount:0.9,paidAt:null,InvoiceItem:[{bomItemId:'material',quantity:1}]}],
 WarehouseTransaction:[{id:'w',bomItemId:'material',quantity:1,unitCost:0.9,createdAt:date,WarehouseItem:{id:'w',name:'Material',unit:'шт'},BOMItem:null}]})
 // Existing policy covers the warehouse quantity by the non-cancelled invoice, even if not yet fully paid.
 // Full accrual recognition or proportional warehouse allocation is a business decision, not a bug fix here.
 expect(result.expenseBreakdown).toMatchObject({ledger:0.3,invoiceFallback:0,warehouseMaterials:0})
 expect(result.expense).toBe(0.3)
})
