import { describe, expect, it } from 'vitest'
import {
  TASK_DURATION_MAX_MINUTES,
  formatTaskDuration,
  intervalsOverlap,
  isValidTaskDurationMinutes,
  normalizeReminderOffsets,
  splitMinutesToTimeAmount,
  taskStartIso,
  taskWindow,
  timeAmountToMinutes,
  toLocalDateInput,
  toLocalTimeInput,
  validateTaskScheduleFields,
} from '@/lib/task-scheduling'

describe('task scheduling validation', () => {
  it('accepts valid durations and rejects invalid ones', () => {
    for (const value of [1, 5, 30, 60, 90, 1440, 10080, 43200, 525600, TASK_DURATION_MAX_MINUTES]) {
      expect(isValidTaskDurationMinutes(value)).toBe(true)
    }
    for (const value of [0, -1, TASK_DURATION_MAX_MINUTES + 1, 30.5, '30', null, undefined]) {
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
    expect(validateTaskScheduleFields({ durationMinutes: 1 })).toBeNull()
    expect(validateTaskScheduleFields({ durationMinutes: 0 })).not.toBeNull()
    expect(validateTaskScheduleFields({ reminderOffsets: [43200, 525600] })).toBeNull()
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
    expect(formatTaskDuration(1440)).toBe('1 дн')
    expect(formatTaskDuration(10080)).toBe('1 нед')
    expect(formatTaskDuration(43200)).toBe('1 мес')
    expect(formatTaskDuration(525600)).toBe('1 г')
    expect(formatTaskDuration(null)).toBe('—')
  })

  it('converts manual amount + unit to minutes (including fractional hours)', () => {
    expect(timeAmountToMinutes('30', 'minutes')).toBe(30)
    expect(timeAmountToMinutes('1.5', 'hours')).toBe(90)
    expect(timeAmountToMinutes('1,5', 'hours')).toBe(90)
    expect(timeAmountToMinutes('2', 'days')).toBe(2880)
    expect(timeAmountToMinutes('1', 'weeks')).toBe(10080)
    expect(timeAmountToMinutes('2', 'months')).toBe(86400)
    expect(timeAmountToMinutes('1', 'years')).toBe(525600)
    expect(timeAmountToMinutes('', 'hours')).toBeNull()
    expect(timeAmountToMinutes('abc', 'hours')).toBeNull()
    expect(timeAmountToMinutes('-1', 'hours')).toBeNull()
  })

  it('splits saved minutes into the largest exact unit for editing', () => {
    expect(splitMinutesToTimeAmount(30)).toEqual({ amount: '30', unit: 'minutes' })
    expect(splitMinutesToTimeAmount(60)).toEqual({ amount: '1', unit: 'hours' })
    expect(splitMinutesToTimeAmount(90)).toEqual({ amount: '90', unit: 'minutes' })
    expect(splitMinutesToTimeAmount(1440)).toEqual({ amount: '1', unit: 'days' })
    expect(splitMinutesToTimeAmount(10080)).toEqual({ amount: '1', unit: 'weeks' })
    expect(splitMinutesToTimeAmount(43200)).toEqual({ amount: '1', unit: 'months' })
    expect(splitMinutesToTimeAmount(525600)).toEqual({ amount: '1', unit: 'years' })
    expect(splitMinutesToTimeAmount(0)).toEqual({ amount: '0', unit: 'minutes' })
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
