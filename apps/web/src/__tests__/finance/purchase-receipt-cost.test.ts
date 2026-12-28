import { describe, expect, it } from 'vitest'
import { allocateDocumentReceiptValue } from '@/lib/finance/purchase-receipt-cost'
const M = 1_000_000n
describe('FIN-B.2 actual document value allocation', () => {
  it('3 units for 100 kopecks allocated across receipts as 33,34,33 with final residual taken', () => {
    const values: bigint[] = []
    for (let i = 0n; i < 3n; i++) values.push(allocateDocumentReceiptValue({ documentValueKopecks: 100n, documentQuantityMicros: 3n * M, previousReceivedMicros: i * M, receiptQuantityMicros: M }))
    expect(values).toEqual([33n, 34n, 33n]); expect(values.reduce((a, b) => a + b, 0n)).toBe(100n)
  })
  it('full document value is allocated exactly once; default fourth receipt rejects', () => {
    expect(allocateDocumentReceiptValue({ documentValueKopecks: 520_000n, documentQuantityMicros: 100n * M, previousReceivedMicros: 75n * M, receiptQuantityMicros: 25n * M })).toBe(130_000n)
    expect(() => allocateDocumentReceiptValue({ documentValueKopecks: 100n, documentQuantityMicros: 3n * M, previousReceivedMicros: 3n * M, receiptQuantityMicros: M })).toThrow()
  })
})
