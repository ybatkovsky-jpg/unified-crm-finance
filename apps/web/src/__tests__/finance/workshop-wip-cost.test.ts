import { describe, expect, it } from 'vitest'
import { allocateWorkshopWipFifo, calculateWorkshopWipOutflowValue } from '@/lib/finance/workshop-wip-cost'
const M = 1_000_000n
const lot = (id: string, quantity: bigint, value: bigint) => ({ sourceIssueMovementId: id, remainingQuantityMicros: quantity, remainingValueKopecks: value })

describe('FIN-B.4 original-lot WIP outflow cost', () => {
  it('uses round-half-up and takes exact residual on full depletion', () => {
    expect(calculateWorkshopWipOutflowValue(3n * M, 1n, 2n * M)).toBe(1n)
    expect(calculateWorkshopWipOutflowValue(3n * M, 100n, 1n * M)).toBe(33n)
    expect(calculateWorkshopWipOutflowValue(3n * M, 100n, 2n * M)).toBe(67n)
    expect(calculateWorkshopWipOutflowValue(3n * M, 100n, 3n * M)).toBe(100n)
    expect(calculateWorkshopWipOutflowValue(3n * M, 1n, 3n * M)).toBe(1n)
  })

  it('allocates FIFO across lots at each original cost and preserves residual', () => {
    const result = allocateWorkshopWipFifo([lot('a', 3n * M, 1n), lot('b', 3n * M, 100n)], 5n * M)
    expect(result.slices).toEqual([
      { ...lot('a', 3n * M, 1n), quantityMicros: 3n * M, valueKopecks: 1n },
      { ...lot('b', 3n * M, 100n), quantityMicros: 2n * M, valueKopecks: 67n },
    ])
    expect(result.totalValueKopecks).toBe(68n)
  })

  it('allows zero-value lots and zero-value residual after approved rounding while keeping quantity', () => {
    const result = allocateWorkshopWipFifo([lot('zero', 100n * M, 0n), lot('tiny', 3n * M, 1n)], 102n * M)
    expect(result.slices[0].valueKopecks).toBe(0n)
    expect(result.slices[1]).toMatchObject({ quantityMicros: 2n * M, valueKopecks: 1n })
    expect(calculateWorkshopWipOutflowValue(M, 0n, 500_000n)).toBe(0n)
  })

  it('rejects overrun, invalid quantity, duplicate lot and inconsistent zero quantity value', () => {
    expect(() => allocateWorkshopWipFifo([lot('a', M, 100n)], M + 1n)).toThrow('exceeds total available')
    expect(() => calculateWorkshopWipOutflowValue(M, 100n, 0n)).toThrow('positive')
    expect(() => calculateWorkshopWipOutflowValue(M, 100n, M + 1n)).toThrow('exceeds available')
    expect(() => allocateWorkshopWipFifo([lot('a', M, 100n), lot('a', M, 100n)], M)).toThrow('duplicate')
    expect(() => allocateWorkshopWipFifo([lot('a', 0n, 1n)], M)).toThrow('zero lot quantity')
  })

  it('full-depletion multi-lot outflow sums exactly to both lot values', () => {
    const result = allocateWorkshopWipFifo([lot('a', 3n * M, 100n), lot('b', 7n * M, 999n)], 10n * M)
    expect(result.slices.map(s => s.valueKopecks)).toEqual([100n, 999n])
    expect(result.totalValueKopecks).toBe(1099n)
  })
})
