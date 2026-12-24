import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  class ReceiptForbiddenError extends Error {}
  return {
    getSession: vi.fn(),
    purchaseAccess: vi.fn(),
    receivePurchaseItemPartial: vi.fn(),
    mapErrorToResponse: vi.fn((error: unknown) => new Response(JSON.stringify({ message: String(error) }), { status: 409 })),
    ReceiptForbiddenError,
  }
})

vi.mock('@/lib/auth/session', () => ({ getSession: mocks.getSession }))
vi.mock('@/lib/auth/purchase-access', () => ({ purchaseAccess: mocks.purchaseAccess, purchaseAccessResponse: () => null }))
vi.mock('@/lib/db/purchase-receipt', () => ({
  receivePurchaseItemPartial: mocks.receivePurchaseItemPartial,
  ReceiptForbiddenError: mocks.ReceiptForbiddenError,
}))
vi.mock('@/lib/api/error-mapping', () => ({ mapErrorToResponse: mocks.mapErrorToResponse }))

import { PATCH } from '@/app/api/purchase-requests/items/[id]/receive/route'

const actor = { id: 'actor', roleCodes: ['admin'], isActive: true }
const request = (body?: unknown, key?: string) => new NextRequest(
  'http://localhost/api/purchase-requests/items/item-1/receive',
  {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  },
)
const params = { params: Promise.resolve({ id: 'item-1' }) }
const validKey = 'receipt-key-00000001'
const validBody = { quantityMicros: '40000000', valueKopecks: '2080000', sourceDocumentRef: 'UPD 125' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSession.mockResolvedValue(actor)
  mocks.purchaseAccess.mockResolvedValue(actor)
  mocks.receivePurchaseItemPartial.mockResolvedValue({ receiptId: 'receipt-1', itemStatus: 'partial' })
})

describe('PATCH purchase item receive route (FIN-B.2)', () => {
  it('returns 401 without a session before touching procurement access or the receipt service', async () => {
    mocks.getSession.mockResolvedValue(null)
    const response = await PATCH(request(validBody, validKey), params)
    expect(response.status).toBe(401)
    expect(mocks.purchaseAccess).not.toHaveBeenCalled()
    expect(mocks.receivePurchaseItemPartial).not.toHaveBeenCalled()
  })

  it('requires Idempotency-Key and never falls back to the disabled full-receipt path', async () => {
    const response = await PATCH(request(validBody), params)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ message: expect.stringContaining('Idempotency-Key') })
    expect(mocks.receivePurchaseItemPartial).not.toHaveBeenCalled()
  })

  it.each([
    { quantityMicros: 40000000, valueKopecks: '1' },
    { quantityMicros: '0', valueKopecks: '1' },
    { quantityMicros: '1', valueKopecks: '-1' },
    { quantityMicros: '1', valueKopecks: '1', sourceDocumentRef: 3 },
  ])('rejects non-canonical BigInt strings or invalid refs: %j', async (body) => {
    const response = await PATCH(request(body, validKey), params)
    expect(response.status).toBe(400)
    expect(mocks.receivePurchaseItemPartial).not.toHaveBeenCalled()
  })

  it('passes the exact quantity/cost, business date, document ref and key to the shared receipt service', async () => {
    const response = await PATCH(request({ ...validBody, businessDate: '2026-12-24T00:00:00.000Z' }, validKey), params)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { receiptId: 'receipt-1', itemStatus: 'partial' } })
    expect(mocks.receivePurchaseItemPartial).toHaveBeenCalledWith(
      'item-1',
      {
        requestKey: validKey,
        quantityMicros: 40000000n,
        valueKopecks: 2080000n,
        businessDate: new Date('2026-12-24T00:00:00.000Z'),
        sourceDocumentRef: 'UPD 125',
      },
      actor,
    )
  })

  it('maps ReceiptForbiddenError to 403', async () => {
    mocks.receivePurchaseItemPartial.mockRejectedValueOnce(new mocks.ReceiptForbiddenError())
    const response = await PATCH(request(validBody, validKey), params)
    expect(response.status).toBe(403)
  })
})
