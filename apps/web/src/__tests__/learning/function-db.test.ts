import { randomUUID } from 'node:crypto'
import { it, expect, vi } from 'vitest'
import { prisma } from '@/lib/db/prisma'
import { duties } from '@/lib/db/duties'
import { GET, POST } from '@/app/api/learning/route'

const session = vi.hoisted(() => ({ id: '', roleCodes: ['installer'] }))
vi.mock('@/lib/auth/session', () => ({ getSession: async () => session }))

it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')(
  'назначение по функции, аттестация и подтверждение отмены через API',
  async () => {
    const [boss, worker, second, outsider, dept, fn, code] = Array.from({ length: 7 }, () => randomUUID())
    const users = [boss, worker, second, outsider]
    function post(user: string, action: string, id: string, fields: object = {}) {
      session.id = user
      session.roleCodes = [user === boss ? 'director' : 'installer']
      return POST(
        new Request('http://localhost/api/learning', {
          method: 'POST',
          body: JSON.stringify({ action, id, functionId: fn, ...fields }),
        }),
      )
    }
    await prisma.user.createMany({
      data: users.map((id) => ({
        id,
        name: id,
        email: id + '@example.invalid',
        passwordHash: 'disabled',
        updatedAt: new Date(),
      })),
    })
    try {
      for (const roleCode of ['director', 'installer']) {
        const role = await prisma.role.upsert({
          where: { code: roleCode },
          update: {},
          create: {
            id: randomUUID(),
            code: roleCode,
            name: roleCode,
            updatedAt: new Date(),
          },
        })
        await prisma.userRole.createMany({
          data: (roleCode === 'director' ? [boss] : users.slice(1)).map((userId) => ({
            userId,
            roleId: role.id,
          })),
        })
      }
      await prisma.department.create({ data: { id: dept, name: dept, updatedAt: new Date() } })
      await prisma.orgFunction.create({
        data: { id: fn, name: fn, departmentId: dept, updatedAt: new Date() },
      })
      const join = async (userId: string, role: string) =>
        prisma.functionAssignment.create({
          data: {
            id: randomUUID(),
            functionId: fn,
            userId,
            role,
          },
        })
      await join(worker, 'responsible')
      await join(worker, 'head')
      await join(boss, 'head')
      const program = await prisma.learningProgram.create({
        data: {
          code,
          version: 1,
          title: 'Проверка заказа',
          roleCodes: ['installer'],
          publishedAt: new Date(),
          createdBy: boss,
          materials: [
            { id: 'm', title: 'Порядок', content: 'Сверить размеры', category: 'Контроль', path: 'test.md' },
          ],
          questions: [
            {
              id: 'q',
              materialId: 'm',
              prompt: 'Что проверить?',
              options: ['Размеры', 'Другое'],
              correct: [0],
              explanation: 'Размеры',
              critical: true,
            },
          ],
          passPercent: 80,
          maxAttempts: 3,
          cooldownMin: 0,
          dueDays: 7,
        },
      })
      const id = program.id
      expect((await post(worker, 'preview-function', id)).status).toBe(403)
      expect((await post(boss, 'preview-function', id)).status).toBe(404)
      await prisma.functionProfile.create({
        data: {
          functionId: fn,
          updatedBy: boss,
          programCodes: [code],
          duties: ['Проверять'],
          result: 'Заказ проверен',
        },
      })
      const preview = async () => (await post(boss, 'preview-function', id)).json()
      const initial = await preview()
      expect(initial.count).toBe(1)
      expect(initial.recipients).toHaveLength(2)
      expect(await prisma.learningAssignment.count({ where: { programId: id } })).toBe(0)
      await join(second, 'responsible')
      expect((await post(boss, 'assign-function', id, { expected: [worker] })).status).toBe(409)
      const expected = [worker, second].sort()
      const send = () => post(boss, 'assign-function', id, { expected })
      expect((await Promise.all([send(), send()])).map((r) => r.status).sort()).toEqual([200, 409])
      expect((await preview()).count).toBe(0)
      const assignments = await prisma.learningAssignment.findMany({ where: { programId: id } })
      expect(assignments.map((a) => a.userId).sort()).toEqual(expected)
      const a = assignments.find((a) => a.userId === worker)!
      const pending = assignments.find((a) => a.userId === second)!
      expect((await post(outsider, 'acknowledge', a.id, { materialId: 'm' })).status).toBe(404)
      expect((await post(worker, 'acknowledge', a.id, { materialId: 'm' })).status).toBe(200)
      const attempt = await (await post(worker, 'start', a.id)).json()
      const answers = { q: [attempt.questions[0].options.indexOf('Размеры')] }
      expect(
        await (await post(worker, 'submit', a.id, { attemptId: attempt.id, answers })).json(),
      ).toMatchObject({ passed: true, score: 100 })
      expect((await post(worker, 'retire', id, { reason: 'Новая редакция' })).status).toBe(403)
      for (let i = 0; i < 2; i++)
        expect((await post(boss, 'retire', id, { reason: 'Новая редакция' })).status).toBe(200)
      expect((await post(boss, 'preview-function', id)).status).toBe(404)
      expect((await post(second, 'start', pending.id)).status).toBe(404)
      expect((await duties(worker, ['installer'], false)).programs.some((p) => p.id === id)).toBe(false)
      expect(
        await prisma.notification.count({
          where: { dedupeKey: { in: assignments.map((row) => row.id + ':retired') } },
        }),
      ).toBe(2)
      expect((await prisma.task.findUniqueOrThrow({ where: { id: a.taskId } })).status).toBe('done')
      expect((await prisma.task.findUniqueOrThrow({ where: { id: pending.taskId } })).status).toBe(
        'cancelled',
      )
      expect((await post(outsider, 'acknowledge-retirement', a.id)).status).toBe(404)
      expect((await post(worker, 'acknowledge-retirement', a.id)).status).toBe(200)
      session.id = boss
      session.roleCodes = ['director']
      const { management } = await (await GET()).json()
      const result = management.results.find((r: { id: string }) => r.id === a.id)
      expect(result.retirementAcknowledgedAt).toBeTruthy()
      expect(result.attempts[0].score).toBe(100)
      expect(
        management.results.find((r: { id: string }) => r.id === pending.id).retirementAcknowledgedAt,
      ).toBeNull()
    } finally {
      await prisma.user.updateMany({ where: { id: { in: users } }, data: { isActive: false } })
    }
  },
  60000,
)
