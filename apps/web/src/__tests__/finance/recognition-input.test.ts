import { describe, expect, it } from 'vitest'
import {
  parseAllocationInput,
  parseCostInput,
  parseFinanceIdempotencyKey,
  parseObligationInput,
  parseReversalInput,
} from '@/lib/finance/recognition-input'
import { resolveBusinessPeriod, vladivostokBusinessPeriod } from '@/lib/finance/business-date'

describe('finance recognition input', () => {
  it('parses exact positive obligation kopecks and trims metadata', () => {
    expect(parseObligationInput({ code: ' OB-1 ', title: ' Работы ', amountKopecks: '10000000' }))
      .toEqual({ code: 'OB-1', title: 'Работы', amountKopecks: 10000000n })
    expect(parseObligationInput({ code: 'OB-2', amountKopecks: 125 }))
      .toEqual({ code: 'OB-2', title: null, amountKopecks: 125n })
  })

  it('rejects fractional, negative, zero or unsafe obligation amounts', () => {
    for (const amountKopecks of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '0', '-5', '1.00', '1e5', null, undefined, true]) {
      expect(() => parseObligationInput({ code: 'OB', amountKopecks })).toThrow()
    }
  })

  it('rejects invalid obligation fields and unknown keys', () => {
    for (const value of [null, {}, { code: '', amountKopecks: 1 }, { code: 'OB', amountKopecks: 1, currency: 'USD' }, { code: 'OB', amountKopecks: 1, title: 5 }, { code: 'OB', amountKopecks: 1, title: 'x'.repeat(201) }]) {
      expect(() => parseObligationInput(value)).toThrow()
    }
  })

  it('parses allocation with act/obligation ids and positive amount', () => {
    expect(parseAllocationInput({ acceptanceActId: ' act ', obligationId: ' ob ', amountKopecks: '4000000', scopeDescription: ' этап ' }))
      .toEqual({ acceptanceActId: 'act', obligationId: 'ob', amountKopecks: 4000000n, scopeDescription: 'этап' })
    for (const amountKopecks of [0, -1, 1.1, '01', '']) {
      expect(() => parseAllocationInput({ acceptanceActId: 'a', obligationId: 'o', amountKopecks })).toThrow()
    }
  })

  it('requires reversal reason and only allows explicit optional business date', () => {
    expect(parseReversalInput({ reasonCode: ' correction ' })).toEqual({ reasonCode: 'correction', businessDate: undefined })
    expect(parseReversalInput({ reasonCode: 'claim', businessDate: '2026-12-23' }).businessDate).toBe('2026-12-23')
    for (const value of [null, {}, { reasonCode: '' }, { reasonCode: 'x'.repeat(101) }, { reasonCode: 'x', amountKopecks: 1 }]) {
      expect(() => parseReversalInput(value)).toThrow()
    }
  })

  it('validates idempotency key alphabet and length', () => {
    expect(parseFinanceIdempotencyKey('abcd_EFGH-12345678')).toBe('abcd_EFGH-12345678')
    for (const value of ['', 'short', 'has space in key 123', 'ключ-кириллица-12345', 'a'.repeat(129)]) {
      expect(() => parseFinanceIdempotencyKey(value)).toThrow()
    }
  })

  it('parses cost event with allowed enum values and positive integer revision/kopecks', () => {
    expect(parseCostInput({ allocationId: ' al ', costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: ' src ', amountKopecks: '9000000' }))
      .toEqual({ allocationId: 'al', costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 'src', sourceRevision: 1, amountKopecks: 9000000n, businessDate: undefined })
    expect(parseCostInput({ allocationId: 'al', costClass: 'DELIVERY', sourceType: 'DELIVERY_PERFORMED', sourceId: 's2', sourceRevision: 2, amountKopecks: 100, businessDate: '2026-12-23' }).sourceRevision).toBe(2)
    for (const bad of [
      { allocationId: '', costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 's', amountKopecks: 1 },
      { allocationId: 'a', costClass: 'BAD', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 's', amountKopecks: 1 },
      { allocationId: 'a', costClass: 'MATERIALS', sourceType: 'BAD', sourceId: 's', amountKopecks: 1 },
      { allocationId: 'a', costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 's', amountKopecks: 1, sourceRevision: 0 },
      { allocationId: 'a', costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 's', amountKopecks: -1 },
    ]) expect(() => parseCostInput(bad)).toThrow()
  })
})

describe('Vladivostok business period', () => {
  it('rolls the business date at 14:00 UTC (midnight UTC+10)', () => {
    expect(vladivostokBusinessPeriod(new Date('2026-12-23T13:59:59.999Z')))
      .toEqual({ businessDate: new Date('2026-12-23T00:00:00.000Z'), periodKey: '2026-12' })
    expect(vladivostokBusinessPeriod(new Date('2026-12-23T14:00:00.000Z')))
      .toEqual({ businessDate: new Date('2026-12-24T00:00:00.000Z'), periodKey: '2026-12' })
  })

  it('rolls month/year at local midnight', () => {
    expect(vladivostokBusinessPeriod(new Date('2026-12-31T14:00:00.000Z')))
      .toEqual({ businessDate: new Date('2027-01-01T00:00:00.000Z'), periodKey: '2027-01' })
  })

  it('resolves explicit date without timezone conversion and rejects invalid dates', () => {
    expect(resolveBusinessPeriod('2027-02-28', new Date())).toEqual({ businessDate: new Date('2027-02-28T00:00:00.000Z'), periodKey: '2027-02' })
    for (const value of ['2027-02-29', '2026-13-01', '23.12.2026', '2026-00-10', 20261223]) {
      expect(() => resolveBusinessPeriod(value, new Date())).toThrow()
    }
  })
})
