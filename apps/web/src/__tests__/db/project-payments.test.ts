import { expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ $transaction: vi.fn(), projectPayment: { findMany: vi.fn() } }))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))

import { projectPayments } from '@/lib/db/project-payments'

const expired = Object.assign(new Error('Transaction expired'), { code: 'P2028' })
const payment = { amount: 1000, idempotencyKey: 'receipt-test-00001' }

it('повторяет только один раз при истечении времени до начала записи', async () => {
  db.$transaction.mockReset().mockRejectedValue(expired)
  await expect(projectPayments.recordPayment('stage', payment, 'actor')).rejects.toBe(expired)
  expect(db.$transaction).toHaveBeenCalledTimes(2)
})

it('не повторяет без ключа, при обычной ошибке или после начала записи', async () => {
  db.$transaction.mockReset().mockRejectedValueOnce(expired)
  await expect(projectPayments.recordPayment('stage', { amount: 1000 }, 'actor')).rejects.toBe(expired)
  const other = new Error('transaction failed')
  db.$transaction.mockRejectedValueOnce(other)
  await expect(projectPayments.recordPayment('stage', payment, 'actor')).rejects.toBe(other)
  const create = vi.fn().mockRejectedValue(expired)
  db.$transaction.mockImplementationOnce(fn => fn({
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'actor', isActive: true, deletedAt: null }]),
    userRole: { findMany: async () => [{ Role: { code: 'accountant' } }] },
    financialCommand: { findUnique: async () => null, create },
    transaction: { findFirst: async () => null },
    projectPayment: { findUnique: async () => ({ projectId: 'project' }) },
  }))
  await expect(projectPayments.recordPayment('stage', payment, 'actor')).rejects.toBe(expired)
  expect(create).toHaveBeenCalledOnce()
  expect(db.$transaction).toHaveBeenCalledTimes(3)
})

it('показывает предоплату, промежуточные этапы по порядку и финальную оплату', async () => {
  db.projectPayment.findMany.mockResolvedValue([
    { id: 'final', paymentType: 'final' },
    { id: 'first-intermediate', paymentType: 'other' },
    { id: 'advance', paymentType: 'prepayment' },
    { id: 'second-intermediate', paymentType: 'other' },
  ])

  const stages = await projectPayments.findByProject('order-1')

  expect(stages.map(stage => stage.id)).toEqual([
    'advance', 'first-intermediate', 'second-intermediate', 'final',
  ])
})
