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
      // Вторая неделя содержит единственный последний день расписания.
      const following = await createWeek(owner, iso(7))
      const [last] = await preview(owner, following.id)
      await planRecurring(owner, following.id, [last.key])
      const before = await prisma.orgWeekItem.findMany({
        where: { planId: plan.id },
        include: { task: true },
      })
      // Старый журнал не содержит снимков строк. Используем только подтверждённые импорты.
      const legacy = await prisma.orgWeekPlan.findUniqueOrThrow({ where: { id: plan.id } })
      await prisma.orgWeekPlan.update({
        where: { id: plan.id },
        data: {
          journal: JSON.parse(
            JSON.stringify(legacy.journal, (key, value) => (key === 'allocations' ? undefined : value)),
          ),
        },
      })
      const manual = before[0]
      const edit = {
        action: 'reschedule',
        itemId: manual.id,
        taskId: manual.taskId,
        previousStart: manual.scheduledAt.toISOString(),
        previousMinutes: 25,
        scheduledAt: new Date(+manual.scheduledAt + 60000).toISOString(),
        plannedMinutes: 30,
      }
      await expect(actWeek(head, plan.id, edit)).rejects.toMatchObject({ statusCode: 409 })
      await expect(
        actWeek(owner, plan.id, { ...edit, scheduledAt: date(7).toISOString() }),
      ).rejects.toMatchObject({ statusCode: 400 })
      await actWeek(owner, plan.id, edit)
      await expect(actWeek(owner, plan.id, edit)).rejects.toMatchObject({ statusCode: 409 })
      const changeSource = (durationMinutes: number) =>
        prisma.taskTemplate.update({
          where: { id: template },
          data: { durationMinutes, startClock: '11:00', updatedAt: new Date() },
        })
      await changeSource(35)
      const stale = await preview()
      expect(stale).toHaveLength(4)
      expect(stale.every((r) => r.previous?.minutes === 25 && r.scheduledAt.getUTCHours() === 8)).toBe(true)
      await changeSource(40)
      await expect(
        planRecurring(
          owner,
          plan.id,
          stale.map((r) => r.key),
        ),
      ).rejects.toMatchObject({ statusCode: 409 })
      const updates = await preview()
      expect(await planRecurring(owner, plan.id, [updates[0].key])).toMatchObject({ added: 0, updated: 1 })
      expect(await preview()).toHaveLength(3)
      expect(
        await planRecurring(
          owner,
          plan.id,
          (await preview()).map((r) => r.key),
        ),
      ).toMatchObject({ added: 0, updated: 3 })
      expect(await planRecurring(owner, plan.id)).toMatchObject({ preserved: 1, occurrences: [] })
      expect((await preview(owner, following.id))[0].previous?.minutes).toBe(25)
      await changeSource(45)
      expect((await preview()).every((r) => r.previous?.minutes === 40)).toBe(true)
      expect(
        await planRecurring(
          owner,
          following.id,
          (await preview(owner, following.id)).map((r) => r.key),
        ),
      ).toMatchObject({ added: 0, updated: 1 })
      expect(await prisma.task.count({ where: { templateId: template } })).toBe(7)
      const after = await prisma.orgWeekItem.findMany({ where: { planId: plan.id }, include: { task: true } })
      for (const row of after) {
        const original = before.find((i) => i.id === row.id)!
        expect(row.task).toEqual(original.task)
        expect(row.originalDue).toEqual(original.originalDue)
        expect(row.plannedMinutes).toBe(row.id === manual.id ? 30 : 40)
      }
      // Снятие и повторный импорт уже вручную сдвинутого поручения сохраняет его собственное время.
      const lastItem = await prisma.orgWeekItem.findFirstOrThrow({ where: { planId: following.id } })
      await actWeek(owner, following.id, { action: 'remove', itemId: lastItem.id })
      await prisma.task.update({ where: { id: lastItem.taskId }, data: { durationMinutes: 17 } })
      const [custom] = await preview(owner, following.id)
      expect(custom.minutes).toBe(17)
      await planRecurring(owner, following.id, [custom.key])
      expect(await planRecurring(owner, following.id)).toMatchObject({ preserved: 1, occurrences: [] })
      const review = await actWeek(owner, plan.id, { action: 'submit' })
      await expect(actWeek(owner, plan.id, remove)).rejects.toMatchObject({ statusCode: 409 })
      expect(loadMinutes(review.items).planned).toBe(190)
      await expect(actWeek(owner, plan.id, edit)).rejects.toMatchObject({ statusCode: 409 })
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
