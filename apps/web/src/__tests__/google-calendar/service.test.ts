import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    googleCalendarConnection: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    task: { findMany: vi.fn() },
    taskCalendarEvent: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
  },
}))

vi.mock('@/lib/google-calendar/crypto', () => ({
  decryptSecret: vi.fn(() => 'refresh-token'),
  encryptSecret: vi.fn(() => 'encrypted-token'),
}))

vi.mock('@/lib/google-calendar/oauth', () => {
  class GoogleOAuthError extends Error {
    code: string
    status: number
    constructor(code: string, message: string, status = 0) {
      super(message)
      this.name = 'GoogleOAuthError'
      this.code = code
      this.status = status
    }
  }
  return {
    GoogleOAuthError,
    exchangeGoogleCode: vi.fn(),
    fetchGoogleUserInfo: vi.fn(),
    refreshGoogleAccessToken: vi.fn(),
    revokeGoogleToken: vi.fn(),
  }
})

vi.mock('@/lib/google-calendar/api', () => {
  class GoogleCalendarApiError extends Error {
    status: number
    constructor(message: string, status: number) {
      super(message)
      this.name = 'GoogleCalendarApiError'
      this.status = status
    }
  }
  return {
    GoogleCalendarApiError,
    listGoogleCalendarEvents: vi.fn(),
    insertGoogleCalendarEvent: vi.fn(),
    patchGoogleCalendarEvent: vi.fn(),
    deleteGoogleCalendarEvent: vi.fn(),
  }
})

import { prisma } from '@/lib/db/prisma'
import { refreshGoogleAccessToken } from '@/lib/google-calendar/oauth'
import {
  GoogleCalendarApiError,
  deleteGoogleCalendarEvent,
  insertGoogleCalendarEvent,
  listGoogleCalendarEvents,
  patchGoogleCalendarEvent,
} from '@/lib/google-calendar/api'
import {
  calendarFeed,
  findTaskConflicts,
  reconcileUserTaskCalendar,
} from '@/lib/google-calendar/service'

const connection = {
  id: 'conn-1',
  userId: 'user-1',
  googleEmail: 'user@example.com',
  refreshTokenEnc: 'encrypted',
  scope: 'openid email https://www.googleapis.com/auth/calendar.events',
  calendarId: 'primary',
  status: 'connected',
  lastError: null,
  lastSyncedAt: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
}

const task = {
  id: 'task-1',
  title: 'Созвон с клиентом',
  description: 'Обсудить замер',
  dueDate: new Date('2026-12-20T09:00:00.000Z'),
  durationMinutes: 60,
  reminderOffsets: [60, 15],
}

const mapping = {
  id: 'map-1',
  taskId: 'task-1',
  userId: 'user-1',
  googleEventId: 'event-old',
  calendarId: 'primary',
  eventStart: new Date('2026-12-19T09:00:00.000Z'),
  eventEnd: new Date('2026-12-19T10:00:00.000Z'),
  createdAt: new Date('2026-12-19T00:00:00.000Z'),
  updatedAt: new Date('2026-12-19T00:00:00.000Z'),
}

