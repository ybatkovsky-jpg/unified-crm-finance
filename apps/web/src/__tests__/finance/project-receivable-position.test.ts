import { describe, expect, it } from 'vitest'
import { projectReceivablePosition } from '@/lib/finance/project-receivable-position'

const k = (x: number | bigint) => BigInt(x)
const asOf = new Date('2026-12-24T00:00:00Z')
const stages = [
  { id: 'a1', paymentType: 'advance', status: 'partial', plannedKopecks: k(200_000_00), receivedKopecks: k(200_000_00), dueDate: new Date('2026-12-20T00:00:00Z') },
  { id: 'a2', paymentType: 'final', status: 'planned', plannedKopecks: k(300_000_00), receivedKopecks: k(0), dueDate: new Date('2027-01-20T00:00:00Z') },
]
const position = (revenue: number, receivedStages: bigint[]) => projectReceivablePosition({
  contractKopecks: k(500_000_00), asOf,
  revenues: revenue === 0 ? [] : [{ amountKopecks: k(revenue) }],
  receipts: receivedStages.map(amountKopecks => ({ amountKopecks })),
  stages: stages.map((s, i) => ({ ...s, receivedKopecks: receivedStages[i] ?? 0n })),
})
const view = (p: ReturnType<typeof position>) => [p.contractRemainderKopecks, p.recognizedRevenueKopecks, p.receivedKopecks, p.clientAdvanceKopecks, p.receivableKopecks, p.contractualOverdueKopecks, p.futureScheduledKopecks]

describe('FIN-C.4 project receivable position', () => {
  it('T01 advance before act: received200k is client advance, no earned receivable', () => {
    expect(view(position(0, [k(200_000_00), 0n]))).toEqual([k(300_000_00), 0n, k(200_000_00), k(200_000_00), 0n, 0n, k(300_000_00)])
  })
  it('T02 partial revenue recognition150k: advance drops to50k, no receivable', () => {
    expect(view(position(150_000_00, [k(200_000_00), 0n]))).toEqual([k(300_000_00), k(150_000_00), k(200_000_00), k(50_000_00), 0n, 0n, k(300_000_00)])
  })
  it('T03 multiple acts/receipts: revenue400k, received300k -> earned receivable100k; future300k', () => {
    expect(view(position(400_000_00, [k(200_000_00), k(100_000_00)]))).toEqual([k(200_000_00), k(400_000_00), k(300_000_00), 0n, k(100_000_00), 0n, k(200_000_00)])
  })
  it('T04 full performance: revenue500k/received500k -> all debt/advance zero', () => {
    const p = position(500_000_00, [k(200_000_00), k(300_000_00)])
    expect(view(p)).toEqual([0n, k(500_000_00), k(500_000_00), 0n, 0n, 0n, 0n])
  })
  it('T05 overdue only explicit past due: first stage overdue, future stage separate', () => {
    const p = projectReceivablePosition({ contractKopecks: k(500_000_00), asOf, revenues: [], receipts: [],
      stages: [{ id: 'past', paymentType: 'advance', status: 'planned', plannedKopecks: k(200_000_00), receivedKopecks: 0n, dueDate: new Date('2026-12-20T00:00:00Z') }, { ...stages[1] }] })
    expect([p.contractualOverdueKopecks, p.futureScheduledKopecks, p.undatedOutstandingKopecks]).toEqual([k(200_000_00), k(300_000_00), 0n])
  })
  it('T06 missing due date is never overdue', () => {
    const p = projectReceivablePosition({ contractKopecks: k(100_000_00), asOf, revenues: [], receipts: [],
      stages: [{ id: 'unknown', paymentType: 'other', status: 'planned', plannedKopecks: k(100_000_00), receivedKopecks: 0n, dueDate: null }] })
    expect([p.contractualOverdueKopecks, p.undatedOutstandingKopecks, p.futureScheduledKopecks]).toEqual([0n, k(100_000_00), 0n])
  })
  it('R-T03 Vladivostok calendar: yesterday overdue, today dueToday, tomorrow future', () => {
    const mk = (id: string, day: string, amount: bigint) => ({ id, paymentType: 'other', status: 'planned', plannedKopecks: amount, receivedKopecks: 0n, dueDate: new Date(day) })
    const p = projectReceivablePosition({ contractKopecks: k(300_000_00), asOf, revenues: [], receipts: [],
      stages: [mk('yesterday', '2026-12-23T00:00:00Z', k(100_000_00)), mk('today', '2026-12-24T00:00:00Z', k(100_000_00)), mk('tomorrow', '2026-12-25T00:00:00Z', k(100_000_00))] })
    expect(p.schedule.map(s => s.bucket)).toEqual(['overdue', 'dueToday', 'future'])
    expect([p.contractualOverdueKopecks, p.dueTodayKopecks, p.futureScheduledKopecks]).toEqual([k(100_000_00), k(100_000_00), k(100_000_00)])
    expect(p.earnedOverdueKopecks).toBeNull()
  })
  it('T07 revenue reversal nets recognized revenue and restores zero receivable/advance split', () => {
    const p = projectReceivablePosition({ contractKopecks: k(500_000_00), asOf, receipts: [{ amountKopecks: k(200_000_00) }],
      revenues: [{ amountKopecks: k(150_000_00) }, { amountKopecks: k(-150_000_00), entryType: 'REVERSAL' }], stages })
    expect([p.recognizedRevenueKopecks, p.receivableKopecks, p.clientAdvanceKopecks]).toEqual([0n, 0n, k(200_000_00)])
  })
  it('T09 exact kopeck boundaries and historical anomalies remain separate/read-only', () => {
    const p = projectReceivablePosition({ contractKopecks: k(999_999_999_999_999n), asOf, revenues: [{ amountKopecks: 1n }], receipts: [{ amountKopecks: k(999_999_999_999_999n) }],
      stages: [{ id: 'x', paymentType: 'other', status: 'paid', plannedKopecks: k(1n), receivedKopecks: k(999_999_999_999_998n), dueDate: null }] })
    expect(p.contractRemainderKopecks).toBe(0n)
    expect(p.receivableKopecks).toBe(0n)
    expect(p.clientAdvanceKopecks).toBe(k(999_999_999_999_998n))
    expect(p.overpaymentKopecks).toBe(0n)
    expect(p.anomalies).toContain('PAYMENT_SCHEDULE_MISMATCH')
    expect(p.anomalies).toContain('STAGE_OVERPAID')
    expect(p.contractualOverdueKopecks).toBe(0n)
  })
  it('historical overpayment/anomaly flags do not mutate inputs or auto-correct', () => {
    const input = { contractKopecks: k(100_000_00), asOf, revenues: [{ amountKopecks: k(120_000_00) }], receipts: [{ amountKopecks: k(110_000_00) }], stages: [] }
    const p = projectReceivablePosition(input)
    expect(p.overpaymentKopecks).toBe(k(10_000_00))
    expect(p.receivableKopecks).toBe(k(10_000_00))
    expect(p.anomalies).toEqual(['CLIENT_OVERPAYMENT', 'REVENUE_EXCEEDS_CONTRACT', 'PAYMENT_SCHEDULE_MISMATCH'])
    expect(input.receipts[0].amountKopecks).toBe(k(110_000_00))
  })
})
