import { describe, expect, it } from 'vitest'
import { previewDates, scheduledOccurrences } from '@/lib/org/rrule'
import { validateTemplateDetails } from '@/lib/db/task-templates'

const start = new Date('2026-12-01T00:00:00Z')
const rule = 'FREQ=DAILY'
const iso = (dates: Date[]) => dates.map(d => d.toISOString())

describe('ORG-03A.1 recurrence details', () => {
  it.each([0,101,-1,1.5])('rejects invalid count %s', count => {
    expect(() => previewDates(rule,start,count)).toThrow()
  })
  it('rejects invalid start and end dates', () => {
    expect(() => previewDates(rule,new Date(NaN))).toThrow()
    expect(() => previewDates(rule,start,5,{dtEnd:new Date(NaN)})).toThrow()
    expect(() => previewDates(rule,start,5,{dtEnd:new Date('2026-11-30')})).toThrow()
  })
  it('fills count after exclusions', () => {
    expect(iso(previewDates(rule,start,2,{excludedDays:['2026-12-01','2026-12-03']}))).toEqual([
      '2026-12-02T00:00:00.000Z','2026-12-04T00:00:00.000Z'
    ])
  })
  it('respects dtEnd even when exclusions reduce count', () => {
    expect(previewDates(rule,start,5,{dtEnd:new Date('2026-12-02'),excludedDays:['2026-12-01']})).toEqual([new Date('2026-12-02')])
  })
  it('preserves occurrence identity when applying Moscow clock', () => {
    expect(scheduledOccurrences([start],{startClock:'09:30'})).toEqual([{plannedDate:start,dueDate:new Date('2026-12-01T06:30:00Z')}])
  })
  it('does not generate while paused', () => {
    expect(scheduledOccurrences([start],{pausedAt:start})).toEqual([])
    expect(previewDates(rule,start,5,{pausedAt:start})).toEqual([])
  })
  it('skips closed pause intervals after resume', () => {
    expect(iso(previewDates(rule,start,2,{pauseHistory:[{from:'2026-12-01T00:00:00Z',to:'2026-12-03T00:00:00Z'}]}))).toEqual([
      '2026-12-03T00:00:00.000Z','2026-12-04T00:00:00.000Z'
    ])
  })
  it('handles month end and leap February', () => {
    expect(iso(previewDates('FREQ=MONTHLY;BYMONTHDAY=-1',new Date('2028-01-31'),3))).toEqual([
      '2028-01-31T00:00:00.000Z','2028-02-29T00:00:00.000Z','2028-03-31T00:00:00.000Z'
    ])
  })
  it.each([{startClock:'24:00'},{durationMinutes:0},{excludedDays:['2026-02-30']},{checklist:[' ']},{instructionId:''}])('rejects invalid details %j', details => {
    expect(() => validateTemplateDetails(details)).toThrow()
  })
  it('accepts valid details', () => {
    expect(() => validateTemplateDetails({startClock:'09:30',durationMinutes:60,excludedDays:['2028-02-29'],checklist:['Check'],instructionId:'instruction-1'})).not.toThrow()
  })
})
