import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { prisma } from '@/lib/db/prisma'
import { parseProject, projectBlueprint } from '@/lib/db/org-projects'
import { progress, projectMatches } from '@/lib/api/org-projects'
import { tasks } from '@/lib/db/tasks'
import { calendarFeed } from '@/lib/google-calendar/service'
import { GET, POST, PATCH } from '@/app/api/org/projects/route'

import { GET as collaborationGet, POST as collaborationPost } from '@/app/api/org/projects/[id]/collaboration/route'

const session = vi.hoisted(() => ({ id: '', roleCodes: ['director'] }))
vi.mock('@/lib/auth/session', () => ({ getSession: async () => session }))
vi.mock('@/lib/google-calendar/schedule', () => ({ scheduleCalendarReconcileForUsers: vi.fn() }))

const draft = {
  title: 'Открытие салона',
  outcome: 'Первая продажа',
  deadline: '2030-01-20',
  leadId: 'lead',
  observers: ['viewer'],
  stages: [
    {
      name: 'Зал',
      tasks: [{ title: 'Собрать мебель', assigneeId: 'worker', required: true, due: '2030-01-19' }],
    },
  ],
}
it('copies project structure without carrying people and dates',()=>{
  const copy=projectBlueprint(draft)
  expect(copy.leadId).toBe('')
  expect(copy.observers).toEqual([])
  expect(copy.stages[0].tasks[0]).toEqual({...draft.stages[0].tasks[0],assigneeId:'',due:''})
  copy.stages[0].name='Другой'
  expect(draft.stages[0].name).toBe('Зал')
})
it('counts only mandatory work, including reopened tasks', () => {
  const completed = { status: 'done', orgRequired: true } as const
  expect(progress([completed, { status: 'todo', orgRequired: false }]).percent).toBe(100)
  expect(
    progress([completed, { status: 'in_progress', orgRequired: true }, { ...completed, orgRequired: false }])
      .percent,
  ).toBe(50)
  expect(progress([]).percent).toBe(0)
})
it('validates dates, participants and mandatory tasks per stage', () => {
  expect(parseProject(draft).members.get('worker')).toBe('executor')
  expect(parseProject(draft).deadline.toISOString()).toBe('2030-01-20T15:00:00.000Z')
  for (const patch of [
    { deadline: '2030-01-18' },
    { deadline: '2030-02-31' },
    { observers: ['worker'] },
    { observers: ['lead'] },
    { stages: [] },
    { stages: [{ name: 'Этап', tasks: [{ ...draft.stages[0].tasks[0], required: false }] }] },
  ])
    expect(() => parseProject({ ...draft, ...patch })).toThrow()
})

