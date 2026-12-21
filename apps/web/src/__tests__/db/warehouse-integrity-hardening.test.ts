import { describe, it, expect, vi } from 'vitest'
vi.hoisted(() => { process.env.AUTH_SECRET ??= 'warehouse-unit-test-secret-only' })
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))
import { warehouseQuantityMicros, microsToQuantity, allocateManualReservationsFifo, safeAddMicros, sumWarehouseQuantitiesMicros } from '@/lib/db/warehouse'

const d = (time: string) => new Date(time)

describe('warehouse integer micro-unit boundary', () => {
  it('accepts finite numbers with up to six decimals and zero only where allowed', () => {
    expect(warehouseQuantityMicros(2)).toBe(2_000_000)
    expect(warehouseQuantityMicros(2.123456)).toBe(2_123_456)
    expect(warehouseQuantityMicros(0, true)).toBe(0)
    expect(() => warehouseQuantityMicros(0)).toThrow(/Некорректное количество/)
  })

  it('rejects implicit conversion types and non-finite values', () => {
    for (const bad of [true, '2', null, undefined, {}, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => warehouseQuantityMicros(bad)).toThrow(/Некорректное количество/)
    }
  })

  it('rejects negative, over-precision and rounded-to-zero values', () => {
    expect(() => warehouseQuantityMicros(-2)).toThrow(/Некорректное количество/)
    expect(() => warehouseQuantityMicros(0.0000001)).toThrow(/Некорректное количество/)
    expect(() => warehouseQuantityMicros(1.1234567)).toThrow(/Некорректное количество/)
  })

  it('rejects unsafe overflow when converting micros back to stored quantity', () => {
    expect(microsToQuantity(2_123_456)).toBe(2.123456)
    expect(() => microsToQuantity(Number.MAX_SAFE_INTEGER + 1)).toThrow(/Переполнение/)
  })

  it('OPS-FIX-02G.1 rejects magnitude-dependent 7th-decimal acceptance', () => {
    expect(() => warehouseQuantityMicros(1_000_000_000.0000005)).toThrow(/Некорректное количество/)
    expect(warehouseQuantityMicros(1_000_000_000.000001)).toBe(1_000_000_000_000_001)
  })

  it('OPS-FIX-02G.1 rejects non-reversible MAX_SAFE boundary and guards intermediate sums', () => {
    expect(() => warehouseQuantityMicros(9_007_199_254.740991)).toThrow(/Некорректное количество/)
    expect(warehouseQuantityMicros(9_007_199_254.74099)).toBe(9_007_199_254_740_990)
    expect(microsToQuantity(9_007_199_254_740_990)).toBe(9_007_199_254.74099)
    expect(() => microsToQuantity(Number.MAX_SAFE_INTEGER)).toThrow(/вне безопасного диапазона/)
    expect(() => safeAddMicros(9_007_199_254_740_990, 2)).toThrow(/Переполнение/)
  })

  it('OPS-FIX-02G.2 sums fractional stored movements exactly after micro conversion', () => {
    expect(sumWarehouseQuantitiesMicros([0.1, 0.2, 0.3])).toBe(600_000)
    expect(sumWarehouseQuantitiesMicros([0.1, 0.2])).toBe(300_000)
    expect(() => sumWarehouseQuantitiesMicros([9_007_199_254.74099, 1])).toThrow(/Переполнение/)
  })
})

describe('warehouse manual reservation FIFO', () => {
  it('allocates oldest reservations first even when their UUID sorts later', () => {
    const rows = [
      { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', source: 'manual', remaining: 4, createdAt: d('2026-01-01T10:00:00Z') },
      { id: '00000000-0000-0000-0000-000000000001', source: 'manual', remaining: 3, createdAt: d('2026-01-02T10:00:00Z') },
    ]
    const out = allocateManualReservationsFifo(rows, 6_000_000)
    expect(out).toEqual([
      { id: rows[0].id, remainingM: 4_000_000, usedM: 4_000_000 },
      { id: rows[1].id, remainingM: 3_000_000, usedM: 2_000_000 },
    ])
  })

  it('uses UUID only as a deterministic tie-break for equal timestamps', () => {
    const same = d('2026-01-01T10:00:00Z')
    const rows = [
      { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', source: 'manual', remaining: 2, createdAt: same },
      { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', source: 'manual', remaining: 2, createdAt: same },
    ]
    expect(allocateManualReservationsFifo(rows, 1_000_000).map(x => x.id)).toEqual([rows[1].id])
  })

  it('allocates only manual ledger rows and rejects insufficient manual pool', () => {
    const rows = [
      { id: 'a', source: 'purchase_request', remaining: 5, createdAt: d('2026-01-01T00:00:00Z') },
      { id: 'b', source: 'manual', remaining: 2, createdAt: d('2026-01-02T00:00:00Z') },
    ]
    expect(() => allocateManualReservationsFifo(rows, 2_000_001)).toThrow(/Недостаточно ручного резерва/)
    expect(allocateManualReservationsFifo(rows, 2_000_000).map(x => x.id)).toEqual(['b'])
  })
})
