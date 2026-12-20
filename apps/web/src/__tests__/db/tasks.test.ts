/**
 * Unit-тесты TaskRepository (PLAT-01).
 * Мокаем Prisma client. $transaction пробрасывает тот же prisma-объект
 * как tx, чтобы моки на prisma.task.* работали внутри транзакции.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Mocks (vi.fn inside factory — no external vars, избегаем hoisting) ──
vi.mock('../../lib/db/prisma', () => {
  // Создаём единый mock-объект prisma, который $transaction вернёт как tx.
  const mockTask = {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  }
  const mockUser = { findUnique: vi.fn() }
  const mockProject = { findUnique: vi.fn() }

  const mockPrisma = {
    task: mockTask,
    orgProcessGraphWork: { findUnique: vi.fn().mockResolvedValue(null) },
    orgProcessStep: { findUnique: vi.fn().mockResolvedValue(null) },
    auditLog:{create:vi.fn()},
    $queryRaw: vi.fn(),
    user: mockUser,
    project: mockProject,
    // $transaction передаёт тот же prisma как tx — моки общие.
    $transaction: vi.fn((fn: any) => fn(mockPrisma)),
  }

  return { prisma: mockPrisma }
})

import { tasks } from '../../lib/db/tasks'
import { prisma } from '../../lib/db/prisma'

// ── Helpers ────────────────────────────────────────────────────────
function makeTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    title: 'Test Task',
    description: null,
    type: 'general',
    status: 'todo',
    priority: 'medium',
    durationMinutes: null,
    reminderOffsets: [],
    dueDate: new Date('2026-07-15'),
    contactId: null,
    projectId: null,
    dealId: null,
    assigneeId: 'user-1',
    createdBy: 'user-2',
    originalTaskId: null,
    parentTaskId: null,
    orgFunctionId: null,
    templateId: null,
    plannedDate: null,
    completedAt: null,
    failedReason: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

describe('TaskRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.orgProcessStep.findUnique).mockResolvedValue(null)
    vi.mocked(prisma.task.findFirst).mockResolvedValue(null)
  })

  // ── findWithFilters ──────────────────────────────────────────────
  describe('findWithFilters', () => {
    it('возвращает задачи с deletedAt: null по умолчанию', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findWithFilters({})
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: null },
        })
      )
    })

    it('фильтрует по projectId', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findWithFilters({ projectId: 'proj-1' })
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: null, projectId: 'proj-1' },
        })
      )
    })

    it('фильтрует по dealId', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findWithFilters({ dealId: 'deal-1' })
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: null, dealId: 'deal-1' },
        })
      )
    })

    it('фильтрует по assigneeId', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findWithFilters({ assigneeId: 'user-1' })
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: null, assigneeId: 'user-1' },
        })
      )
    })

    it('фильтрует по status', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findWithFilters({ status: 'in_progress' })
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: null, status: 'in_progress' },
        })
      )
    })

    it('overdueOnly: dueDate < now и status не done/cancelled/failed', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findWithFilters({ overdueOnly: true })
      const callArgs = vi.mocked(prisma.task.findMany).mock.calls[0][0] as any
      expect(callArgs.where.dueDate).toEqual({ lt: expect.any(Date) })
      expect(callArgs.where.status).toEqual({ notIn: ['done', 'cancelled', 'failed'] })
    })

    it('dueBefore: фильтрует по дате', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findWithFilters({ dueBefore: '2026-07-01' })
      const callArgs = vi.mocked(prisma.task.findMany).mock.calls[0][0] as any
      expect(callArgs.where.dueDate).toEqual({ lte: expect.any(Date) })
    })
  })

  // ── create ───────────────────────────────────────────────────────
  describe('create', () => {
    it('создаёт задачу с валидными данными', async () => {
      const task = makeTask()
      vi.mocked(prisma.task.create).mockResolvedValueOnce(task as any)

      const result = await tasks.create({
        title: 'Test',
        type: 'general',
        status: 'todo',
        createdBy: 'user-1',
      })

      expect(result).toEqual(task)
      expect(prisma.task.create).toHaveBeenCalledTimes(1)
    })

    it('бросает ошибку при невалидном type', async () => {
      await expect(
        tasks.create({ title: 'Test', type: 'invalid_type' as any, status: 'todo', createdBy: 'user-1' })
      ).rejects.toThrow('Invalid task type')
    })

    it('бросает ошибку при невалидном status', async () => {
      await expect(
        tasks.create({ title: 'Test', type: 'general', status: 'invalid_status' as any, createdBy: 'user-1' })
      ).rejects.toThrow('Invalid task status')
    })

    it('проверяет существование assignee', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null)
      await expect(
        tasks.create({ title: 'Test', type: 'general', status: 'todo', assigneeId: 'bad-user', createdBy: 'user-1' })
      ).rejects.toThrow('Assignee bad-user not found')
    })

    it('проверяет существование project', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null)
      vi.mocked(prisma.project.findUnique).mockResolvedValueOnce(null)
      await expect(
        tasks.create({ title: 'Test', type: 'general', status: 'todo', projectId: 'bad-project', createdBy: 'user-1' })
      ).rejects.toThrow('Project bad-project not found')
    })

    it('валидирует продолжительность и нормализует напоминания', async () => {
      const task = makeTask()
      vi.mocked(prisma.task.create).mockResolvedValueOnce(task as any)
      await tasks.create({
        title: 'Созвон', type: 'general', status: 'todo', createdBy: 'user-1',
        durationMinutes: 60, reminderOffsets: [15, 1440, 60],
      })
      expect(prisma.task.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ durationMinutes: 60, reminderOffsets: [1440, 60, 15] }),
        })
      )
      await expect(tasks.create({
        title: 'Bad', type: 'general', status: 'todo', createdBy: 'user-1', durationMinutes: 0,
      })).rejects.toMatchObject({ statusCode: 400 })
      await expect(tasks.create({
        title: 'Bad', type: 'general', status: 'todo', createdBy: 'user-1', reminderOffsets: [15, 15],
      })).rejects.toMatchObject({ statusCode: 400 })
    })
  })

  // ── update ───────────────────────────────────────────────────────
  describe('update', () => {
    it('обновляет задачу', async () => {
      const task = makeTask()
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(task as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce({ ...task, status: 'done' } as any)

      const result = await tasks.update('task-1', { status: 'done' })
      expect(result.status).toBe('done')
    })

    it('бросает если задача не найдена', async () => {
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(null)
      await expect(tasks.update('bad-id', { status: 'done' })).rejects.toThrow('Task bad-id not found')
    })

    it('бросает при невалидном type', async () => {
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(makeTask() as any)
      await expect(
        tasks.update('task-1', { type: 'bad' as any })
      ).rejects.toThrow('Invalid task type')
    })

    it('ставит completedAt при status=done', async () => {
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(makeTask() as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce(makeTask({ status: 'done' }) as any)

      await tasks.update('task-1', { status: 'done' })
      expect(prisma.task.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'done',
            completedAt: expect.any(Date),
          }),
        })
      )
    })

    it('валидирует продолжительность и нормализует напоминания при редактировании', async () => {
      const task = makeTask()
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(task as any)
      const updated = makeTask({ durationMinutes: 120, reminderOffsets: [120, 30] })
      vi.mocked(prisma.task.update).mockResolvedValueOnce(updated as any)
      await tasks.update('task-1', { durationMinutes: 120, reminderOffsets: [30, 120] })
      expect(prisma.task.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ durationMinutes: 120, reminderOffsets: [120, 30] }),
        })
      )
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(task as any)
      await expect(tasks.update('task-1', { durationMinutes: 30.5 })).rejects.toMatchObject({ statusCode: 400 })
    })
  })

  // ── softDelete ───────────────────────────────────────────────────
  describe('softDelete', () => {
    it('устанавливает deletedAt', async () => {
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(makeTask() as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce(makeTask({ deletedAt: new Date() }) as any)

      await tasks.softDelete('task-1')
      expect(prisma.task.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            deletedAt: expect.any(Date),
          }),
        })
      )
    })

    it('бросает если задача не найдена', async () => {
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(null)
      await expect(tasks.softDelete('bad-id')).rejects.toThrow('Task bad-id not found')
    })
  })

  // ── reschedule ───────────────────────────────────────────────────
  describe('reschedule', () => {
    it('помечает старую failed и создаёт новую с lineage', async () => {
      const old = makeTask({ id: 'old-1', originalTaskId: null })
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(old as any)
      // $transaction: tx.task.update + tx.task.create (тот же prisma.task.*)
      vi.mocked(prisma.task.update).mockResolvedValueOnce({ ...old, status: 'failed' } as any)
      const newTask = makeTask({ id: 'new-1', originalTaskId: 'old-1', parentTaskId: 'old-1' })
      vi.mocked(prisma.task.create).mockResolvedValueOnce(newTask as any)

      const result = await tasks.reschedule('old-1', new Date('2026-08-01'))

      expect(result.id).toBe('new-1')
      expect(result.originalTaskId).toBe('old-1')
      expect(result.parentTaskId).toBe('old-1')
    })

    it('сохраняет originalTaskId из старой задачи (цепочка)', async () => {
      const old = makeTask({ id: 'old-2', originalTaskId: 'root-1' })
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(old as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce({ ...old, status: 'failed' } as any)
      const newTask = makeTask({ id: 'new-2', originalTaskId: 'root-1', parentTaskId: 'old-2' })
      vi.mocked(prisma.task.create).mockResolvedValueOnce(newTask as any)

      const result = await tasks.reschedule('old-2', new Date('2026-08-01'))

      expect(result.originalTaskId).toBe('root-1')
    })

    it('переносит продолжительность и напоминания в задачу-преемник', async () => {
      const old = makeTask({ id: 'old-4', durationMinutes: 90, reminderOffsets: [60, 15] })
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(old as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce({ ...old, status: 'failed' } as any)
      vi.mocked(prisma.task.create).mockResolvedValueOnce(
        makeTask({ id: 'new-4', durationMinutes: 90, reminderOffsets: [60, 15] }) as any
      )
      await tasks.reschedule('old-4', new Date('2026-08-02'))
      expect(prisma.task.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ durationMinutes: 90, reminderOffsets: [60, 15] }),
        })
      )
    })

    it('бросает если старая задача не найдена', async () => {
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(null)
      await expect(
        tasks.reschedule('bad-id', new Date())
      ).rejects.toThrow('Task bad-id not found')
    })
  })

  // ── recreate ─────────────────────────────────────────────────────
  describe('recreate', () => {
    it('требует failedReason', async () => {
      await expect(
        tasks.recreate('task-1', new Date(), '')
      ).rejects.toThrow('failedReason is required')
    })

    it('создаёт копию задачи (reschedule с cancel=false)', async () => {
      const old = makeTask({ id: 'old-3', originalTaskId: null })
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(old as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce({ ...old, status: 'failed', failedReason: 'ошибка' } as any)
      const newTask = makeTask({ id: 'new-3', originalTaskId: 'old-3', parentTaskId: 'old-3', status: 'todo' })
      vi.mocked(prisma.task.create).mockResolvedValueOnce(newTask as any)

      const result = await tasks.recreate('old-3', new Date('2026-08-01'), 'ошибка выезда')

      expect(result.status).toBe('todo')
    })
  })

  describe('E06-03 locked lineage',()=>{
    it('authorizes fresh locked row and refuses existing successor before writing',async()=>{
      const old=makeTask()
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(old as any)
      vi.mocked(prisma.task.findFirst).mockResolvedValueOnce(makeTask({parentTaskId:old.id}) as any)
      const authorize=vi.fn().mockResolvedValue(undefined)
      await expect(tasks.reschedule(old.id,new Date('2027-01-01'),{},authorize)).rejects.toMatchObject({statusCode:409})
      expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prisma.task.findUnique).mock.invocationCallOrder[0])
      expect(authorize).toHaveBeenCalledWith(old,prisma)
      expect(prisma.task.update).not.toHaveBeenCalled()
      expect(prisma.task.create).not.toHaveBeenCalled()
    })
    it('rejects editing a historical predecessor',async()=>{
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(makeTask() as any)
      vi.mocked(prisma.task.findFirst).mockResolvedValueOnce(makeTask({id:'child'}) as any)
      await expect(tasks.update('task-1',{status:'todo'})).rejects.toMatchObject({statusCode:409})
      expect(prisma.task.update).not.toHaveBeenCalled()
    })
    it('rejects completed task transfer',async()=>{
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(makeTask({status:'done'}) as any)
      await expect(tasks.reschedule('task-1',new Date())).rejects.toMatchObject({statusCode:409})
      expect(prisma.task.update).not.toHaveBeenCalled()
    })
    it('automatic task retains ID and rejects cancellation',async()=>{
      const id='deal-workflow:d:call'
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(makeTask({id}) as any)
      await expect(tasks.reschedule(id,new Date(),{cancel:true})).rejects.toMatchObject({statusCode:409})
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(makeTask({id}) as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce(makeTask({id}) as any)
      expect((await tasks.reschedule(id,new Date())).id).toBe(id)
      expect(prisma.task.create).not.toHaveBeenCalled()
    })
  })

  describe('E06-04 task audit',()=>{
    it('records creation with explicit actor and whitelisted snapshot',async()=>{
      const task=makeTask()
      vi.mocked(prisma.task.create).mockResolvedValueOnce(task as any)
      await tasks.create({title:task.title,createdBy:task.createdBy},'session-actor')
      expect(prisma.auditLog.create).toHaveBeenCalledWith({data:expect.objectContaining({userId:'session-actor',entityType:'task',entityId:task.id,action:'create',changes:expect.objectContaining({before:null,after:expect.objectContaining({title:task.title,dueDate:task.dueDate.toISOString()})})})})
      expect(vi.mocked(prisma.task.create).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prisma.auditLog.create).mock.invocationCallOrder[0])
    })
    it('does not write or audit unchanged PATCH',async()=>{
      const task=makeTask()
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(task as any)
      vi.mocked(prisma.task.findUniqueOrThrow).mockResolvedValueOnce(task as any)
      await tasks.update(task.id,{title:task.title,dueDate:new Date(task.dueDate)},undefined,'actor')
      expect(prisma.task.update).not.toHaveBeenCalled()
      expect(prisma.auditLog.create).not.toHaveBeenCalled()
    })
    it('records one recreate event with predecessor and successor',async()=>{
      const old=makeTask(),after=makeTask({status:'failed',failedReason:'retry'}),child=makeTask({id:'child',parentTaskId:old.id,originalTaskId:old.id})
      vi.mocked(prisma.task.findUnique).mockResolvedValueOnce(old as any)
      vi.mocked(prisma.task.update).mockResolvedValueOnce(after as any)
      vi.mocked(prisma.task.create).mockResolvedValueOnce(child as any)
      await tasks.recreate(old.id,new Date('2027-01-01'),'retry',undefined,undefined,'actor')
      expect(prisma.auditLog.create).toHaveBeenCalledTimes(1)
      expect(prisma.auditLog.create).toHaveBeenCalledWith({data:expect.objectContaining({action:'recreate',userId:'actor',entityId:old.id,metadata:{successorId:'child',reason:'retry'},changes:expect.objectContaining({before:expect.objectContaining({status:'todo'}),after:expect.objectContaining({status:'failed'}),successor:expect.objectContaining({id:'child',parentTaskId:old.id,originalTaskId:old.id})})})})
    })
    it('propagates audit failure rather than claiming success',async()=>{
      const task=makeTask()
      vi.mocked(prisma.task.create).mockResolvedValueOnce(task as any)
      vi.mocked(prisma.auditLog.create).mockRejectedValueOnce(new Error('audit unavailable'))
      await expect(tasks.create({title:task.title,createdBy:task.createdBy},'actor')).rejects.toThrow('audit unavailable')
    })
  })

  // ── findOrgTasks ─────────────────────────────────────────────────
  describe('findOrgTasks (PLAT-06)', () => {
    it('директор видит все орг-задачи', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findOrgTasks({ userId: 'dir-1', isDirector: true })
      const callArgs = vi.mocked(prisma.task.findMany).mock.calls[0][0] as any
      expect(callArgs.where.OR).toBeUndefined()
      expect(callArgs.where.type).toBe('org')
    })

    it('head видит задачи своих функций + свои', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findOrgTasks({
        userId: 'head-1',
        headFunctionIds: ['func-1', 'func-2'],
      })
      const callArgs = vi.mocked(prisma.task.findMany).mock.calls[0][0] as any
      expect(callArgs.where.OR).toEqual([
        { assigneeId: 'head-1' },
        { orgFunctionId: { in: ['func-1', 'func-2'] } },
      ])
    })

    it('рядовой сотрудник видит только свои задачи', async () => {
      vi.mocked(prisma.task.findMany).mockResolvedValueOnce([])
      await tasks.findOrgTasks({
        userId: 'user-1',
        headFunctionIds: [],
      })
      const callArgs = vi.mocked(prisma.task.findMany).mock.calls[0][0] as any
      expect(callArgs.where.OR).toEqual([
        { assigneeId: 'user-1' },
        { id: '__none__' },
      ])
    })
  })
})