it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')(
  'keeps orders separate and enforces project access and calendar identity',
  async () => {
    const [boss, lead, worker, viewer, other] = Array.from({ length: 5 }, () => randomUUID())
    const ids = [boss, lead, worker, viewer, other]
    const role = await prisma.role.upsert({
      where: { code: 'installer' },
      update: {},
      create: { id: randomUUID(), code: 'installer', name: 'Монтажник', updatedAt: new Date() },
    })
    await prisma.user.createMany({
      data: ids.map((id) => ({
        id,
        email: id + '@example.invalid',
        name: id,
        passwordHash: 'disabled',
        updatedAt: new Date(),
      })),
    })
    await prisma.userRole.createMany({ data: ids.map((userId) => ({ userId, roleId: role.id })) })
    function req(id: string, method: string, body?: object) {
      session.id = id
      session.roleCodes = [id === boss ? 'director' : 'installer']
      return new Request('http://localhost/api/org/projects', { method, body: JSON.stringify(body) })
    }
    const input = {
      ...draft,
      createdBy: other,
      leadId: lead,
      observers: [viewer],
      stages: [{ name: 'Зал', tasks: [{ ...draft.stages[0].tasks[0], assigneeId: worker }, { title: 'Дополнительная', assigneeId: worker, required: false, due: '2030-01-20' }] }],
    }
    const saveTemplate = { action:'saveTemplate',draft:input }
    expect((await POST(req(worker,'POST',saveTemplate))).status).toBe(403)
    const saved=await (await POST(req(boss,'POST',saveTemplate))).json()
    const own=await prisma.orgProjectTemplate.findFirstOrThrow({where:{createdBy:boss}})
    expect(saved.find((t:{id:string})=>t.id===own.id).definition).toMatchObject({leadId:'',deadline:'',observers:[]})
    const update={...saveTemplate,id:own.id,updatedAt:own.updatedAt,draft:{...input,title:'Другой шаблон'}}
    expect((await POST(req(boss,'POST',update))).status).toBe(200)
    expect((await POST(req(boss,'POST',update))).status).toBe(409)
    const latest=await prisma.orgProjectTemplate.findUniqueOrThrow({where:{id:own.id}})
    expect((await POST(req(boss,'POST',{action:'archiveTemplate',id:own.id,updatedAt:latest.updatedAt}))).status).toBe(200)
    expect((await prisma.orgProjectTemplate.findUniqueOrThrow({where:{id:own.id}})).deletedAt).toBeTruthy()
    const orders = await prisma.project.count()
    const deals = await prisma.deal.count()
    expect((await POST(req(worker, 'POST', input))).status).toBe(403)
    expect((await POST(req(boss, 'POST', { ...input, leadId: randomUUID() }))).status).toBe(400)
    const response = await POST(req(boss, 'POST', input))
    expect(response.status).toBe(201)
    const { id: projectId } = await response.json()
    expect(await prisma.project.count()).toBe(orders)
    expect(await prisma.deal.count()).toBe(deals)
    const task = await prisma.task.findFirstOrThrow({ where: { orgStage: { projectId }, orgRequired: true } })
    expect(task).toMatchObject({ createdBy: boss, projectId: null, dealId: null, type: 'org' })
    const feed = await calendarFeed(worker, new Date('2030-01-17'), new Date('2030-01-21'))
    expect(feed.events.filter((e) => 'id' in e && e.id === task.id)).toEqual([expect.objectContaining({ sourceKind: 'project' })])
    const again = await calendarFeed(worker, new Date('2030-01-17'), new Date('2030-01-21'))
    expect(again.events.filter((e) => 'id' in e && e.id === task.id)).toHaveLength(1)
    for (const user of [lead, worker, viewer, other]) {
      const list = await (await GET(req(user, 'GET'))).json()
      expect(list.projects.length).toBe(user === other ? 0 : 1)
      expect(list.people).toEqual([])
    }
    const child = await prisma.task.findFirstOrThrow({ where: { orgStage: { projectId }, orgRequired: false } })
    for (const relation of ['subtask', 'dependency']) {
      const pair = relation === 'subtask' ? { parentId: task.id, childId: child.id } : { predecessorId: task.id, successorId: child.id }
      const reverse = relation === 'subtask' ? { parentId: child.id, childId: task.id } : { predecessorId: child.id, successorId: task.id }
      const payload = { projectId, relation, action: 'add', ...pair }
      for (const user of [worker, viewer, other]) expect((await PATCH(req(user, 'PATCH', payload))).status).toBe(404)
      expect((await PATCH(req(lead, 'PATCH', payload))).status).toBe(200)
      expect((await PATCH(req(lead, 'PATCH', payload))).status).toBe(200)
      expect((await PATCH(req(lead, 'PATCH', { ...payload, ...reverse }))).status).toBe(409)
      expect((await PATCH(req(lead, 'PATCH', { ...payload, action: 'remove' }))).status).toBe(200)
      // Same actor for both requests: session mock is shared.
      const results = await Promise.all([PATCH(req(lead, 'PATCH', payload)), PATCH(req(lead, 'PATCH', { ...payload, ...reverse }))])
      expect(results.map(r => r.status).sort()).toEqual([200, 409])
    }
    const params = { params: Promise.resolve({ id: projectId }) }
    expect((await collaborationPost(req(lead, 'POST', { body: 'Проверка' }), params)).status).toBe(201)
    const discussion = await collaborationGet(req(viewer, 'GET'), params)
    expect(discussion.status).toBe(200)
    expect(await discussion.json()).toMatchObject({ write: false, messages: [expect.objectContaining({ body: 'Проверка' })] })
    expect((await collaborationPost(req(viewer, 'POST', { body: 'Запрещено' }), params)).status).toBe(404)
    expect((await collaborationGet(req(other, 'GET'), params)).status).toBe(404)
    expect((await collaborationPost(req(other, 'POST', { body: 'Запрещено' }), params)).status).toBe(404)
    const move = { projectId, taskId: task.id, status: 'in_progress', previous: 'todo' }
    for (const user of [viewer, other]) expect((await PATCH(req(user, 'PATCH', move))).status).toBe(404)
    expect((await PATCH(req(worker, 'PATCH', { ...move, projectId: randomUUID() }))).status).toBe(404)
    expect((await PATCH(req(worker, 'PATCH', move))).status).toBe(200)
    expect((await PATCH(req(lead, 'PATCH', move))).status).toBe(409)
    await expect(tasks.update(task.id, { assigneeId: other })).rejects.toThrow()
    await expect(tasks.update(task.id, { status: 'failed' })).rejects.toThrow()
    await expect(tasks.softDelete(task.id)).rejects.toThrow()
    await expect(tasks.reschedule(task.id, new Date('2030-01-22'))).rejects.toThrow()
    expect((await tasks.reschedule(task.id, new Date('2030-01-18'))).id).toBe(task.id)
    expect(
      (await PATCH(req(lead, 'PATCH', { ...move, status: 'done', previous: 'in_progress' }))).status,
    ).toBe(200)
    const completed = await (await GET(req(viewer, 'GET'))).json()
    expect(progress(completed.projects[0].stages[0].tasks).percent).toBe(100)
    expect((await PATCH(req(lead, 'PATCH', { ...move, status: 'todo', previous: 'done' }))).status).toBe(200)
    const reopened = await (await GET(req(viewer, 'GET'))).json()
    expect(progress(reopened.projects[0].stages[0].tasks).percent).toBe(0)
    const source = reopened.projects[0]
    expect(projectMatches(source,worker,'executor')).toBe(true)
    expect(projectMatches(source,viewer,'observer')).toBe(true)
    expect(projectMatches(source,lead,'lead')).toBe(true)
    expect(projectMatches(source,viewer,'lead')).toBe(false)
    const template = saved.find((t: {id:string}) => t.id===own.id).definition
    const copy = {...template, leadId:lead, deadline:input.deadline,
      stages:template.stages.map((s: {name:string;tasks:object[]})=>({...s,tasks:s.tasks.map(t=>({...t,assigneeId:worker}))}))}
    const copies = await Promise.all([1,2].map(async()=> (await POST(req(boss,'POST',copy))).json()))
    expect(copies[0].id).toBeTruthy()
    expect(copies[1].id).toBeTruthy()
    expect(copies[0].id).not.toBe(copies[1].id)
    const independent = await prisma.task.findMany({where:{orgStage:{projectId:{in:copies.map(c=>c.id)}}}})
    expect(independent).toHaveLength(4)
    await prisma.orgProject.updateMany({where:{id:{in:copies.map(c=>c.id)}},data:{deletedAt:new Date()}})
    await prisma.orgProject.update({ where: { id: projectId }, data: { deletedAt: new Date() } })
    await prisma.user.updateMany({ where: { id: { in: ids } }, data: { isActive: false } })
  },
  20000,
)
