import { beforeEach, describe, expect, it, vi } from 'vitest'
const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn().mockResolvedValue([]),
  user: { findUnique: vi.fn() },
  learningAssignment: { findFirst: vi.fn() },
  learningAttempt: { findMany: vi.fn(), create: vi.fn() },
  task: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: { $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) } }))
vi.mock('@/lib/db/task-audit', () => ({ auditTask: vi.fn() }))
import { startAttempt } from '@/lib/db/learning'
import { tasks } from '@/lib/db/tasks'
import draft from '@/lib/learning/sales-draft-v2.json'

beforeEach(() => {
  vi.clearAllMocks()
  tx.user.findUnique.mockResolvedValue({ isActive: true, deletedAt: null, UserRole: [{ Role: { code: 'manager_designer' } }] })
  tx.learningAssignment.findFirst.mockResolvedValue({ completedAt: null, program: draft, acknowledged: draft.materials.map(m => m.id) })
  tx.task.findUnique.mockResolvedValue({ id: 'learning:1', deletedAt: null, status: 'todo' })
})

describe('learning attempt guards', () => {
  it('rejects a new attempt during cooldown', async () => {
    tx.learningAttempt.findMany.mockResolvedValue([{ number: 1, submittedAt: new Date() }])
    await expect(startAttempt('a', 'u')).rejects.toThrow('Перерыв')
    expect(tx.learningAttempt.create).not.toHaveBeenCalled()
  })
  it('rejects exhausted attempts even after cooldown', async () => {
    tx.learningAttempt.findMany.mockResolvedValue(Array.from({ length: draft.maxAttempts }, (_, i) => ({ number: draft.maxAttempts - i, submittedAt: new Date(0) })))
    await expect(startAttempt('a', 'u')).rejects.toThrow('Попытки исчерпаны')
    expect(tx.learningAttempt.create).not.toHaveBeenCalled()
  })
  it('rejects a user without the current course role', async () => {
    tx.user.findUnique.mockResolvedValueOnce({ isActive: true, deletedAt: null, UserRole: [] })
    await expect(startAttempt('a', 'u')).rejects.toThrow('недоступно')
    expect(tx.learningAttempt.findMany).not.toHaveBeenCalled()
  })
})

describe('learning task repository protection', () => {
  it('rejects manual completion and rescheduling even with authorization', async () => {
    const authorize = vi.fn().mockResolvedValue(undefined)
    await expect(tasks.update('learning:1', { status: 'done' }, authorize)).rejects.toThrow('только в разделе обучения')
    await expect(tasks.reschedule('learning:1', new Date(), {}, authorize)).rejects.toThrow('только в разделе обучения')
    await expect(tasks.recreate('learning:1', new Date(), 'reason', undefined, authorize)).rejects.toThrow('только в разделе обучения')
    expect(authorize).toHaveBeenCalledTimes(3)
    expect(tx.task.update).not.toHaveBeenCalled()
    expect(tx.task.create).not.toHaveBeenCalled()
  })
})
