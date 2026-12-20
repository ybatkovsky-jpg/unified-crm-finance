import { randomUUID } from 'node:crypto'
import { it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { POST, GET } from '@/app/api/org/processes/route'
import { PATCH, DELETE } from '@/app/api/tasks/[id]/route'
import { POST as reschedule } from '@/app/api/tasks/[id]/reschedule/route'
const session = vi.hoisted(() => ({ id: '', roleCodes: ['director'] }))
vi.mock('@/lib/auth/session', () => ({ getSession: async () => session }))
vi.mock('@/lib/google-calendar/schedule', () => ({ scheduleCalendarReconcileForUsers: vi.fn() }))

it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')('versions, concurrent launch, approval and task mutation guards', async () => {
  const [boss, worker, reviewer, outsider, departmentId, functionId, launchKey] = Array.from({length:7},()=>randomUUID())
  const users = [boss,worker,reviewer,outsider]
  await prisma.user.createMany({data:users.map(id=>({id,name:id,email:id+'@example.invalid',passwordHash:'disabled',updatedAt:new Date()}))})
  await prisma.department.create({data:{id:departmentId,name:departmentId,updatedAt:new Date()}})
  await prisma.orgFunction.create({data:{id:functionId,departmentId,name:'Монтаж',updatedAt:new Date()}})
  await prisma.functionAssignment.createMany({data:[{id:randomUUID(),functionId,userId:worker,role:'responsible'},{id:randomUUID(),functionId,userId:reviewer,role:'head'}]})
  function login(id:string){session.id=id;session.roleCodes=[id===boss?'director':'installer']}
  const req=(body:object,method='POST')=>new NextRequest('http://localhost/api/org/processes',{method,body:JSON.stringify(body)})
  const post=(body:object)=>POST(req(body))
  const steps=[{title:'Комплектность',functionId,hours:24},{title:'Готовность',functionId,hours:24}]
  try {
    login(worker)
    expect((await post({action:'publish',title:'Подготовка к монтажу',steps})).status).toBe(404)
    login(boss)
    const published=await post({action:'publish',title:'Подготовка к монтажу',steps})
    expect(published.status).toBe(201)
    const v1=await published.json()
    expect(v1.number).toBe(1)
    const launch={action:'launch',templateId:v1.templateId,launchKey}
    const responses=await Promise.all([post(launch),post(launch)])
    expect(responses.map(r=>r.status)).toEqual([200,200])
    const [run,duplicate]=await Promise.all(responses.map(r=>r.json()))
    expect(duplicate.id).toBe(run.id)
    expect(await prisma.orgProcessRun.count({where:{startedBy:boss,launchKey}})).toBe(1)
    const ordered=await prisma.orgProcessStep.findMany({where:{runId:run.id},orderBy:{position:'asc'}})
    expect(ordered).toHaveLength(2)
    const [first,second]=ordered
    expect(first).toMatchObject({status:'working',assigneeId:worker,reviewerId:reviewer,functionId})
    expect(second).toMatchObject({status:'pending',taskId:null})
    const v2res=await post({action:'publish',templateId:v1.templateId,title:'Подготовка к монтажу',steps:[{...steps[0],title:'Новая версия'}]})
    expect(v2res.status).toBe(201)
    const v2=await v2res.json()
    expect(v2.number).toBe(2)
    expect((await (await post(launch)).json()).versionId).toBe(v1.id)
    const newRun=await (await post({...launch,launchKey:randomUUID()})).json()
    expect(newRun.versionId).toBe(v2.id)
    expect(newRun.steps).toHaveLength(1)
    const ctx={params:Promise.resolve({id:first.taskId!})}
    const act=(action:string,stepId=first.id,reason?:string)=>post({action,runId:run.id,stepId,reason})
    login(outsider)
    const list=await (await GET(new Request('http://localhost/api/org/processes'))).json()
    expect(list.runs).toEqual([])
    expect((await act('submit')).status).toBe(404)
    login(worker)
    expect((await PATCH(req({status:'done'},'PATCH'),ctx)).status).toBe(409)
    expect((await reschedule(req({dueDate:'2030-01-01T00:00:00Z'}),ctx)).status).toBe(409)
    expect((await DELETE(new NextRequest('http://localhost/api/tasks/'+first.taskId,{method:'DELETE'}),ctx)).status).toBe(409)
    expect((await act('submit',second.id)).status).toBe(409)
    expect((await act('submit')).status).toBe(200)
    expect((await act('approve')).status).toBe(409)
    expect((await prisma.task.findUniqueOrThrow({where:{id:first.taskId!}})).status).toBe('in_progress')
    login(reviewer)
    expect((await act('return',first.id,'')).status).toBe(400)
    expect((await act('return',first.id,'Исправить')).status).toBe(200)
    login(worker)
    expect((await act('submit')).status).toBe(200)
    login(reviewer)
    const approvals=await Promise.all([act('approve'),act('approve')])
    expect(approvals.map(r=>r.status).sort()).toEqual([200,409])
    expect(await prisma.task.findUniqueOrThrow({where:{id:first.taskId!}})).toMatchObject({status:'done',completedAt:expect.any(Date)})
    const next=await prisma.orgProcessStep.findUniqueOrThrow({where:{id:second.id}})
    expect(next.status).toBe('working')
    expect(next.taskId).toBeTruthy()
    login(worker)
    expect((await act('submit',second.id)).status).toBe(200)
    login(reviewer)
    expect((await act('approve',second.id)).status).toBe(200)
    expect((await prisma.orgProcessRun.findUniqueOrThrow({where:{id:run.id}})).status).toBe('done')
    const done=await prisma.orgProcessStep.findUniqueOrThrow({where:{id:first.id}})
    expect(done.journal).toEqual(['activate','submit','return','submit','approve'].map(action=>expect.objectContaining({action})))
  } finally {
    await prisma.user.updateMany({where:{id:{in:users}},data:{isActive:false}})
  }
},30000)
