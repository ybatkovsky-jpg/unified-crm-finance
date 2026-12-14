import { expect, it } from 'vitest'
import { projectResult } from '@/lib/finance/project-result'

const date = new Date('2026-12-10')
const entry = (type: string, amount: number, invoiceId: string | null = null) =>
  ({ type, amount, invoiceId, date, source: 'manual', externalId: null })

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
