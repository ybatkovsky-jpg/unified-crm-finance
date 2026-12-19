import { describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
const db = vi.hoisted(() => ({ learningAssignment: { findMany: vi.fn() }, learningProgram: { findMany: vi.fn() }, user: { findMany: vi.fn() } }))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))
vi.mock('@/lib/db/task-audit', () => ({ auditTask: vi.fn() }))
import { assignmentDiscrepancy, bulkAssign, learningOverview, parseBulkUserIds } from '@/lib/db/learning'

describe('bulk learning', () => {
  it.each([null, [], ['a','a'], [' '], [1], Array.from({length:51}, (_,i)=>String(i))].map(input => ({ input })))('rejects invalid selection %j', ({ input }) => {
    expect(() => parseBulkUserIds(input)).toThrow()
  })
  it('sorts IDs', () => expect(parseBulkUserIds(['b','a'])).toEqual(['a','b']))
  it('previews only latest matching published programs without writing', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      user: { findMany: vi.fn().mockResolvedValue([{id:'a',name:'A',UserRole:[{Role:{code:'admin'}}]}]) },
      learningProgram: { findMany: vi.fn().mockResolvedValue([{id:'new',code:'x',roleCodes:['admin']},{id:'old',code:'x',roleCodes:['admin']},{id:'other',code:'y',roleCodes:['supply']}]) },
      learningAssignment: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() },
    }
    expect(await bulkAssign(tx as unknown as Prisma.TransactionClient,['a'],'leader',true)).toEqual({users:[{userId:'a',name:'A',assigned:1,skipped:0}],assigned:1,skipped:0,usersWithoutNew:0})
    expect(tx.learningAssignment.create).not.toHaveBeenCalled()
    tx.learningAssignment.findMany.mockResolvedValue([{userId:'a',programId:'new'}])
    expect(await bulkAssign(tx as unknown as Prisma.TransactionClient,['a'],'leader',true)).toMatchObject({assigned:0,skipped:1,usersWithoutNew:1})
    await expect(bulkAssign(tx as unknown as Prisma.TransactionClient,['a','missing'],'leader',false)).rejects.toThrow()
    expect(tx.learningAssignment.create).not.toHaveBeenCalled()
  })
  it('reconciles both directions and deleted tasks', () => {
    const now = new Date()
    expect(assignmentDiscrepancy(now,{status:'todo',deletedAt:null})).toBe('completed_task_open')
    expect(assignmentDiscrepancy(null,{status:'done',deletedAt:null})).toBe('open_task_done')
    expect(assignmentDiscrepancy(now,{status:'done',deletedAt:now})).toBe('task_missing_or_deleted')
    expect(assignmentDiscrepancy(null,null)).toBe('task_missing_or_deleted')
    expect(assignmentDiscrepancy(now,{status:'done',deletedAt:null})).toBeNull()
    expect(assignmentDiscrepancy(null,{status:'todo',deletedAt:null})).toBeNull()
  })
  it('requests management attempts in ascending number order', async () => {
    db.learningAssignment.findMany.mockResolvedValue([])
    db.learningProgram.findMany.mockResolvedValue([])
    db.user.findMany.mockResolvedValue([])
    await learningOverview('leader',['admin'],true)
    expect(db.learningAssignment.findMany).toHaveBeenLastCalledWith(expect.objectContaining({include:expect.objectContaining({attempts:expect.objectContaining({orderBy:{number:'asc'}})})}))
  })
})

function assignmentFixture() {
  const users = ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), isActive: true, deletedAt: null, UserRole: [{ Role: { code: 'admin' } }] }))
  const program = { id: 'p', code: 'course', version: 1, title: 'Course', roleCodes: ['admin'], dueDays: 7, publishedAt: new Date() }
  const assignments: { userId: string; programId: string; taskId: string }[] = []
  const raw = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    user: { findMany: vi.fn().mockResolvedValue(users), findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users.find(u => u.id === where.id)) },
    learningProgram: { findMany: vi.fn().mockResolvedValue([program]) },
    learningAssignment: {
      findMany: vi.fn(async () => [...assignments]),
      findUnique: vi.fn(async ({ where }: { where: { userId_programId: { userId: string; programId: string } } }) => assignments.find(a => a.userId === where.userId_programId.userId && a.programId === where.userId_programId.programId) ?? null),
      create: vi.fn(async ({ data }: { data: typeof assignments[number] }) => { assignments.push(data); return data }),
    },
    task: { create: vi.fn(async ({ data }: { data: { id: string } }) => data) },
    notification: { create: vi.fn().mockResolvedValue({}) },
  }
  return { raw, assignments, tx: raw as unknown as Prisma.TransactionClient }
}

describe('bulk assignment writes', () => {
  it('creates tasks, assignments and notifications for both users and reports counts', async () => {
    const { raw, tx, assignments } = assignmentFixture()
    expect(await bulkAssign(tx, ['b', 'a'], 'leader', false)).toEqual({
      users: [{ userId: 'a', name: 'A', assigned: 1, skipped: 0 }, { userId: 'b', name: 'B', assigned: 1, skipped: 0 }],
      assigned: 2, skipped: 0, usersWithoutNew: 0,
    })
    expect(assignments.map(a => a.userId)).toEqual(['a', 'b'])
    expect(raw.task.create).toHaveBeenCalledTimes(2)
    expect(raw.notification.create).toHaveBeenCalledTimes(2)
    expect(new Set(assignments.map(a => a.taskId)).size).toBe(2)
    for (const a of assignments) expect(raw.task.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ id: a.taskId, assigneeId: a.userId, createdBy: 'leader' }) }))
  })
  it('repeats the same request without creating any additional records', async () => {
    const { raw, tx, assignments } = assignmentFixture()
    await bulkAssign(tx, ['a', 'b'], 'leader', false)
    expect(await bulkAssign(tx, ['a', 'b'], 'leader', false)).toEqual({
      users: [{ userId: 'a', name: 'A', assigned: 0, skipped: 1 }, { userId: 'b', name: 'B', assigned: 0, skipped: 1 }],
      assigned: 0, skipped: 2, usersWithoutNew: 2,
    })
    expect(assignments).toHaveLength(2)
    expect(raw.learningAssignment.create).toHaveBeenCalledTimes(2)
    expect(raw.task.create).toHaveBeenCalledTimes(2)
    expect(raw.notification.create).toHaveBeenCalledTimes(2)
  })
  it('propagates a second-user write failure to the enclosing transaction (not a database rollback test)', async () => {
    const { raw, tx } = assignmentFixture()
    raw.notification.create.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('second user failure'))
    await expect(bulkAssign(tx, ['a', 'b'], 'leader', false)).rejects.toThrow('second user failure')
    expect(raw.learningAssignment.create).toHaveBeenCalledTimes(2)
    expect(raw.notification.create).toHaveBeenCalledTimes(2)
  })
})
