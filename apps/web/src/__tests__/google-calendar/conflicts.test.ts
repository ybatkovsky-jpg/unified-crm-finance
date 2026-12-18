import { describe, expect, it } from 'vitest'
import {
  findCrmConflicts,
  findGoogleBusyConflicts,
} from '@/lib/google-calendar/conflicts'

const start = new Date('2026-12-20T09:00:00.000Z')
const end = new Date('2026-12-20T10:00:00.000Z')
const opts = { owner: 'assignee' as const, start, end }

describe('findCrmConflicts', () => {
  it('finds overlapping active tasks and excludes the edited task', () => {
    const candidates = [
      { id: 'overlap', dueDate: new Date('2026-12-20T09:30:00Z'), durationMinutes: 30 },
      { id: 'touching', dueDate: new Date('2026-12-20T10:00:00Z'), durationMinutes: 60 },
      { id: 'edited', dueDate: new Date('2026-12-20T09:15:00Z'), durationMinutes: 30 },
      { id: 'null-date', dueDate: null, durationMinutes: 30 },
    ]
    const conflicts = findCrmConflicts(candidates, { ...opts, excludeTaskId: 'edited' })
    expect(conflicts).toEqual([
      {
        source: 'crm', owner: 'assignee',
        start: '2026-12-20T09:30:00.000Z', end: '2026-12-20T10:00:00.000Z',
      },
    ])
  })

  it('assumes 30 minutes for old tasks without duration', () => {
    const conflicts = findCrmConflicts(
      [{ id: 'legacy', dueDate: new Date('2026-12-20T08:55:00Z'), durationMinutes: null }],
      opts
    )
    expect(conflicts[0].end).toBe('2026-12-20T09:25:00.000Z')
    expect(conflicts).toHaveLength(1)
  })
})

describe('findGoogleBusyConflicts', () => {
  it('returns busy external events overlapping the slot, skipping CRM-created events', () => {
    const events = [
      {
        id: 'external', start: { dateTime: '2026-12-20T09:15:00Z' }, end: { dateTime: '2026-12-20T09:45:00Z' },
      },
      {
        id: 'crm-event', start: { dateTime: '2026-12-20T09:15:00Z' }, end: { dateTime: '2026-12-20T09:45:00Z' },
        extendedProperties: { private: { crmTaskId: 'task-1' } },
      },
      {
        id: 'other', start: { dateTime: '2026-12-20T11:00:00Z' }, end: { dateTime: '2026-12-20T12:00:00Z' },
      },
    ]
    const conflicts = findGoogleBusyConflicts(events, opts)
    expect(conflicts).toEqual([
      {
        source: 'google', owner: 'assignee',
        start: '2026-12-20T09:15:00.000Z', end: '2026-12-20T09:45:00.000Z',
      },
    ])
  })

  it('supports excluding the edited task event id', () => {
    const events = [
      { id: 'own', start: { dateTime: '2026-12-20T09:00:00Z' }, end: { dateTime: '2026-12-20T10:00:00Z' } },
    ]
    expect(findGoogleBusyConflicts(events, { ...opts, excludeEventIds: new Set(['own']) })).toEqual([])
  })
})
