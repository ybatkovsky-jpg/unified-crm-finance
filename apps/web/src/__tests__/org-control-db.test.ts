import { it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { POST, GET } from '@/app/api/tasks/route'
import { GET as board } from '@/app/api/org/tasks/route'
import { PATCH } from '@/app/api/tasks/[id]/route'
import { POST as action } from '@/app/api/tasks/[id]/control/route'
import { randomUUID } from 'node:crypto'

const session = vi.hoisted(() => ({ id: '', roleCodes: ['director'] }))
vi.mock('@/lib/auth/session', () => ({ getSession: async () => session }))
vi.mock('@/lib/google-calendar/schedule', () => ({ scheduleCalendarReconcileForUsers: vi.fn() }))
vi.mock('@/lib/db/task-templates', () => ({ taskTemplates: { materializeInstances: vi.fn() } }))
vi.mock('@/lib/notifications/events', () => ({ notifyTaskOverdue: vi.fn(), notifyProjectDeadline: vi.fn() }))

// Run only against an isolated migrated test database.
it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')(
  'serializes competing decisions and protects observers',
  async () => {
    const [boss, worker, watcher, checker] = Array.from({ length: 4 }, () => randomUUID())
    const users = [boss, worker, watcher, checker]
    const login = (id: string) => {
      session.id = id
      session.roleCodes = [id === boss ? 'director' : 'installer']
    }
    await prisma.user.createMany({
      data: users.map((id) => ({
        id,
        name: id,
        email: id + '@example.invalid',
        updatedAt: new Date(),
        passwordHash: 'disabled',
      })),
    })
    const req = (data: object) =>
      new NextRequest('http://localhost/api/tasks', { method: 'POST', body: JSON.stringify(data) })
    login(boss)
    const res = await POST(
      req({
        type: 'org',
        title: 'Test',
        checklist: ['one', 'two'],
        assigneeId: worker,
        requiresAcceptance: true,
        requiresReview: true,
        reviewerId: checker,
      }),
    )
    expect(res.status).toBe(201)
    const {
      data: { id },
    } = await res.json()
    const ctx = { params: Promise.resolve({ id }) }
    const act = (name: string, comment?: string) => action(req({ action: name, comment }), ctx)
    const watch = (userIds: string[]) => action(req({ action: 'observers', userIds }), ctx)
    const list = async () =>
      (
        await (
          await GET(new NextRequest('http://localhost/api/tasks?participating=1&assigneeId=' + session.id))
        ).json()
      ).data.find((row: { id: string }) => row.id === id)
    try {
      expect((await watch([watcher])).status).toBe(200)
      login(watcher)
      expect(await list()).toMatchObject({ permissions: { readOnly: true, watching: true } })
      const boardData = await (await board(new NextRequest('http://localhost/api/org/tasks'))).json()
      expect(boardData.data.find((r: { id: string }) => r.id === id)).toMatchObject({
        permissions: { readOnly: true },
        checklist: ['one', 'two'],
      })
      expect((await watch([])).status).toBe(403)
      expect((await PATCH(req({ title: 'tamper' }), ctx)).status).toBe(403)
      expect((await act('accept')).status).toBe(403)
      login(worker)
      expect((await PATCH(req({ status: 'done' }), ctx)).status).toBe(409)
      expect((await Promise.all([act('accept'), act('accept')])).map((r) => r.status).sort()).toEqual([
        200, 409,
      ])
      expect((await list()).control.acceptedBy).toBe(worker)
      expect((await PATCH(req({ checkedItems: [0] }), ctx)).status).toBe(200)
      expect((await act('submit', 'v1')).status).toBe(200)
      expect((await PATCH(req({ checkedItems: [] }), ctx)).status).toBe(409)
      expect((await act('approve')).status).toBe(403)
      login(checker)
      expect((await list()).checkedItems).toEqual([0])
      expect((await act('return', 'fix')).status).toBe(200)
      login(worker)
      expect((await act('submit', 'v2')).status).toBe(200)
      login(checker)
      expect((await act('approve')).status).toBe(200)
      const done = await list()
      expect(done.status).toBe('done')
      expect(done.completedAt).toBeTruthy()
      expect(done.control.events.map((e: { action: string }) => e.action)).toEqual([
        'create',
        'accept',
        'submit',
        'return',
        'submit',
        'approve',
      ])
      login(boss)
      expect((await watch([])).status).toBe(200)
      login(watcher)
      expect(await list()).toBeUndefined()
    } finally {
      // AuditLog is append-only. Keep its users and cascade only task-owned records.
      await prisma.task.delete({ where: { id } })
    }
  },
)

it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')(
  'enables review once on an assigned template occurrence without changing its siblings',
  async () => {
    const [boss, worker] = [randomUUID(), randomUUID()]
    const [templateId, first, second] = [randomUUID(), randomUUID(), randomUUID()]
    await prisma.user.createMany({ data: [boss, worker].map(id => ({
      id, name: id, email: id + '@example.invalid', updatedAt: new Date(), passwordHash: 'disabled',
    })) })
    await prisma.taskTemplate.create({ data: {
      id: templateId, title: 'Пилот проверки', dtStart: new Date(), createdBy: boss, updatedAt: new Date(),
      assigneeStrategy: 'fixed', fixedAssigneeId: worker, rrule: 'FREQ=DAILY',
    } })
    await prisma.task.createMany({ data: [first, second].map((id, i) => ({
      id, createdBy: boss, assigneeId: worker, templateId, type: 'org', title: 'Проверка', updatedAt: new Date(),
      plannedDate: new Date(Date.UTC(2030, 0, i + 1)),
    })) })
    const enable = (expectedAssigneeId: string) => action(new NextRequest('http://localhost/api/tasks/' + first + '/control', {
      method: 'POST', body: JSON.stringify({ action: 'enableReview', expectedAssigneeId, reviewerId: worker }),
    }), { params: Promise.resolve({ id: first }) })
    try {
      session.id = worker
      session.roleCodes = ['installer']
      expect((await enable(worker)).status).toBe(403)
      session.id = boss
      session.roleCodes = ['director']
      expect((await enable(boss)).status).toBe(409)
      const responses = await Promise.all([enable(worker), enable(worker)])
      expect(responses.map(r => r.status).sort()).toEqual([200, 409])
      expect(await prisma.taskControl.findUnique({ where: { taskId: first } })).toMatchObject({
        phase: 'pending', reviewerId: boss, requiresAcceptance: true, requiresReview: true,
      })
      expect(await prisma.taskControl.findUnique({ where: { taskId: second } })).toBeNull()
    } finally {
      await prisma.task.deleteMany({ where: { id: { in: [first, second] } } })
      await prisma.taskTemplate.delete({ where: { id: templateId } })
    }
  },
)
