import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  session: vi.fn(),
  sync: vi.fn(),
  db: {
    $queryRaw: vi.fn(),
    task: { findMany: vi.fn(), update: vi.fn() },
    functionAssignment: { findMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}))

vi.mock('@/lib/db/prisma', () => ({
  prisma: { ...m.db, $transaction: (fn: (tx: typeof m.db) => unknown) => fn(m.db) },
}))
vi.mock('@/lib/auth/session', () => ({ getSession: m.session }))
vi.mock('@/lib/google-calendar/schedule', () => ({ scheduleCalendarReconcileForUsers: m.sync }))

import { GET, POST } from '@/app/api/org/tasks/reassign/route'

const date = new Date('2027-01-03T08:00:00Z')
const task = {
  id: 'one', title: 'Проверить инструмент', orgFunctionId: 'mount', assigneeId: 'base',
  updatedAt: date, plannedDate: date, observers: [], TaskTemplate: { functionId: 'mount', assigneeStrategy: 'function_head' },
  OrgFunction: { name: 'Монтаж' }, User_Task_assigneeIdToUser: { name: 'Первый' },
}
const cover = {
  startsOn: new Date('2027-01-03'), endsOn: new Date('2027-01-03'), substituteId: 'sub',
  substitute: { id: 'sub', name: 'Заместитель' },
}
const choice = { id: 'one', from: 'base', to: 'sub', version: date.toISOString() }
const post = (selected: unknown) => POST(new Request('http://localhost/api/org/tasks/reassign', {
  method: 'POST', body: JSON.stringify({ selected, actor: 'spoof' }),
}))

describe('Сверка исполнителей', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.session.mockResolvedValue({ id: 'director', roleCodes: ['director'] })
    m.db.task.findMany.mockResolvedValue([task])
    m.db.functionAssignment.findMany.mockResolvedValue([
      { userId: 'base', functionId: 'mount', role: 'head', User: { name: 'Первый' }, covers: [cover] },
    ])
    m.db.task.update.mockResolvedValue({ ...task, assigneeId: 'sub' })
  })

  it('ограничивает чтение и запись руководством', async () => {
    m.session.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
    m.session.mockResolvedValue({ id: 'sub', roleCodes: ['installer'] })
    expect((await GET()).status).toBe(403)
    expect((await post([choice])).status).toBe(403)
    expect(m.db.task.findMany).not.toHaveBeenCalled()
  })

  it('прогноз не пишет в базу, исключает наблюдателей, неактивные связи и другие даты', async () => {
    m.db.task.findMany.mockResolvedValue([
      task, { ...task, observers: [{ userId: 'sub' }] }, { ...task, orgFunctionId: 'other' },
      { ...task, plannedDate: new Date('2027-01-04') },
    ])
    const result = await (await GET()).json()
    expect(result.data).toMatchObject([{ ...choice, newName: 'Заместитель' }])
    expect(m.db.task.findMany.mock.calls[0][0].where).toMatchObject({
      deletedAt: null, type: 'org', control: null, dealId: null, status: { in: ['todo', 'in_progress'] },
      TaskTemplate: { assigneeStrategy: { in: ['function_head', 'function_responsible'] } },
    })
    expect(m.db.task.update).not.toHaveBeenCalled()
    expect(m.sync).not.toHaveBeenCalled()
  })

  it('отклоняет целиком устаревшие, дублирующиеся и подменённые выборки', async () => {
    expect((await post([choice, choice])).status).toBe(400)
    expect((await post([choice, { ...choice, id: 'closed' }])).status).toBe(409)
    expect((await post([{ ...choice, version: 'old' }])).status).toBe(409)
    expect((await post([{ ...choice, to: 'alien' }])).status).toBe(409)
    expect(m.db.task.update).not.toHaveBeenCalled()
    expect(m.sync).not.toHaveBeenCalled()
  })

  it('записывает только исполнителя, автора из сессии и обновляет оба календаря', async () => {
    const response = await post([choice])
    expect(await response.json()).toEqual({ count: 1 })
    expect(m.db.$queryRaw).toHaveBeenCalledOnce()
    expect(m.db.task.update).toHaveBeenCalledWith({
      where: { id: 'one' }, data: { assigneeId: 'sub', updatedAt: expect.any(Date) },
    })
    expect(m.db.auditLog.create.mock.calls[0][0].data).toMatchObject({ userId: 'director', action: 'org_reassign' })
    expect(m.sync).toHaveBeenCalledWith(['base', 'sub'])
  })
})
