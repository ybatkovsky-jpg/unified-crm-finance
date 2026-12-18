import { describe, expect, it } from 'vitest'
import {
  formatTaskDuration,
  intervalsOverlap,
  isValidTaskDurationMinutes,
  normalizeReminderOffsets,
  taskStartIso,
  taskWindow,
  toLocalDateInput,
  toLocalTimeInput,
  validateTaskScheduleFields,
} from '@/lib/task-scheduling'

describe('task scheduling validation', () => {
  it('accepts valid durations and rejects invalid ones', () => {
    for (const value of [5, 30, 60, 1440]) expect(isValidTaskDurationMinutes(value)).toBe(true)
    for (const value of [0, 4, 1441, 30.5, -30, '30', null, undefined]) {
      expect(isValidTaskDurationMinutes(value)).toBe(false)
    }
  })

  it('validates reminder offsets: array, max 5, unique, non-negative integer', () => {
    expect(validateTaskScheduleFields({})).toBeNull()
    expect(validateTaskScheduleFields({ durationMinutes: null, reminderOffsets: [] })).toBeNull()
    expect(validateTaskScheduleFields({ durationMinutes: 30, reminderOffsets: [15, 30, 60, 120, 1440] })).toBeNull()
    expect(validateTaskScheduleFields({ reminderOffsets: '30' })).not.toBeNull()
    expect(validateTaskScheduleFields({ reminderOffsets: [15, 15] })).not.toBeNull()
    expect(validateTaskScheduleFields({ reminderOffsets: [-1] })).not.toBeNull()
    expect(validateTaskScheduleFields({ reminderOffsets: [1, 2, 3, 4, 5, 6] })).not.toBeNull()
    expect(validateTaskScheduleFields({ durationMinutes: 1 })).not.toBeNull()
    expect(validateTaskScheduleFields({ durationMinutes: '60' })).not.toBeNull()
  })

  it('normalizes reminder offsets in descending order without duplicates', () => {
    expect(normalizeReminderOffsets([15, 1440, 60, 15])).toEqual([1440, 60, 15])
    expect(normalizeReminderOffsets(null)).toEqual([])
  })
})

describe('task scheduling helpers', () => {
  it('formats duration compactly', () => {
    expect(formatTaskDuration(30)).toBe('30 мин')
    expect(formatTaskDuration(60)).toBe('1 ч')
    expect(formatTaskDuration(90)).toBe('1 ч 30 мин')
    expect(formatTaskDuration(null)).toBe('—')
  })

  it('converts local date/time to ISO and back', () => {
    const iso = new Date(2026, 11, 20, 14, 30).toISOString()
    expect(taskStartIso('2026-12-20', '14:30')).toBe(iso)
    expect(toLocalDateInput(iso)).toBe('2026-12-20')
    expect(toLocalTimeInput(iso)).toBe('14:30')
    expect(taskStartIso('', '14:30')).toBeNull()
  })

  it('builds an interval from dueDate + durationMinutes (and null otherwise)', () => {
    const start = new Date('2026-12-20T09:00:00.000Z')
    const window = taskWindow(start, 90)
    expect(window?.start).toEqual(start)
    expect(window?.end.toISOString()).toBe('2026-12-20T10:30:00.000Z')
    expect(taskWindow(start, null)).toBeNull()
    expect(taskWindow(start, 0)).toBeNull()
    expect(taskWindow(null, 30)).toBeNull()
  })

  it('uses half-open interval overlap (touching boundaries do not conflict)', () => {
    const a = new Date('2026-12-20T09:00:00Z')
    const b = new Date('2026-12-20T10:00:00Z')
    const c = new Date('2026-12-20T11:00:00Z')
    expect(intervalsOverlap(a, b, b, c)).toBe(false)
    expect(intervalsOverlap(a, c, new Date('2026-12-20T10:30:00Z'), b)).toBe(true)
  })
})
