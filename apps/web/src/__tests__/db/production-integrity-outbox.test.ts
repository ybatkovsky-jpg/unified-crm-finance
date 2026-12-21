import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn() }))
vi.hoisted(() => { process.env.AUTH_SECRET ??= 'production-outbox-unit-test-secret' })
vi.mock('@/lib/db/prisma', () => ({ prisma: { productionWorkflowOutbox: { findUnique: mocks.findUnique, updateMany: mocks.updateMany }, $transaction: vi.fn() } }))
import { processProductionOutbox } from '@/lib/db/production-integrity'

const pending = { id: 'evt-1', eventKey: 'production:p1:created', operation: 'production:created', productionId: 'p1', projectId: 'proj-1', actorId: 'actor-1', status: 'pending', attempts: 0, lastError: null, availableAt: new Date(), processedAt: null, createdAt: new Date() }

beforeEach(() => { vi.resetAllMocks(); mocks.updateMany.mockResolvedValue({ count: 1 }) })

describe('OPS-FIX-03B durable production outbox processor', () => {
  it('controlled sync failure keeps event pending with error and retry processes it without duplicate effects', async () => {
    mocks.findUnique.mockResolvedValue(pending)
    const failed = await processProductionOutbox('evt-1', async () => { throw new Error('OPS03B_CONTROLLED_SYNC_FAILURE') })
    expect(failed.processed).toBe(false)
    expect(failed.error).toContain('OPS03B_CONTROLLED_SYNC_FAILURE')
    expect(mocks.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining({ id: 'evt-1' }), data: expect.objectContaining({ status: 'processing', attempts: { increment: 1 } }) }))
    expect(mocks.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ data: expect.objectContaining({ status: 'pending', lastError: expect.stringContaining('OPS03B_CONTROLLED_SYNC_FAILURE') }) }))
    const sync = vi.fn().mockResolvedValue([])
    mocks.updateMany.mockClear(); mocks.findUnique.mockResolvedValue({ ...pending, attempts: 1 })
    const retried = await processProductionOutbox('evt-1', sync)
    expect(retried).toEqual({ processed: true })
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith({ projectId: 'proj-1' }, 'actor-1')
    expect(mocks.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'processed', lastError: null }) }))
  })

  it('already processed events are not delivered again', async () => {
    mocks.findUnique.mockResolvedValue({ ...pending, status: 'processed', processedAt: new Date() })
    const sync = vi.fn()
    const r = await processProductionOutbox('evt-1', sync)
    expect(r).toEqual({ processed: false })
    expect(sync).not.toHaveBeenCalled(); expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('a fresh lease held by another consumer prevents concurrent duplicate delivery', async () => {
    mocks.findUnique.mockResolvedValue({ ...pending, status: 'processing', attempts: 1, availableAt: new Date(Date.now() + 60_000) })
    mocks.updateMany.mockResolvedValue({ count: 0 })
    const sync = vi.fn()
    expect(await processProductionOutbox('evt-1', sync)).toEqual({ processed: false })
    expect(sync).not.toHaveBeenCalled()
  })
})
