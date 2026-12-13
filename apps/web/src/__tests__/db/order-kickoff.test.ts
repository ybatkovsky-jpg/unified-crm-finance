import { beforeEach, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ project: { findFirst: vi.fn() }, contract: { findFirst: vi.fn() } }))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))

import { getOrderKickoff, requireOrderKickoff } from '@/lib/db/order-kickoff'

beforeEach(() => {
  db.project.findFirst.mockResolvedValue({
    contractId: 'contract-1',
    contractAmount: 100000,
    ProjectPayment: [{ plannedAmount: 70000, receivedAmount: 69999.99 }],
  })
  db.contract.findFirst.mockResolvedValue({ status: 'signed', signedAt: new Date() })
})

it('требует полной предоплаты до копейки', async () => {
  expect(await getOrderKickoff('order-1')).toEqual({ signed: true, prepaymentDue: 0.01, ready: false })
  await expect(requireOrderKickoff('order-1')).rejects.toMatchObject({ statusCode: 409 })
})

it('требует подписанный договор и учитывает согласованный график', async () => {
  db.project.findFirst.mockResolvedValue({
    contractId: 'contract-1',
    contractAmount: 100000,
    ProjectPayment: [{ plannedAmount: 50000, receivedAmount: 50000 }],
  })
  db.contract.findFirst.mockResolvedValueOnce({ status: 'draft', signedAt: null })
  await expect(requireOrderKickoff('order-1')).rejects.toThrow('договор')
  expect(await getOrderKickoff('order-1')).toEqual({ signed: true, prepaymentDue: 0, ready: true })
})