describe('reconcileUserTaskCalendar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.googleCalendarConnection.findUnique).mockResolvedValue(connection as any)
    vi.mocked(prisma.googleCalendarConnection.update).mockResolvedValue(connection as any)
    vi.mocked(prisma.googleCalendarConnection.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked(prisma.task.findMany).mockResolvedValue([task] as any)
    vi.mocked(prisma.taskCalendarEvent.findMany).mockResolvedValue([] as any)
    vi.mocked(prisma.taskCalendarEvent.deleteMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked(prisma.taskCalendarEvent.update).mockResolvedValue(mapping as any)
    vi.mocked(prisma.taskCalendarEvent.create).mockResolvedValue(mapping as any)
    vi.mocked(refreshGoogleAccessToken).mockResolvedValue({ access_token: 'access-token' } as any)
    vi.mocked(insertGoogleCalendarEvent).mockResolvedValue('event-new')
    vi.mocked(patchGoogleCalendarEvent).mockResolvedValue(undefined)
    vi.mocked(deleteGoogleCalendarEvent).mockResolvedValue(undefined)
  })

  const feed = () => calendarFeed(connection.userId, new Date('2026-12-20'), new Date('2026-12-21'))

  it('limits disconnected feeds to assigned local tasks', async () => {
    vi.mocked(prisma.googleCalendarConnection.findUnique).mockResolvedValueOnce(null)
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([{ ...task, type: 'org' }] as any)
    expect((await feed()).events).toMatchObject([{ sourceKind: 'org', end: '2026-12-20T10:00:00.000Z' }])
    expect(prisma.task.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ assigneeId: connection.userId, deletedAt: null }),
    }))
  })

  it('skips mirrored events and keeps all-day entries', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([task] as any)
    vi.mocked(listGoogleCalendarEvents).mockResolvedValueOnce([
      { start: { dateTime: task.dueDate.toISOString() }, extendedProperties: { private: { crmTaskId: task.id } } },
      { start: { date: '2026-12-20' } },
    ] as any)
    expect((await feed()).events).toMatchObject([{ id: task.id }, { sourceKind: 'google', allDay: true }])
  })

  it('retains local tasks during a Google outage', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([task] as any)
    vi.mocked(listGoogleCalendarEvents).mockRejectedValueOnce(new Error('offline'))
    expect(await feed()).toMatchObject({ unavailable: true, events: [{ id: task.id }] })
  })

  it('creates a Google event and mapping for a new timed task', async () => {
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result).toMatchObject({ skipped: false, created: 1, updated: 0, removed: 0, failed: 0 })
    expect(insertGoogleCalendarEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        summary: 'Созвон с клиентом',
        start: { dateTime: '2026-12-20T09:00:00.000Z' },
        end: { dateTime: '2026-12-20T10:00:00.000Z' },
        reminders: {
          useDefault: false,
          overrides: [
            { method: 'popup', minutes: 60 },
            { method: 'popup', minutes: 15 },
          ],
        },
      }),
      'primary'
    )
    expect(prisma.taskCalendarEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: 'task-1',
        userId: 'user-1',
        googleEventId: 'event-new',
        eventStart: new Date('2026-12-20T09:00:00.000Z'),
        eventEnd: new Date('2026-12-20T10:00:00.000Z'),
      }),
    })
    expect(prisma.googleCalendarConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1' },
        data: expect.objectContaining({ status: 'connected', lastError: null, lastSyncedAt: expect.any(Date) }),
      })
    )
  })

  it('patches an existing event and mapping when the task changes', async () => {
    vi.mocked(prisma.taskCalendarEvent.findMany).mockResolvedValue([mapping] as any)
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result).toMatchObject({ created: 0, updated: 1, removed: 0, failed: 0 })
    expect(patchGoogleCalendarEvent).toHaveBeenCalledWith(
      'access-token',
      'event-old',
      expect.objectContaining({ summary: 'Созвон с клиентом' }),
      'primary'
    )
    expect(prisma.taskCalendarEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'map-1' },
        data: expect.objectContaining({
          eventStart: new Date('2026-12-20T09:00:00.000Z'),
          eventEnd: new Date('2026-12-20T10:00:00.000Z'),
        }),
      })
    )
    expect(insertGoogleCalendarEvent).not.toHaveBeenCalled()
  })

  it('removes the Google event when the task is no longer active/timed', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValue([] as any)
    vi.mocked(prisma.taskCalendarEvent.findMany).mockResolvedValue([mapping] as any)
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result).toMatchObject({ skipped: false, removed: 1, failed: 0 })
    expect(deleteGoogleCalendarEvent).toHaveBeenCalledWith('access-token', 'event-old', 'primary')
    expect(prisma.taskCalendarEvent.deleteMany).toHaveBeenCalledWith({ where: { id: 'map-1' } })
  })

  it('recreates a missing Google event after a 404 on patch', async () => {
    vi.mocked(prisma.taskCalendarEvent.findMany).mockResolvedValue([mapping] as any)
    vi.mocked(patchGoogleCalendarEvent).mockRejectedValueOnce(
      new GoogleCalendarApiError('Not Found', 404)
    )
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result).toMatchObject({ created: 1, updated: 0, failed: 0 })
    expect(insertGoogleCalendarEvent).toHaveBeenCalledTimes(1)
    expect(prisma.taskCalendarEvent.create).toHaveBeenCalledTimes(1)
  })

  it('removes a stale mapping even if the Google event is already gone', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValue([] as any)
    vi.mocked(prisma.taskCalendarEvent.findMany).mockResolvedValue([mapping] as any)
    vi.mocked(deleteGoogleCalendarEvent).mockRejectedValueOnce(
      new GoogleCalendarApiError('Gone', 410)
    )
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result.removed).toBe(0)
    expect(result.failed).toBe(1)
    expect(prisma.taskCalendarEvent.deleteMany).not.toHaveBeenCalled()
    expect(prisma.googleCalendarConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'connected', lastError: expect.any(String) }),
      })
    )
  })

  it('skips needs_reauth connections without calling Google', async () => {
    vi.mocked(prisma.googleCalendarConnection.findUnique).mockResolvedValueOnce({
      ...connection, status: 'needs_reauth',
    } as any)
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result.skipped).toBe(true)
    expect(refreshGoogleAccessToken).not.toHaveBeenCalled()
    expect(insertGoogleCalendarEvent).not.toHaveBeenCalled()
  })

  it('marks a token without the Calendar events scope as needing reconnection', async () => {
    vi.mocked(prisma.googleCalendarConnection.findUnique).mockResolvedValueOnce({
      ...connection, scope: 'openid https://www.googleapis.com/auth/userinfo.email',
    } as any)
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result.skipped).toBe(true)
    expect(prisma.googleCalendarConnection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1' },
        data: expect.objectContaining({ status: 'needs_reauth' }),
      })
    )
    expect(insertGoogleCalendarEvent).not.toHaveBeenCalled()
  })

  it('turns a 403 insufficient-scope response into needs_reauth state', async () => {
    vi.mocked(prisma.taskCalendarEvent.findMany).mockResolvedValue([mapping] as any)
    vi.mocked(patchGoogleCalendarEvent).mockRejectedValueOnce(
      new GoogleCalendarApiError('Request had insufficient authentication scopes.', 403)
    )
    const result = await reconcileUserTaskCalendar('user-1')
    expect(result.failed).toBe(1)
    expect(prisma.googleCalendarConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1' },
        data: expect.objectContaining({ status: 'needs_reauth' }),
      })
    )
  })
})

