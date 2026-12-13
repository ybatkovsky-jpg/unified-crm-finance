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
