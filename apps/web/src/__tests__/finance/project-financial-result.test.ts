import { describe, expect, it } from 'vitest'
import { projectFinancialResult } from '@/lib/finance/project-financial-result'

describe('canonical project financial result', () => {
  it('matches owner reference F-A: revenue500000, cost240000, gross260000, margin52%', () => {
    const r = projectFinancialResult({
      revenueAmounts: [20000000n, 30000000n],
      costs: [{ location: 'COGS', amountKopecks: 9000000n }, { location: 'COGS', amountKopecks: 15000000n }],
    })
    expect(r).toEqual({
      recognizedRevenueKopecks: 50000000n, recognizedCostKopecks: 24000000n,
      grossProfitKopecks: 26000000n, wipKopecks: 0n, grossMarginBasisPoints: 5200n,
    })
  })

  it('nets signed reversals, keeps WIP separate, never treats WIP as COGS', () => {
    const r = projectFinancialResult({
      revenueAmounts: [50000000n, -10000000n],
      costs: [{ location: 'COGS', amountKopecks: 24000000n }, { location: 'COGS', amountKopecks: -6000000n }, { location: 'WIP', amountKopecks: 7000000n }],
    })
    expect(r.recognizedRevenueKopecks).toBe(40000000n)
    expect(r.recognizedCostKopecks).toBe(18000000n)
    expect(r.grossProfitKopecks).toBe(22000000n)
    expect(r.wipKopecks).toBe(7000000n)
    expect(r.grossMarginBasisPoints).toBe(5500n)
  })

  it('returns null margin without positive revenue; allows negative gross', () => {
    expect(projectFinancialResult({ revenueAmounts: [], costs: [] }).grossMarginBasisPoints).toBeNull()
    expect(projectFinancialResult({ revenueAmounts: [100n], costs: [{ location: 'COGS', amountKopecks: 150n }] }).grossProfitKopecks).toBe(-50n)
  })
})
