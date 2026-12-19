import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { ValidationError } from '@/lib/db/errors'
import { assignPublishedPrograms, saveProgram } from '@/lib/db/learning'
import { parseProgram } from '@/lib/learning/program'
import draft from '@/lib/learning/sales-draft.json'
import { materializeTaskReminders } from '@/lib/notifications/task-reminders'

const mocks = vi.hoisted(() => ({ tasks: vi.fn(), existing: vi.fn(), notify: vi.fn() }))
vi.mock('@/lib/db/prisma', () => ({
  prisma: { task: { findMany: mocks.tasks }, notification: { findMany: mocks.existing } },
}))
vi.mock('@/lib/notifications/events', () => ({ notify: mocks.notify }))
vi.mock('@/lib/db/task-audit', () => ({ auditTask: vi.fn() }))

async function assign(input: unknown) {
  const create = vi.fn().mockResolvedValue({ id: 'p' })
  const task = vi.fn()
  const tx = {
    $queryRaw: vi.fn(),
    user: { findUnique: async () => ({ isActive: true, UserRole: [{ Role: { code: 'manager_designer' } }] }) },
    learningProgram: {
      create,
      findMany: async () => [{ ...create.mock.calls[0][0].data, id: 'p', publishedAt: new Date() }],
    },
    learningAssignment: { findUnique: vi.fn(), create: vi.fn() },
    task: { create: task },
    notification: { create: vi.fn() },
    auditLog: { create: vi.fn() },
  } as unknown as Prisma.TransactionClient
  await saveProgram(tx, input, 'admin')
  expect(await assignPublishedPrograms(tx, 'u', 'admin')).toBe(1)
  expect(task).toHaveBeenCalledTimes(1)
  return { saved: create.mock.calls[0][0].data, task: task.mock.calls[0][0].data }
}

describe('LMS-14', () => {
  beforeEach(() => { vi.resetAllMocks() })

  it.each([{ offsets: [] }, { offsets: [43200, 60, 1] }])('accepts $offsets', ({ offsets }) => {
    expect(parseProgram({ ...draft, reminderOffsets: offsets }).reminderOffsets).toEqual(offsets)
  })

  it.each([[5, 5], [0], [-1], [43201], [1.5], ['5'], null, 5].map(offsets => ({ offsets })))(
    'rejects $offsets', ({ offsets }) => {
      expect(() => parseProgram({ ...draft, reminderOffsets: offsets })).toThrow(ValidationError)
    })

  it('keeps reminders disabled for legacy JSON', async () => {
    const { saved, task } = await assign(draft)
    expect(saved.reminderOffsets).toEqual([])
    expect(task.reminderOffsets).toEqual([])
    mocks.tasks.mockResolvedValue([task])
    expect(await materializeTaskReminders('u', task.dueDate)).toBe(0)
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('copies draft offsets to the learning task and skips previously sent keys including read ones', async () => {
    const reminderOffsets = [60, 10]
    const { saved, task } = await assign({ ...draft, reminderOffsets })
    expect(saved.reminderOffsets).toEqual(reminderOffsets)
    expect(task).toMatchObject({ reminderOffsets, assigneeId: 'u', id: expect.stringMatching(/^learning:/) })
    const due = task.dueDate.getTime()
    const poll = (ms: number) => materializeTaskReminders('u', new Date(due - ms))
    const key = `task_reminder:${task.id}:${due}:60`
    mocks.tasks.mockResolvedValue([task])
    mocks.existing.mockResolvedValueOnce([]).mockResolvedValue([{ dedupeKey: key }])
    expect(await poll(3600001)).toBe(0)
    expect(await poll(3600000)).toBe(1)
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u', type: 'task_reminder', dedupeKey: key, link: '/learning',
      message: expect.stringContaining('до окончания срока обучения осталось 1 ч'),
    }))
    expect(await poll(3599999)).toBe(0)
    expect(mocks.existing.mock.calls[1][0].where).toEqual({ userId: 'u', dedupeKey: { in: [key] } })
    expect(await poll(600000)).toBe(1)
    expect(mocks.notify).toHaveBeenCalledTimes(2)
    expect(mocks.notify).toHaveBeenLastCalledWith(expect.objectContaining({
      dedupeKey: `task_reminder:${task.id}:${due}:10`,
    }))
  })

  it('excludes done and soft-deleted learning tasks from the Prisma query', async () => {
    const { task } = await assign({ ...draft, reminderOffsets: [10] })
    const rows = [
      { ...task, status: 'done', deletedAt: null },
      { ...task, status: 'todo', deletedAt: new Date() },
    ]
    mocks.tasks.mockImplementation(({ where }) => rows.filter(row =>
      where.status.in.includes(row.status) && row.deletedAt === where.deletedAt))
    expect(await materializeTaskReminders('u', task.dueDate)).toBe(0)
    expect(mocks.tasks.mock.calls[0][0].where).toMatchObject({
      assigneeId: 'u', deletedAt: null, status: { in: ['todo', 'in_progress'] },
    })
    expect(mocks.notify).not.toHaveBeenCalled()
  })
})
