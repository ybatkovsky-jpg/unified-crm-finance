import { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { taskTemplates } from './task-templates'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { coveredUser } from '../org/cover'
import { occurrencesBetween, scheduledOccurrences } from '../org/rrule'

const day = 86400000
type Tx = Prisma.TransactionClient

// The recurrence identity and its scheduled time may fall on different UTC dates.
async function candidates(tx: Tx, ownerId: string, week: Date) {
  const end = +week + 7 * day
  const from = new Date(+week - day)
  const to = new Date(Math.min(end + day, Date.now() + 5 * 366 * day))
  if (to < from) return []
  const templates = await tx.taskTemplate.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      pausedAt: null,
      rrule: { not: null },
      dtStart: { lte: to },
      AND: [{ OR: [{ dtEnd: null }, { dtEnd: { gte: from } }] }],
      OrgFunction: { deletedAt: null },
      OR: [
        { assigneeStrategy: 'fixed', fixedAssigneeId: ownerId },
        {
          OrgFunction: {
            FunctionAssignment: {
              some: {
                OR: [{ userId: ownerId }, { covers: { some: { substituteId: ownerId, cancelledAt: null } } }],
              },
            },
          },
        },
      ],
    },
    include: {
      OrgFunction: {
        select: {
          FunctionAssignment: {
            where: { User: { isActive: true, deletedAt: null } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: {
              role: true,
              userId: true,
              covers: {
                where: { cancelledAt: null, substitute: { isActive: true, deletedAt: null } },
                select: { startsOn: true, endsOn: true, substituteId: true },
              },
            },
          },
        },
      },
      Task: {
        where: { plannedDate: { gte: from, lte: to } },
        select: {
          id: true,
          title: true,
          plannedDate: true,
          dueDate: true,
          durationMinutes: true,
          deletedAt: true,
          status: true,
          assigneeId: true,
          orgFunctionId: true,
        },
      },
    },
  })
  return templates
    .flatMap((t) => {
      if (!t.rrule || !t.functionId || !t.OrgFunction) return []
      const assignments = t.OrgFunction.FunctionAssignment
      const role = t.assigneeStrategy === 'function_head' ? 'head' : 'responsible'
      const assignment = assignments.find((a) => a.role === role)
      const until = t.dtEnd && t.dtEnd < to ? t.dtEnd : to
      const dates = occurrencesBetween(t.rrule, t.dtStart, from, until)
      const existing = new Map(t.Task.map((task) => [task.plannedDate?.getTime(), task]))
      return scheduledOccurrences(dates, t).flatMap(({ plannedDate, dueDate }) => {
        const task = existing.get(+plannedDate)
        if (task) {
          if (
            task.deletedAt ||
            ['done', 'cancelled'].includes(task.status) ||
            task.assigneeId !== ownerId ||
            task.orgFunctionId !== t.functionId ||
            !task.dueDate
          )
            return []
        } else {
          const user =
            t.assigneeStrategy === 'fixed'
              ? t.fixedAssigneeId
              : t.assigneeStrategy.startsWith('function_') && assignment
                ? coveredUser(assignment.userId, assignment.covers, plannedDate)
                : null
          if (user !== ownerId) return []
        }
        const scheduledAt = task?.dueDate ?? dueDate
        if (scheduledAt < week || +scheduledAt >= end) return []
        const minutes = (task ? task.durationMinutes : t.durationMinutes) ?? 60
        const title = task?.title ?? t.title
        const key = JSON.stringify([t.id, plannedDate, scheduledAt, minutes, title, t.functionId])
        const problem =
          +scheduledAt + minutes * 60000 > end
            ? 'Завершится за пределами недели'
            : !assignments.some((a) => a.role === 'responsible') ||
                !assignments.some((a) => a.role === 'head' && a.userId !== ownerId)
              ? 'Нет ответственного или согласующего'
              : null
        return [
          {
            key,
            title,
            scheduledAt,
            minutes,
            problem,
            templateId: t.id,
            plannedDate,
            taskId: task?.id,
            functionId: t.functionId,
          },
        ]
      })
    })
    .sort((a, b) => +a.scheduledAt - +b.scheduledAt)
}

