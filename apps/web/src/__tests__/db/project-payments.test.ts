import { expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ projectPayment: { findMany: vi.fn() } }))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))

import { projectPayments } from '@/lib/db/project-payments'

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
