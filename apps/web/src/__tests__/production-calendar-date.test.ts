import { describe, expect, it } from 'vitest'
import { parseProductionCalendarDate } from '@/lib/db/production-calendar-date'
import { ValidationError } from '@/lib/db/errors'

describe('production calendar dates', () => {
  it.each(['2024-02-29','2000-02-29','2026-01-01','2026-12-31'])('stores %s at UTC midnight', value => {
    expect(parseProductionCalendarDate(value)?.toISOString()).toBe(value+'T00:00:00.000Z')
  })
  it.each([null,undefined,''])('preserves empty compatibility: %s', value => {
    expect(parseProductionCalendarDate(value)).toBeNull()
  })
  it.each(['2026-02-29','1900-02-29','2024-02-30','2026-04-31','2026-00-01','2026-13-01','2026-01-00','2026-1-01',' 2026-01-01','2026-01-01T00:00:00Z','2026-01-01T00:00:00+10:00','2026-01-01T24:00:00Z',42,true,{},[]])('rejects invalid input %j', value => {
    expect(() => parseProductionCalendarDate(value)).toThrow(ValidationError)
  })
})
