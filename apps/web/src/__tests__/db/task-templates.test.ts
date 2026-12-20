import {beforeEach,describe,it,expect,vi} from 'vitest'
const m=vi.hoisted(()=>{
 const tx={functionCover:{findMany:vi.fn().mockResolvedValue([])},$queryRaw:vi.fn(),taskTemplate:{findUnique:vi.fn()},task:{findMany:vi.fn(),createMany:vi.fn()},functionAssignment:{findFirst:vi.fn()}}
 return {tx,list:vi.fn(),transaction:vi.fn((fn:any)=>fn(tx))}
})
vi.mock('@/lib/db/prisma',()=>({prisma:{taskTemplate:{findMany:m.list,findUnique:m.tx.taskTemplate.findUnique},task:{findMany:m.tx.task.findMany},$transaction:m.transaction}}))
import {TaskTemplateRepository} from '@/lib/db/task-templates'
const repo=new TaskTemplateRepository()
const start=new Date('2026-01-01T12:00:00Z'),end=new Date('2026-01-03T12:00:00Z')
const fixture={id:'a',rrule:'FREQ=DAILY',dtStart:start,dtEnd:end,deletedAt:null,isActive:true,title:'Daily',description:'Detail',priority:'high',functionId:'f',assigneeStrategy:'function_head',fixedAssigneeId:null,createdBy:'creator'}
beforeEach(()=>{
 vi.clearAllMocks();m.list.mockResolvedValue([{id:'a'}]);m.tx.taskTemplate.findUnique.mockResolvedValue(fixture)
 m.tx.task.findMany.mockResolvedValue([]);m.tx.task.createMany.mockResolvedValue({count:3})
 m.tx.functionAssignment.findFirst.mockResolvedValue({userId:'head'})
})
describe('E06-01 occurrence identity',()=>{
 it('locks fresh template and preserves fields, inclusive window and assignment',async()=>{
  expect(await repo.materializeInstances(new Date('2026-01-05'))).toBe(3)
  expect(m.tx.$queryRaw.mock.calls[0][0].join('')).toContain('FROM "TaskTemplate"')
  expect(m.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(m.tx.taskTemplate.findUnique.mock.invocationCallOrder[0])
  expect(m.tx.functionAssignment.findFirst).toHaveBeenCalledWith({where:{functionId:'f',role:'head',User:{isActive:true,deletedAt:null}},orderBy:[{createdAt:'asc'},{id:'asc'}]})
  const arg=m.tx.task.createMany.mock.calls[0][0]
  expect(arg.skipDuplicates).toBe(true)
  expect(arg.data.map((x:any)=>x.plannedDate)).toEqual([start,new Date('2026-01-02T12:00:00Z'),end])
  for(const row of arg.data)expect(row).toMatchObject({title:'Daily',description:'Detail',priority:'high',type:'org',status:'todo',templateId:'a',orgFunctionId:'f',assigneeId:'head',createdBy:'creator',dueDate:row.plannedDate})
 })
 it('counts actual inserted rows and does not rewrite existing occurrences',async()=>{
  m.tx.task.findMany.mockResolvedValue([{plannedDate:start}]);m.tx.task.createMany.mockResolvedValue({count:1})
  expect(await repo.materializeInstances(end)).toBe(1)
  expect(m.tx.task.createMany.mock.calls[0][0].data.map((x:any)=>x.plannedDate)).toEqual([new Date('2026-01-02T12:00:00Z'),end])
  m.tx.task.findMany.mockResolvedValue([start,new Date('2026-01-02T12:00:00Z'),end].map(plannedDate=>({plannedDate})))
  m.tx.task.createMany.mockClear();expect(await repo.materializeInstances(end)).toBe(0);expect(m.tx.task.createMany).not.toHaveBeenCalled()
 })
 it('materializes a future one-time template only once',async()=>{
  m.tx.taskTemplate.findUnique.mockResolvedValue({...fixture,rrule:null,dtStart:new Date('2099-01-01'),assigneeStrategy:'fixed',fixedAssigneeId:'fixed'})
  await repo.createOneTimeInstance('a');expect(m.tx.task.createMany.mock.calls[0][0].data[0]).toMatchObject({assigneeId:'fixed',plannedDate:new Date('2099-01-01')})
  m.tx.task.findMany.mockResolvedValue([{plannedDate:new Date('2099-01-01')}]);m.tx.task.createMany.mockClear();await repo.createOneTimeInstance('a');expect(m.tx.task.createMany).not.toHaveBeenCalled()
  expect(await repo.materializeInstances(end)).toBe(0)
 })
 it('skips invalid historical rules, inactive templates and future windows',async()=>{
  for(const changes of [{rrule:'FREQ=INVALID'},{isActive:false},{deletedAt:new Date()},{dtStart:new Date('2099-01-01')}]){m.tx.taskTemplate.findUnique.mockResolvedValue({...fixture,...changes});expect(await repo.materializeInstances(end)).toBe(0)}
  expect(m.tx.task.createMany).not.toHaveBeenCalled()
 })
 it('assigns each occurrence independently across a temporary cover', async () => {
  const date = new Date('2026-01-02')
  m.tx.functionCover.findMany.mockResolvedValueOnce([{startsOn:date,endsOn:date,substituteId:'backup'}])
  await repo.materializeInstances(end)
  expect(m.tx.task.createMany.mock.calls[0][0].data.map((t:{assigneeId:string})=>t.assigneeId)).toEqual(['head','backup','head'])
 })
 it('propagates actual insert failure',async()=>{
  m.tx.task.createMany.mockRejectedValueOnce(new Error('database unavailable'))
  await expect(repo.materializeInstances(end)).rejects.toThrow('database unavailable')
 })
})

describe('ORG-03A.2 planning',()=>{
 it('forecasts without writes and marks existing identities',async()=>{
  m.tx.task.findMany.mockResolvedValue([{plannedDate:start}])
  expect(await repo.forecast('a',start,end)).toEqual([
   {plannedDate:start,dueDate:start,exists:true},
   {plannedDate:new Date('2026-01-02T12:00:00Z'),dueDate:new Date('2026-01-02T12:00:00Z'),exists:false},
   {plannedDate:end,dueDate:end,exists:false}
  ])
  expect(m.transaction).not.toHaveBeenCalled()
  expect(m.tx.task.createMany).not.toHaveBeenCalled()
 })
 it('imports only selected identities and skips existing on repeat',async()=>{
  m.tx.task.createMany.mockResolvedValue({count:1})
  expect(await repo.importOccurrences('a',[end,end])).toBe(1)
  expect(m.tx.task.createMany.mock.calls[0][0].data.map((x:any)=>x.plannedDate)).toEqual([end])
  expect(m.tx.$queryRaw).toHaveBeenCalled()
  m.tx.task.findMany.mockResolvedValue([{plannedDate:end}])
  m.tx.task.createMany.mockClear()
  expect(await repo.importOccurrences('a',[end])).toBe(0)
  expect(m.tx.task.createMany).not.toHaveBeenCalled()
 })
 it('rejects a mixed invalid selection without writes',async()=>{
  await expect(repo.importOccurrences('a',[start,new Date('2026-01-02T13:00:00Z')])).rejects.toThrow()
  expect(m.tx.task.createMany).not.toHaveBeenCalled()
 })
 it('rejects excluded and paused occurrences',async()=>{
  for(const changes of [{excludedDays:['2026-01-01']},{pausedAt:start},{pauseHistory:[{from:start.toISOString(),to:end.toISOString()}]}]){
   m.tx.taskTemplate.findUnique.mockResolvedValue({...fixture,...changes})
   await expect(repo.importOccurrences('a',[start])).rejects.toThrow()
  }
  expect(m.tx.task.createMany).not.toHaveBeenCalled()
 })
 it('rejects oversized forecast windows',async()=>{
  await expect(repo.forecast('a',start,new Date('2026-03-01'))).rejects.toThrow()
  expect(m.tx.task.findMany).not.toHaveBeenCalled()
 })
})
