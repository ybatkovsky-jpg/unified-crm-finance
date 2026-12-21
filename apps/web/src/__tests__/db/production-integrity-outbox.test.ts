import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn(), txUpdateMany: vi.fn(), findMany: vi.fn() }))
vi.hoisted(() => { process.env.AUTH_SECRET ??= 'production-outbox-unit-test-secret' })
vi.mock('@/lib/db/prisma', () => ({ prisma: { productionWorkflowOutbox: { findUnique: mocks.findUnique, updateMany: mocks.updateMany, findMany: mocks.findMany }, $transaction: async (fn: any) => fn({ productionWorkflowOutbox: { updateMany: mocks.txUpdateMany } }) } }))
import { processProductionOutbox, processProductionOutboxBatch } from '@/lib/db/production-integrity'

const pending = { id: 'evt-1', eventKey: 'production:p1:created', operation: 'production:created', productionId: 'p1', projectId: 'proj-1', actorId: 'actor-1', status: 'pending', attempts: 0, lastError: null, availableAt: new Date(), processedAt: null, createdAt: new Date() }
let lastToken: string | undefined

beforeEach(() => {
  vi.resetAllMocks(); lastToken = undefined
  mocks.updateMany.mockImplementation(async ({ data }: any) => { if (data?.status === 'processing' && data.leaseToken) lastToken = data.leaseToken; return { count: 1 } })
  mocks.txUpdateMany.mockResolvedValue({ count: 1 })
  mocks.findUnique.mockImplementation(async () => ({ ...pending, status: 'processing', attempts: 1, leaseToken: lastToken, availableAt: new Date(0) }))
})

describe('OPS-FIX-03B durable production outbox processor', () => {
  it('controlled sync failure keeps event pending with error and retry processes it without duplicate effects', async () => {
    const failed = await processProductionOutbox('evt-1', async () => { throw new Error('OPS03B_CONTROLLED_SYNC_FAILURE') })
    expect(failed.processed).toBe(false)
    expect(failed.error).toContain('OPS03B_CONTROLLED_SYNC_FAILURE')
    expect(mocks.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining({ id: 'evt-1' }), data: expect.objectContaining({ status: 'processing', attempts: { increment: 1 } }) }))
    expect(mocks.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ data: expect.objectContaining({ status: 'pending', lastError: expect.stringContaining('OPS03B_CONTROLLED_SYNC_FAILURE') }) }))
    const sync = vi.fn().mockResolvedValue([])
    mocks.updateMany.mockClear()
    const retried = await processProductionOutbox('evt-1', sync)
    expect(retried).toEqual({ processed: true })
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith({ projectId: 'proj-1' }, 'actor-1', expect.anything())
    expect(mocks.txUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'processed', lastError: null, leaseToken: null }) }))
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

  it('does not claim pending event before availableAt backoff expires', async () => {
    mocks.findUnique.mockResolvedValue({ ...pending, availableAt: new Date(Date.now() + 60_000) })
    const sync = vi.fn()
    expect(await processProductionOutbox('evt-1', sync)).toEqual({ processed: false })
    expect(sync).not.toHaveBeenCalled(); expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('fences stale consumer after lease lost and does not overwrite processed state', async () => {
    mocks.txUpdateMany.mockResolvedValue({ count: 0 })
    mocks.updateMany.mockImplementationOnce(async ({ data }: any) => { lastToken = data.leaseToken; return { count: 1 } }).mockResolvedValueOnce({ count: 0 })
    const r = await processProductionOutbox('evt-1', async () => [])
    expect(r).toEqual({ processed: false, error: 'Outbox lease was lost to a newer consumer.' })
    expect(mocks.txUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ leaseToken: expect.any(String) }) }))
    expect(mocks.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ leaseToken: expect.any(String) }) }))
  })

  it('batch selects only due pending/expired events and processes independently of HTTP', async () => {
    mocks.findMany.mockResolvedValue([pending])
    const sync = vi.fn().mockResolvedValue([])
    const r = await processProductionOutboxBatch({ syncImpl: sync })
    expect(r).toEqual({ selected: 1, processed: 1, failed: 0, skipped: 0 })
    expect(sync).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid batch limit (NaN, fractional, negative, >100)', async () => {
    for (const limit of [Number.NaN, 1.5, 0, -1, 101]) await expect(processProductionOutboxBatch({ limit })).rejects.toThrow(/Outbox batch limit/)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('isolates one failing event so following batch events are still processed', async () => {
    mocks.findMany.mockResolvedValue([{ ...pending, id: 'bad' }, { ...pending, id: 'good' }])
    let reads = 0
    mocks.findUnique.mockImplementation(async () => { reads++; if (reads === 1) throw new Error('DB read failure'); return { ...pending, status: 'processing', attempts: 1, leaseToken: lastToken, availableAt: new Date(0) } })
    const sync = vi.fn().mockResolvedValue([])
    const r = await processProductionOutboxBatch({ syncImpl: sync })
    expect(sync).toHaveBeenCalledTimes(1)
    expect(r).toEqual({ selected: 2, processed: 1, failed: 1, skipped: 0 })
  })
})
