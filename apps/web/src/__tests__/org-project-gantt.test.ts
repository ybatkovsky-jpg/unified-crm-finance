import { describe, expect, it } from 'vitest'
import { ganttBounds, ganttWindow } from '../lib/org/project-gantt'

const dueDate = '2027-01-12T15:00:00Z'
const start = Date.parse(dueDate)
describe('project gantt timing', () => {
  it('uses the existing scheduled start and duration', () => expect(ganttWindow({ dueDate, durationMinutes: 60 })).toEqual({ start, end: start + 3600000 }))
  it('represents missing duration as milestone', () => expect(ganttWindow({ dueDate })).toEqual({ start, end: start }))
  it('ignores invalid dates', () => expect(ganttWindow({ dueDate: 'invalid' })).toBeNull())
  it('does not invent negative duration', () => expect(ganttWindow({ dueDate, durationMinutes: -1 })).toEqual({ start, end: start }))
  it('includes project deadline', () => expect(ganttBounds([{ dueDate }], '2027-01-15T15:00:00Z')).toEqual({ start, end: start + 3 * 86400000 }))
  it('keeps a nonzero timeline for one milestone', () => expect(ganttBounds([{ dueDate }], dueDate)).toEqual({ start, end: start + 86400000 }))
  it('returns null for invalid empty timeline', () => expect(ganttBounds([], 'invalid')).toBeNull())
})
