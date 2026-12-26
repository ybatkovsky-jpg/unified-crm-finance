import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  approvalRequest: { findUnique: vi.fn() },
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))
vi.mock('@/lib/auth/session', () => ({ getSession: vi.fn(), getSessionForUpdate: vi.fn() }))
import { financeCredits } from '@/lib/db/finance-credits'

const admissionTimeout = Object.assign(new Error('Unable to start a transaction in the given time.'), { code: 'P2028' })
const input = {
  amount: 1, idempotencyKey: 'refund-test-00001', approvalId: 'approved',
  directRefunds: [{ stageId: 'stage', amountKopecks: 100 }],
}

describe('client refund transaction admission', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    db.approvalRequest.findUnique.mockResolvedValue({
      type: 'client_refund', projectId: 'project', binding: { version: 2 },
    })
  })

  it('retries once when PostgreSQL transaction admission timed out', async () => {
    db.$transaction.mockRejectedValue(admissionTimeout)
    await expect(financeCredits.refundClientAdvance(input, 'actor')).rejects.toBe(admissionTimeout)
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(db.approvalRequest.findUnique).toHaveBeenCalledOnce()
  })

  it('does not retry after the callback has begun', async () => {
    db.$transaction.mockImplementation(callback => callback({
      $queryRaw: vi.fn().mockRejectedValue(admissionTimeout),
    }))
    await expect(financeCredits.refundClientAdvance(input, 'actor')).rejects.toBe(admissionTimeout)
    expect(db.$transaction).toHaveBeenCalledOnce()
  })
})
