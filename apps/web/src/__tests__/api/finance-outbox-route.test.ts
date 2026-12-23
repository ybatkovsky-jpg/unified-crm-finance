import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ processPendingFinanceOutbox: vi.fn(async () => ({ found: 0, processed: 0 })) }))
vi.mock('@/lib/db/finance-outbox', () => ({ processPendingFinanceOutbox: mocks.processPendingFinanceOutbox }))
import { POST } from '@/app/api/finance/outbox/drain/route'

const original = process.env.FINANCE_OUTBOX_DRAIN_SECRET
const req = (authorization?: string) => new NextRequest('http://localhost/api/finance/outbox/drain', { method: 'POST', headers: authorization ? { authorization } : {} })

describe('internal finance outbox drain endpoint', () => {
  beforeEach(() => { vi.clearAllMocks() })
  afterEach(() => { if (original === undefined) delete process.env.FINANCE_OUTBOX_DRAIN_SECRET; else process.env.FINANCE_OUTBOX_DRAIN_SECRET = original })

  it('returns503 when scheduler secret is not configured and never touches outbox', async () => {
    delete process.env.FINANCE_OUTBOX_DRAIN_SECRET
    expect((await POST(req('Bearer anything'))).status).toBe(503)
    expect(mocks.processPendingFinanceOutbox).not.toHaveBeenCalled()
  })
  it('returns401 for missing or wrong bearer secret', async () => {
    process.env.FINANCE_OUTBOX_DRAIN_SECRET = 'test-outbox-secret'
    expect((await POST(req())).status).toBe(401)
    expect((await POST(req('Bearer wrong'))).status).toBe(401)
    expect(mocks.processPendingFinanceOutbox).not.toHaveBeenCalled()
  })
  it('runs bounded drain200 only with configured secret', async () => {
    process.env.FINANCE_OUTBOX_DRAIN_SECRET = 'test-outbox-secret'
    const res = await POST(req('Bearer test-outbox-secret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { found: 0, processed: 0 } })
    expect(mocks.processPendingFinanceOutbox).toHaveBeenCalledWith(200)
  })
})
