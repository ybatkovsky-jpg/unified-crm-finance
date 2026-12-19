import { describe, expect, it } from 'vitest'
import {
  buildGoogleTaskEvent,
  extractBusyIntervals,
  type TaskEventSource,
} from '@/lib/google-calendar/task-event'

const baseTask: TaskEventSource = {
  id: 'task-1',
  title: 'Созвон с клиентом',
  description: 'Обсудить замер',
  dueDate: new Date('2026-12-20T09:00:00.000Z'),
  durationMinutes: 90,
  reminderOffsets: [15, 60, 1440],
}

describe('buildGoogleTaskEvent', () => {
  it('maps title, description and duration into start/end', () => {
    const event = buildGoogleTaskEvent(baseTask, { appOrigin: 'https://crm.promebel.su/' })
    expect(event).not.toBeNull()
    expect(event!.summary).toBe('Созвон с клиентом')
    expect(event!.start.dateTime).toBe('2026-12-20T09:00:00.000Z')
    expect(event!.end.dateTime).toBe('2026-12-20T10:30:00.000Z')
    expect(event!.description).toContain('Обсудить замер')
    expect(event!.description).toContain('https://crm.promebel.su/tasks#task-task-1')
    expect(event!.source?.url).toBe('https://crm.promebel.su/tasks#task-task-1')
    expect(event!.extendedProperties.private.crmTaskId).toBe('task-1')
  })

  it('passes every selected reminder as a Google popup override', () => {
    const event = buildGoogleTaskEvent(baseTask)
    expect(event!.reminders).toEqual({
      useDefault: false,
      overrides: [
        { method: 'popup', minutes: 1440 },
        { method: 'popup', minutes: 60 },
        { method: 'popup', minutes: 15 },
      ],
    })
  })

  it('disables default reminders when no reminder is selected', () => {
    const event = buildGoogleTaskEvent({ ...baseTask, reminderOffsets: [] })
    expect(event!.reminders).toEqual({ useDefault: false, overrides: [] })
    expect(event!.description).toBe('Обсудить замер')
    expect(event!.source).toBeUndefined()
  })

  it('sends only Google-supported reminder offsets (up to 4 weeks) as popup overrides', () => {
    const event = buildGoogleTaskEvent({
      ...baseTask,
      reminderOffsets: [43200, 40321, 40320, 10080, 60],
    })
    expect(event!.reminders).toEqual({
      useDefault: false,
      overrides: [
        { method: 'popup', minutes: 40320 },
        { method: 'popup', minutes: 10080 },
        { method: 'popup', minutes: 60 },
      ],
    })
  })

  it('returns null when the task is not a timed event', () => {
    expect(buildGoogleTaskEvent({ ...baseTask, durationMinutes: null })).toBeNull()
    expect(buildGoogleTaskEvent({ ...baseTask, dueDate: null })).toBeNull()
    expect(buildGoogleTaskEvent({ ...baseTask, durationMinutes: 0 })).toBeNull()
  })
})

describe('extractBusyIntervals', () => {
  it('keeps opaque timed events and maps CRM provenance', () => {
    const intervals = extractBusyIntervals([
      {
        id: 'e1',
        start: { dateTime: '2026-12-20T09:00:00Z' },
        end: { dateTime: '2026-12-20T10:00:00Z' },
        extendedProperties: { private: { crmTaskId: 'task-1' } },
      },
      {
        id: 'e2',
        start: { dateTime: '2026-12-20T11:00:00Z' },
        end: { dateTime: '2026-12-20T12:00:00Z' },
      },
    ])
    expect(intervals).toHaveLength(2)
    expect(intervals[0].crmTaskId).toBe('task-1')
    expect(intervals[1].crmTaskId).toBeUndefined()
  })

  it('ignores cancelled, transparent, all-day and invalid events', () => {
    const intervals = extractBusyIntervals([
      { id: 'cancelled', status: 'cancelled', start: { dateTime: '2026-12-20T09:00:00Z' }, end: { dateTime: '2026-12-20T10:00:00Z' } },
      { id: 'free', transparency: 'transparent', start: { dateTime: '2026-12-20T09:00:00Z' }, end: { dateTime: '2026-12-20T10:00:00Z' } },
      { id: 'allday', start: { date: '2026-12-20' }, end: { date: '2026-12-21' } },
      { id: 'invalid', start: { dateTime: 'not-a-date' }, end: { dateTime: '2026-12-20T10:00:00Z' } },
      { start: { dateTime: '2026-12-20T09:00:00Z' }, end: { dateTime: '2026-12-20T10:00:00Z' } },
    ])
    expect(intervals).toEqual([])
  })
})
