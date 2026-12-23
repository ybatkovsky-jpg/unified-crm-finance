import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ drain: vi.fn(async () => ({ found: 0, processed: 0 })) }))
vi.mock('@/lib/db/finance-outbox', () => ({ processPendingFinanceOutbox: mocks.drain }))
const key = Symbol.for('crm.finance.outbox.worker.timer')
const holder = globalThis as any

describe('optional periodic finance Outbox worker', () => {
  const originalEnabled = process.env.FINANCE_OUTBOX_WORKER_ENABLED
  const originalInterval = process.env.FINANCE_OUTBOX_WORKER_INTERVAL_MS
  beforeEach(() => {
    vi.useFakeTimers(); vi.clearAllMocks()
    if (holder[key]) { clearInterval(holder[key]); delete holder[key] }
    process.env.NEXT_RUNTIME = 'nodejs'
  })
  afterEach(() => {
    if (holder[key]) { clearInterval(holder[key]); delete holder[key] }
    vi.useRealTimers()
    if (originalEnabled === undefined) delete process.env.FINANCE_OUTBOX_WORKER_ENABLED; else process.env.FINANCE_OUTBOX_WORKER_ENABLED = originalEnabled
    if (originalInterval === undefined) delete process.env.FINANCE_OUTBOX_WORKER_INTERVAL_MS; else process.env.FINANCE_OUTBOX_WORKER_INTERVAL_MS = originalInterval
  })

  it('does nothing unless explicitly enabled on Node runtime', async () => {
    delete process.env.FINANCE_OUTBOX_WORKER_ENABLED
    const { register } = await import('@/instrumentation')
    await register()
    expect(holder[key]).toBeUndefined(); expect(mocks.drain).not.toHaveBeenCalled()
  })

  it('drains immediately, schedules bounded interval, and second register is idempotent', async () => {
    process.env.FINANCE_OUTBOX_WORKER_ENABLED = 'true'
    process.env.FINANCE_OUTBOX_WORKER_INTERVAL_MS = '30000'
    const { register } = await import('@/instrumentation')
    await register()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.drain).toHaveBeenCalledWith(200)
    const timer = holder[key]; expect(timer).toBeDefined()
    await register(); expect(holder[key]).toBe(timer)
    await vi.advanceTimersByTimeAsync(30000)
    expect(mocks.drain).toHaveBeenCalledTimes(2)
  })
})