export async function planRecurring(ownerId: string, planId: string, selection?: unknown) {
  const preview = selection === undefined
  if (
    !preview &&
    (!Array.isArray(selection) ||
      !selection.length ||
      selection.length > 100 ||
      selection.some((k) => typeof k !== 'string' || k.length > 4096))
  ) {
    throw new ValidationError('Выберите от 1 до 100 повторений')
  }
  const selected = new Set<string>(Array.isArray(selection) ? selection : [])
  return prisma.$transaction(
    async (extended) => {
      const tx = extended as unknown as Tx
      if (!preview)
        await tx.$queryRaw`SELECT id FROM "OrgWeekPlan" WHERE id=${planId} AND "ownerId"=${ownerId} FOR UPDATE`
      const plan = await tx.orgWeekPlan.findFirst({
        where: { id: planId, ownerId },
        include: { items: { select: { taskId: true } } },
      })
      if (!plan) throw new NotFoundError('План недоступен')
      if (!['draft', 'returned'].includes(plan.status)) throw new ConflictError('Редактирование недоступно')
      const rows = await candidates(tx, ownerId, plan.week)
      const included = new Set(plan.items.map((i) => i.taskId))
      if (preview)
        return {
          id: planId,
          occurrences: rows
            .filter((r) => !r.taskId || !included.has(r.taskId))
            .map(({ key, title, scheduledAt, minutes, problem }) => ({
              key,
              title,
              scheduledAt,
              minutes,
              problem,
            })),
        }
      const chosen = rows.filter((r) => selected.has(r.key))
      const stale = () =>
        new ConflictError('Расписание или назначения изменились. Обновите список повторений.')
      if (chosen.length !== selected.size || chosen.some((r) => r.problem)) throw stale()
      const pending = chosen.filter((r) => !r.taskId || !included.has(r.taskId))
      if (!pending.length) return { id: planId, added: 0 }
      const ids = [...new Set(pending.map((r) => r.templateId))].sort()
      for (const id of ids) {
        const dates = pending.filter((r) => r.templateId === id && !r.taskId).map((r) => r.plannedDate)
        if (dates.length) await taskTemplates.materializeInTransaction(tx, id, new Date(), false, dates)
      }
      const tasks = await tx.task.findMany({
        where: {
          assigneeId: ownerId,
          deletedAt: null,
          status: { notIn: ['done', 'cancelled'] },
          OR: pending.map(({ templateId, plannedDate }) => ({ templateId, plannedDate })),
        },
      })
      const items = pending.map((row) => {
        const task = tasks.find(
          (t) => t.templateId === row.templateId && t.plannedDate?.getTime() === +row.plannedDate,
        )
        if (
          !task ||
          !task.dueDate ||
          +task.dueDate !== +row.scheduledAt ||
          task.title !== row.title ||
          task.orgFunctionId !== row.functionId ||
          (task.durationMinutes ?? 60) !== row.minutes
        )
          throw stale()
        return {
          planId,
          taskId: task.id,
          functionId: row.functionId,
          originalDue: task.dueDate,
          scheduledAt: row.scheduledAt,
          plannedMinutes: row.minutes,
        }
      })
      await tx.orgWeekItem.createMany({ data: items })
      const journal = Array.isArray(plan.journal) ? plan.journal : []
      await tx.orgWeekPlan.update({
        where: { id: planId },
        data: {
          journal: [
            ...journal,
            {
              action: 'recurring',
              at: new Date().toISOString(),
              actorId: ownerId,
              taskIds: items.map((i) => i.taskId),
            },
          ],
        },
      })
      return { id: planId, added: items.length }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 },
  )
}
