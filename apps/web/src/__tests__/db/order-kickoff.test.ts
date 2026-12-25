import { beforeEach, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ $queryRawUnsafe: vi.fn() }))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))

import { getOrderKickoff, requireOrderKickoff } from '@/lib/db/order-kickoff'

function row(over: Record<string, unknown> = {}) {
  return [{
    contractId: 'contract-1', contractKopecks: 10000000n, contractStatus: 'signed', signedAt: new Date(),
    stageCount: 1, plannedKopecks: 5000000n, receivedKopecks: 5000000n, netKopecks: 0n, ...over,
  }]
}

beforeEach(() => {
  db.$queryRawUnsafe.mockReset()
  db.$queryRawUnsafe.mockResolvedValue(row())
})

it('требует полной предоплаты до копейки', async () => {
  db.$queryRawUnsafe.mockResolvedValue(row({ plannedKopecks: 7000000n, receivedKopecks: 6999999n }))
  expect(await getOrderKickoff('order-1')).toEqual({ signed: true, prepaymentDue: 0.01, ready: false })
  await expect(requireOrderKickoff('order-1')).rejects.toMatchObject({ statusCode: 409 })
})

it('требует подписанный договор и учитывает согласованный график', async () => {
  db.$queryRawUnsafe.mockResolvedValueOnce(row({ contractStatus: 'draft', signedAt: null }))
  await expect(requireOrderKickoff('order-1')).rejects.toThrow('договор')
  expect(await getOrderKickoff('order-1')).toEqual({ signed: true, prepaymentDue: 0, ready: true })
})

it('учитывает net OFFSET−RELEASE в покрытии предоплаты тем же снимком', async () => {
  db.$queryRawUnsafe.mockResolvedValue(row({ plannedKopecks: 10000000n, receivedKopecks: 0n, netKopecks: 4000000n }))
  expect(await getOrderKickoff('order-1')).toEqual({ signed: true, prepaymentDue: 60000, ready: false })
  db.$queryRawUnsafe.mockResolvedValue(row({ plannedKopecks: 10000000n, receivedKopecks: 0n, netKopecks: -100n }))
  expect(await getOrderKickoff('order-1')).toEqual({ signed: true, prepaymentDue: 100001, ready: false })
})
