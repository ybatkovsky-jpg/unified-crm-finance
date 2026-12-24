import { describe, expect, it } from 'vitest'
import { applyInventoryIssue, applyInventoryReceipt, calculateIssueValueKopecks, QUANTITY_MICROS_PER_UNIT } from '@/lib/finance/inventory-cost'

const micros = (n: number) => BigInt(n) * QUANTITY_MICROS_PER_UNIT

describe('FIN-B.1 moving-average BigInt helpers', () => {
  it('receipts: 100×500₽ + 50×800₽ = 150 units / 90 000₽; issue60 = 36 000₽ residual54 000₽', () => {
    const opened = { quantityMicros: micros(100), valueKopecks: 5_000_000n }
    const afterReceipt = applyInventoryReceipt({ ...opened, receiptMicros: micros(50), receiptValueKopecks: 4_000_000n })
    expect(afterReceipt).toEqual({ quantityMicros: micros(150), valueKopecks: 9_000_000n })
    expect(applyInventoryIssue({ ...afterReceipt, issueMicros: micros(60) })).toEqual({ quantityMicros: micros(90), valueKopecks: 5_400_000n, issueValueKopecks: 3_600_000n })
  })

  it('3 units for 100 kopecks sequentially issues 33,34,33 and last unit takes residual', () => {
    let state = { quantityMicros: micros(3), valueKopecks: 100n }; const issued: bigint[] = []
    for (let i = 0; i < 3; i++) { const next = applyInventoryIssue({ ...state, issueMicros: micros(1) }); issued.push(next.issueValueKopecks); state = { quantityMicros: next.quantityMicros, valueKopecks: next.valueKopecks } }
    expect(issued).toEqual([33n, 34n, 33n]); expect(state).toEqual({ quantityMicros: 0n, valueKopecks: 0n })
  })

  it('full depletion returns all residual value; fractional issue rounds half up and keeps all kopecks', () => {
    expect(calculateIssueValueKopecks(micros(3), 100n, micros(3))).toBe(100n)
    expect(calculateIssueValueKopecks(micros(2), 67n, micros(1))).toBe(34n)
    expect(calculateIssueValueKopecks(micros(3), 100n, 500_000n)).toBe(17n)
  })

  it('rejects non-positive, over-issue, negative, and BIGINT overflow', () => {
    expect(() => calculateIssueValueKopecks(micros(1), 100n, 0n)).toThrow(); expect(() => calculateIssueValueKopecks(micros(1), 100n, micros(2))).toThrow()
    expect(() => calculateIssueValueKopecks(micros(1), 100n, -1n)).toThrow(); expect(() => applyInventoryReceipt({ quantityMicros: micros(1), valueKopecks: 1n, receiptMicros: micros(1), receiptValueKopecks: 9223372036854775807n })).toThrow()
    expect(() => applyInventoryReceipt({ quantityMicros: micros(1), valueKopecks: 1n, receiptMicros: 0n, receiptValueKopecks: 0n })).toThrow()
  })
})
