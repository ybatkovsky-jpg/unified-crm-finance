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
