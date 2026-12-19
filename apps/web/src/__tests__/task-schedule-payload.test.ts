import { describe, expect, it } from 'vitest'
import {
  EMPTY_TASK_SCHEDULE,
  taskSchedulePayload,
  taskScheduleValueFromTask,
  type TaskScheduleValue,
} from '@/components/tasks/task-schedule-fields'

describe('manual task schedule drafts', () => {
  it('prefills amount + unit from an existing task', () => {
    const value = taskScheduleValueFromTask({
      dueDate: '2026-12-20T09:00:00.000Z',
      durationMinutes: 90,
      reminderOffsets: [60, 15, 10080],
    })
    expect(value.duration).toEqual({ amount: '90', unit: 'minutes' })
    expect(value.reminders.map(({ amount, unit }) => ({ amount, unit }))).toEqual([
      { amount: '1', unit: 'hours' },
      { amount: '15', unit: 'minutes' },
      { amount: '1', unit: 'weeks' },
    ])
  })

  it('converts manual duration and multiple reminders of any unit to minutes', () => {
    const value: TaskScheduleValue = {
      dueDate: '2026-12-20',
      dueTime: '10:00',
      duration: { amount: '1.5', unit: 'hours' },
      reminders: [
        { id: 'a', amount: '2', unit: 'days' },
        { id: 'b', amount: '1', unit: 'weeks' },
        { id: 'c', amount: '1', unit: 'months' },
        { id: 'd', amount: '30', unit: 'minutes' },
      ],
    }
    expect(taskSchedulePayload(value)).toEqual({
      ok: true,
      durationMinutes: 90,
      reminderOffsets: [2880, 10080, 43200, 30],
    })
  })

  it('uses the default duration for an empty schedule', () => {
    expect(taskSchedulePayload(EMPTY_TASK_SCHEDULE)).toEqual({
      ok: true,
      durationMinutes: 30,
      reminderOffsets: [],
    })
  })

  it('rejects empty, duplicate or too many reminders', () => {
    const base: TaskScheduleValue = {
      ...EMPTY_TASK_SCHEDULE,
      duration: { ...EMPTY_TASK_SCHEDULE.duration },
      reminders: [],
    }
    expect(taskSchedulePayload({
      ...base,
      reminders: [{ id: 'x', amount: '', unit: 'minutes' }],
    })).toMatchObject({ ok: false })
    expect(taskSchedulePayload({
      ...base,
      reminders: [
        { id: 'a', amount: '1', unit: 'hours' },
        { id: 'b', amount: '60', unit: 'minutes' },
      ],
    })).toMatchObject({ ok: false })
    expect(taskSchedulePayload({
      ...base,
      reminders: ['15', '30', '45', '60', '90', '120'].map((amount, index) => ({
        id: String(index), amount, unit: 'minutes' as const,
      })),
    })).toMatchObject({ ok: false })
  })

  it('rejects a zero or non-numeric duration', () => {
    expect(taskSchedulePayload({
      ...EMPTY_TASK_SCHEDULE,
      duration: { amount: '0', unit: 'minutes' },
    })).toMatchObject({ ok: false })
    expect(taskSchedulePayload({
      ...EMPTY_TASK_SCHEDULE,
      duration: { amount: '', unit: 'hours' },
    })).toMatchObject({ ok: false })
  })
})
