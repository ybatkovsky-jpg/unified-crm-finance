import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { prisma } from '@/lib/db/prisma'
import { planRecurring } from '@/lib/db/org-week-recurring'
import { createWeek, actWeek, loadMinutes } from '@/lib/db/org-week-plans'
import { taskTemplates } from '@/lib/db/task-templates'

it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')(
  'прогноз недели не пишет в БД, учитывает замещение и повторный импорт после согласования',
  async () => {
    const [owner, head, sub, dept, fn, assignment, template] = Array.from({ length: 7 }, () => randomUUID())
    const users = [owner, head, sub]
    const monday = new Date()
    monday.setUTCHours(0, 0, 0, 0)
    monday.setUTCDate(monday.getUTCDate() + 15 - monday.getUTCDay())
    const date = (days: number) => new Date(+monday + days * 86400000)
    const iso = (days: number) => date(days).toISOString().slice(0, 10)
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
      await prisma.department.create({ data: { id: dept, name: dept, updatedAt: new Date() } })
      await prisma.orgFunction.create({
        data: { id: fn, name: fn, departmentId: dept, updatedAt: new Date() },
      })
      await prisma.functionAssignment.createMany({
        data: [
          { id: assignment, functionId: fn, role: 'responsible', userId: owner },
          { id: randomUUID(), functionId: fn, role: 'head', userId: head },
        ],
      })
      await prisma.taskTemplate.create({
        data: {
          id: template,
          title: 'Проверить инструмент',
          functionId: fn,
          createdBy: head,
          updatedAt: new Date(),
          rrule: 'FREQ=DAILY',
          dtStart: monday,
          dtEnd: date(7),
          startClock: '09:30',
          durationMinutes: 25,
          excludedDays: [iso(2)],
        },
      })
      const plan = await createWeek(owner, iso(0))
      const other = await createWeek(sub, iso(0))
      const preview = async (id = owner, p = plan.id) => (await planRecurring(id, p)).occurrences!
      const initial = await preview()
      expect(initial).toHaveLength(6)
      expect(initial[0].scheduledAt.toISOString()).toBe(iso(0) + 'T06:30:00.000Z')
      expect(await preview(sub, other.id)).toEqual([])
      await expect(planRecurring(sub, plan.id)).rejects.toMatchObject({ statusCode: 404 })
      await expect(planRecurring(owner, plan.id, [])).rejects.toMatchObject({ statusCode: 400 })
      const cover = await prisma.functionCover.create({
        data: {
          assignmentId: assignment,
          substituteId: sub,
          startsOn: date(1),
          endsOn: date(1),
          createdBy: head,
        },
      })
      expect(await preview(sub, other.id)).toHaveLength(1)
      await expect(
        planRecurring(
          owner,
          plan.id,
          initial.map((r) => r.key),
        ),
      ).rejects.toMatchObject({ statusCode: 409 })
      expect(await prisma.task.count({ where: { templateId: template } })).toBe(0)
      await planRecurring(sub, other.id, [initial[1].key])
      await prisma.functionCover.update({
        where: { id: cover.id },
        data: { cancelledAt: new Date(), cancelledBy: head },
      })
      const rows = await preview()
      expect(rows).toHaveLength(5)
      const keys = rows.map((r) => r.key)
      await taskTemplates.importOccurrences(template, [monday])
      const result = await Promise.all([
        planRecurring(owner, plan.id, keys),
        planRecurring(owner, plan.id, keys),
      ])
      expect(result.map((r) => r.added).sort()).toEqual([0, 5])
      expect(await preview()).toHaveLength(0)
      expect(await taskTemplates.importOccurrences(template, [monday, date(1), date(3)])).toBe(0)
      expect(await prisma.task.count({ where: { templateId: template } })).toBe(6)
      const item = await prisma.orgWeekItem.findFirstOrThrow({ where: { planId: plan.id } })
      const remove = { action: 'remove', itemId: item.id }
      await expect(actWeek(head, plan.id, remove)).rejects.toMatchObject({ statusCode: 409 })
      await actWeek(owner, plan.id, remove)
      expect(await preview()).toHaveLength(1)
      expect((await planRecurring(owner, plan.id, keys)).added).toBe(1)
      expect(await prisma.task.count({ where: { templateId: template } })).toBe(6)
      const review = await actWeek(owner, plan.id, { action: 'submit' })
      await expect(actWeek(owner, plan.id, remove)).rejects.toMatchObject({ statusCode: 409 })
      expect(loadMinutes(review.items).planned).toBe(125)
      expect(review.items).toHaveLength(5)
      expect(review.items.every((i) => i.task.assigneeId === owner && i.task.createdBy === head)).toBe(true)
      await actWeek(head, plan.id, { action: 'approve', reviewId: review.reviews[0].id })
      await expect(planRecurring(owner, plan.id, keys)).rejects.toMatchObject({ statusCode: 409 })
    } finally {
      await prisma.taskTemplate.updateMany({ where: { id: template }, data: { isActive: false } })
      await prisma.user.updateMany({ where: { id: { in: users } }, data: { isActive: false } })
    }
  },
  60000,
)
