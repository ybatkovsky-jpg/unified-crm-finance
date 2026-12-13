import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findProject: vi.fn(), findOperations: vi.fn() }))
vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    project: { findFirst: mocks.findProject },
    transaction: { findMany: mocks.findOperations },
  },
}))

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
      { id: 'invoice-1', number: '104', totalAmount: 55000, paidAt: null, Counterparty: { name: 'Партнёр' } },
      { id: 'invoice-2', number: '105', totalAmount: 16000, status: 'cancelled', Counterparty: { name: 'Партнёр' } },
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
