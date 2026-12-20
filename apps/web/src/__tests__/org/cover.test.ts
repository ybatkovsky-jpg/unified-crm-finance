import { describe, expect, it } from 'vitest'
import { coveredUser, parsePeriod, workDay } from '@/lib/org/cover'

describe('Замещения', () => {
  const now = new Date('2026-03-01T21:00:00Z')
  it('uses the Moscow date and includes the end of the last day', () => {
    expect(workDay(now)).toEqual(new Date('2026-03-02'))
    const covers = [{ ...parsePeriod('2026-03-02', '2026-03-02', now), substituteId: 'b' }]
    expect(coveredUser('a', covers, now)).toBe('b')
    expect(coveredUser('a', covers, new Date('2026-03-02T20:59:59Z'))).toBe('b')
    expect(coveredUser('a', covers, new Date('2026-03-02T21:00:00Z'))).toBe('a')
  })
  it.each([
    ['2026-03-01', '2026-03-03'],
    ['2026-03-03', '2026-03-02'],
    ['2026-04-31', '2026-05-01'],
    ['2026-03-02', ''],
  ])('rejects invalid intervals %s / %s', (from, to) => {
    expect(() => parsePeriod(from, to, now)).toThrow()
  })
})
