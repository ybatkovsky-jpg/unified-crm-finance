import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    task: { findMany: vi.fn() },
    notification: { findMany: vi.fn() },
  },
}))

vi.mock('@/lib/notifications/events', () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}))

import { prisma } from '@/lib/db/prisma'
import { notify } from '@/lib/notifications/events'
import {
  collectDueTaskReminders,
  materializeTaskReminders,
} from '@/lib/notifications/task-reminders'

const now = new Date('2026-12-20T10:00:00.000Z')

describe('collectDueTaskReminders', () => {
  it('fires only when the reminder offset time has arrived', () => {
    const task = {
      id: 't1',
      title: 'Созвон',
      dueDate: new Date('2026-12-20T11:00:00.000Z'),
      reminderOffsets: [60, 30],
    }
    // now = 10:00: напоминание за 60 минут наступило ровно сейчас, за 30 — ещё нет.
    const due = collectDueTaskReminders([task], now)
    expect(due).toHaveLength(1)
    expect(due[0].offsetMinutes).toBe(60)
    expect(due[0].dedupeKey).toBe(
      `task_reminder:t1:${new Date('2026-12-20T11:00:00.000Z').getTime()}:60`
    )
    expect(due[0].message).toContain('через 1 ч')
  })

  it('supports multiple due reminders at once and ignores future ones', () => {
    const due = collectDueTaskReminders(
      [{
        id: 't2',
        title: 'Встреча',
        dueDate: new Date('2026-12-20T10:20:00.000Z'),
        reminderOffsets: [1440, 120, 60, 30, 15],
      }],
      now
    )
    expect(due.map((d) => d.offsetMinutes).sort((a, b) => a - b)).toEqual([30, 60, 120, 1440])
  })

  it('does not duplicate identical offsets and handles already-started tasks within grace', () => {
    const due = collectDueTaskReminders(
      [{
        id: 't3', title: 'Просроченная', dueDate: new Date('2026-12-20T09:00:00.000Z'),
        reminderOffsets: [30, 30],
      }],
      now
    )
    expect(due).toHaveLength(1)
    expect(due[0].message).toContain('уже наступило')
  })

  it('skips reminders older than the 24h grace period and tasks without due date', () => {
    expect(collectDueTaskReminders([
      { id: 'old', title: 'Old', dueDate: new Date('2026-12-18T09:00:00Z'), reminderOffsets: [30] },
      { id: 'nodate', title: 'No date', dueDate: null, reminderOffsets: [30] },
    ], now)).toEqual([])
  })
})

describe('materializeTaskReminders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('creates only missing notifications and checks read ones via dedupe keys', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([
      {
        id: 't1', title: 'Созвон', dueDate: new Date('2026-12-20T10:30:00.000Z'),
        reminderOffsets: [60, 30],
      },
    ] as any)
    vi.mocked(prisma.notification.findMany).mockResolvedValueOnce([
      { dedupeKey: `task_reminder:t1:${new Date('2026-12-20T10:30:00.000Z').getTime()}:30` },
    ] as any)

    const count = await materializeTaskReminders('user-1', now)
    expect(count).toBe(1)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: `task_reminder:t1:${new Date('2026-12-20T10:30:00.000Z').getTime()}:60`,
      })
    )
  })

  it('creates the reminder with task link and dedupeKey, and returns the number created', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([
      {
        id: 't1', title: 'Созвон', dueDate: new Date('2026-12-20T10:30:00.000Z'),
        reminderOffsets: [30],
      },
    ] as any)
    vi.mocked(prisma.notification.findMany).mockResolvedValueOnce([])
    const count = await materializeTaskReminders('user-1', now)
    expect(count).toBe(1)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        type: 'task_reminder',
        level: 'warning',
        link: '/tasks#task-t1',
        dedupeKey: `task_reminder:t1:${new Date('2026-12-20T10:30:00.000Z').getTime()}:30`,
      })
    )
  })

  it('queries only active not-deleted tasks of the user', async () => {
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
    await materializeTaskReminders('user-1', now)
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assigneeId: 'user-1', deletedAt: null,
          status: { in: ['todo', 'in_progress'] },
        }),
      })
    )
    expect(prisma.notification.findMany).not.toHaveBeenCalled()
  })
})
