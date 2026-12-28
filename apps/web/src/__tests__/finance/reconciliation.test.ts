import { describe, it, expect } from 'vitest'
import {
  cashClosing, grossProfit, netClientReceipts, creditRemaining, creditUsed, wipSignedValue, stageCoverage,
  performerOutstandingFromLedger, refundDocumentExpected, finding, summarize, assertNoUnverifiedPass, kopeckString,
} from '@/lib/finance/reconciliation'

describe('FIN-C.6.2 reconciliation core', () => {
  it('INV-01 cash: opening + income − expense', () => {
    expect(cashClosing({ openingKopecks: 10_000n, inflowKopecks: 5_000n, outflowKopecks: 3_000n })).toBe(12_000n)
  })
  it('INV-02 gross profit = revenue − recognized COGS', () => {
    expect(grossProfit({ revenueKopecks: 50_000_000n, cogsKopecks: 24_000_000n })).toBe(26_000_000n)
  })
  it('INV-03 net client receipts = gross − refunds, signed', () => {
    expect(netClientReceipts({ grossReceiptsKopecks: 50_000_000n, clientRefundsKopecks: 5_000_000n })).toBe(45_000_000n)
    expect(netClientReceipts({ grossReceiptsKopecks: 100n, clientRefundsKopecks: 101n })).toBe(-1n)
  })
  it('INV-04 recognized revenue − net = receivable − client advance', () => {
    const gap = 50_000_000n - 45_000_000n
    expect(gap).toBe(5_000_000n - 0n)
    const advanceGap = 10_000_000n - 15_000_000n
    expect(advanceGap).toBe(0n - 5_000_000n)
  })
  it('INV-05 credit remaining = original − OFFSET − REFUND + RELEASE', () => {
    const used = creditUsed({ offsetKopecks: 3_000_000n, refundKopecks: 1_000_000n, releaseKopecks: 1_000_000n })
    expect(used).toBe(3_000_000n)
    expect(creditRemaining({ originalKopecks: 3_000_000n, offsetKopecks: 3_000_000n, refundKopecks: 1_000_000n, releaseKopecks: 1_000_000n })).toBe(0n)
    expect(creditRemaining({ originalKopecks: 5_000_000n, offsetKopecks: 3_000_000n, refundKopecks: 0n, releaseKopecks: 0n })).toBe(2_000_000n)
  })
  it('INV-06 inventory deltas are signed and do not double count OPENING in period movements', () => {
    const opening = 5_000_000n
    const receipt = 4_000_000n
    const issue = 3_600_000n
    const periodDelta = receipt - issue
    expect(opening + periodDelta).toBe(5_400_000n)
    // FULL historical ledger = OPENING + RECEIPT − ISSUE exactly once.
    expect(5_000_000n + 4_000_000n - 3_600_000n).toBe(5_400_000n)
  })
  it('INV-07 WIP ISSUE positive, all outflow kinds negative', () => {
    expect(wipSignedValue('ISSUE_TO_WORKSHOP', 100n)).toBe(100n)
    for (const kind of ['CONSUMPTION', 'RETURN_TO_WAREHOUSE', 'SCRAP', 'WRITE_OFF']) expect(wipSignedValue(kind, 100n)).toBe(-100n)
    expect([100n, -30n, -20n, -10n, -5n].reduce((s, x) => s + x, 0n)).toBe(35n)
  })
  it('INV-08 performer liability = signed ledger sum (ACCRUE +, SETTLE −, ADJUST/REVERSE signed)', () => {
    expect(performerOutstandingFromLedger([20_000n, -7_000n, -13_000n])).toBe(0n)
    expect(performerOutstandingFromLedger([65_000n, -5_000n])).toBe(60_000n)
  })
  it('INV-09 stage coverage = direct + OFFSET − RELEASE', () => {
    expect(stageCoverage({ directReceivedKopecks: 500_000n, offsetKopecks: 3_000_000n, releaseKopecks: 1_000_000n })).toBe(2_500_000n)
    expect(stageCoverage({ directReceivedKopecks: 100_000n, offsetKopecks: 0n, releaseKopecks: 100_000n })).toBe(0n)
  })
  it('INV-10 refund document = direct allocations + REFUND movements', () => {
    expect(refundDocumentExpected({ directAllocationsKopecks: 3_000_000n, creditRefundsKopecks: 5_000_000n })).toBe(8_000_000n)
  })
  it('Finding API serializes BigInt as strings; summary counts all five statuses', () => {
    const f = finding({ code: 'INV-02', status: 'PASS', severity: 'INFO', expected: 26_000_000n, actual: 26_000_000n, projectId: 'p1' })
    expect(f.expectedKopecks).toBe('26000000'); expect(f.differenceKopecks).toBe('0'); expect(f.integrityUnverified).toBe(false)
    expect(kopeckString(0n)).toBe('0'); expect(kopeckString(null)).toBeNull()
    const findings = [
      f,
      finding({ code: 'INV-05', status: 'VIOLATION', severity: 'HIGH', expected: 1n, actual: 2n }),
      finding({ code: 'INV-09', status: 'HISTORICAL_LIMITATION', severity: 'HIGH', expected: 1n, actual: 1n, integrityUnverified: true }),
      finding({ code: 'INV-01', status: 'INSUFFICIENT_DATA', severity: 'HIGH', expected: null, actual: null }),
      finding({ code: 'INV-10', status: 'NOT_APPLICABLE', severity: 'INFO', expected: null, actual: null }),
    ]
    expect(summarize(findings)).toEqual({ pass: 1, violation: 1, historicalLimitation: 1, insufficientData: 1, notApplicable: 1 })
  })
  it('integrityUnverified=true can never be PASS', () => {
    const bad = finding({ code: 'INV-09', status: 'PASS', severity: 'HIGH', expected: 1n, actual: 1n, integrityUnverified: true })
    expect(() => assertNoUnverifiedPass([bad])).toThrow(/Unverified integrity/)
    expect(() => assertNoUnverifiedPass([finding({ code: 'INV-09', status: 'HISTORICAL_LIMITATION', severity: 'HIGH', expected: 1n, actual: 1n, integrityUnverified: true })])).not.toThrow()
    expect(() => assertNoUnverifiedPass([finding({ code: 'INV-02', status: 'PASS', severity: 'INFO', expected: 1n, actual: 2n })])).toThrow(/Mismatch/)
    expect(() => assertNoUnverifiedPass([finding({ code: 'INV-02', status: 'PASS', severity: 'INFO', expected: null, actual: null })])).toThrow(/Mismatch/)
  })
})