describe('findTaskConflicts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.googleCalendarConnection.findUnique).mockResolvedValue(connection as any)
    vi.mocked(refreshGoogleAccessToken).mockResolvedValue({ access_token: 'access-token' } as any)
  })

  it('combines Google busy intervals and overlapping CRM tasks for the actor', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([
      { id: 'other', dueDate: new Date('2026-12-20T09:30:00Z'), durationMinutes: 30 },
    ] as any)
    vi.mocked(listGoogleCalendarEvents).mockResolvedValue([
      {
        id: 'external',
        start: { dateTime: '2026-12-20T09:15:00Z' },
        end: { dateTime: '2026-12-20T09:45:00Z' },
      },
      {
        id: 'own-task-event',
        start: { dateTime: '2026-12-20T09:00:00Z' },
        end: { dateTime: '2026-12-20T09:30:00Z' },
        extendedProperties: { private: { crmTaskId: 'some-crm-task' } },
      },
    ] as any)

    const result = await findTaskConflicts({
      actorId: 'user-1',
      start: new Date('2026-12-20T09:00:00Z'),
      durationMinutes: 60,
    })
    expect(result.conflicts).toHaveLength(2)
    // Сортировка по времени начала: внешнее событие (09:15) раньше задачи CRM (09:30).
    expect(result.conflicts.map((c) => c.source)).toEqual(['google', 'crm'])
    expect(result.conflicts.every((c) => c.owner === 'self')).toBe(true)
  })

  it('does not blow up when the Google check fails', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValue([] as any)
    vi.mocked(listGoogleCalendarEvents).mockRejectedValueOnce(new Error('google unavailable'))
    const result = await findTaskConflicts({
      actorId: 'user-1',
      start: new Date('2026-12-20T09:00:00Z'),
      durationMinutes: 60,
    })
    expect(result.conflicts).toEqual([])
  })
})
