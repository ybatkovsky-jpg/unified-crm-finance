import { describe, expect, it } from 'vitest'
import { exactJson } from '@/lib/api/exact-json'

describe('exact JSON serialization for financial and quantity values', () => {
  it('preserves nested integer precision and ordinary JSON fields in a replay snapshot', () => {
    const request = {
      id: 'request',
      updatedAt: new Date('2026-12-26T00:00:00.000Z'),
      PurchaseRequestItem: [{
        quantity: 2.5,
        receivedQuantityMicros: 2500000n,
        receivedValueKopecks: 9007199254740993n,
      }],
    }
    const snapshot = exactJson(request)
    expect(snapshot).toEqual({
      id: 'request',
      updatedAt: '2026-12-26T00:00:00.000Z',
      PurchaseRequestItem: [{
        quantity: 2.5,
        receivedQuantityMicros: '2500000',
        receivedValueKopecks: '9007199254740993',
      }],
    })
    expect(exactJson(snapshot)).toEqual(snapshot)
  })
})
