import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector, requireSectionWrite } from '@/lib/auth/permissions'
import { taskMutationError } from '@/lib/auth/task-mutation'
import { prisma } from '@/lib/db/prisma'
import { auditTask } from '@/lib/db/task-audit'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/db/errors'
import { ControlDenied, transition } from '@/lib/db/task-control'
import { scheduleCalendarReconcileForUsers } from '@/lib/google-calendar/schedule'
import { isLearningTask } from '@/lib/learning/program'
import { dealTaskStep } from '@/lib/deal-workflow'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied = requireSectionWrite(actor, 'tasks')
    if (denied) return denied
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body.action !== 'string') throw new ValidationError('Укажите действие')
    const lead = isAdminOrDirector(actor)
    const result = await prisma.$transaction(
      async (extended) => {
        const tx = extended as unknown as Prisma.TransactionClient
        await tx.$queryRaw`SELECT id FROM "Task" WHERE id=${id} FOR UPDATE`
        const task = await tx.task.findUnique({
          where: { id },
          include: { control: { include: { events: { orderBy: { id: 'desc' }, take: 1 } } } },
        })
        if (!task || task.deletedAt || task.type !== 'org' || isLearningTask(id) || dealTaskStep(id))
          throw new NotFoundError('Поручение не найдено')
        const c = task.control
        if (body.action === 'enableReview') {
          if (!lead || requireSectionWrite(actor, 'org')) throw new ControlDenied()
          if (c || !task.templateId || task.dealId || task.projectId || task.contactId || task.status !== 'todo' ||
              !task.assigneeId || task.assigneeId !== body.expectedAssigneeId || task.assigneeId === actor.id ||
              task.completedAt || task.checkedItems.length) {
            throw new ConflictError('Нужна новая задача из шаблона с другим исполнителем. Обновите список.')
          }
          await tx.taskControl.create({ data: {
            taskId: id, requiresAcceptance: true, requiresReview: true, reviewerId: actor.id, phase: 'pending',
            events: { create: { actorId: actor.id, action: 'enableReview' } },
          } })
          await tx.task.update({ where: { id }, data: { updatedAt: new Date() } })
          return { status: task.status, assigneeId: task.assigneeId }
        }
        if (body.action === 'observers') {
          if (!lead) throw new ControlDenied()
          const ids: unknown = body.userIds
          if (
            !Array.isArray(ids) ||
            ids.length > 50 ||
            new Set(ids).size !== ids.length ||
            ids.some(
              (x) =>
                typeof x !== 'string' ||
                !x.trim() ||
                [actor.id, task.assigneeId, task.createdBy, c?.reviewerId].includes(x),
            )
          )
            throw new ValidationError('Проверьте список наблюдателей')
          const users = await tx.user.findMany({
            where: { id: { in: ids }, isActive: true, deletedAt: null },
            select: { id: true, UserRole: { select: { Role: { select: { code: true } } } } },
          })
          if (
            users.length !== ids.length ||
            users.some((u) => u.UserRole.some((r) => ['admin', 'director'].includes(r.Role.code)))
          )
            throw new ValidationError('Наблюдатели должны быть активными сотрудниками без прав руководителя')
          await tx.taskObserver.deleteMany({ where: { taskId: id } })
          if (ids.length)
            await tx.taskObserver.createMany({ data: ids.map((userId) => ({ userId, taskId: id })) })
          return { status: task.status, assigneeId: task.assigneeId }
        }
        if (!lead && actor.id !== task.assigneeId && actor.id !== c?.reviewerId) throw new ControlDenied()
        if (!c) throw new NotFoundError('Поручение не найдено')
        const next = transition(task, c, actor.id, lead, body.action, body.comment)
        if (body.eventId !== undefined && body.eventId !== c.events[0]?.id)
          throw new ConflictError('Обновите историю поручения')
        const now = new Date()
        await tx.taskControl.update({
          where: { taskId: id },
          data: {
            phase: next.phase,
            ...(next.action === 'accept' ? { acceptedBy: actor.id, acceptedAt: now } : {}),
            events: {
              create: { actorId: actor.id, action: next.action, comment: next.comment, createdAt: now },
            },
          },
        })
        const updated = await tx.task.update({
          where: { id },
          data: { status: next.status, updatedAt: now, completedAt: next.status === 'done' ? now : null },
        })
        await auditTask(tx, actor.id, next.action, task, updated)
        return { status: updated.status, assigneeId: updated.assigneeId }
      },
      { isolationLevel: 'ReadCommitted' },
    )
    if (body.action !== 'observers') scheduleCalendarReconcileForUsers([result.assigneeId])
    return NextResponse.json({ data: { status: result.status } })
  } catch (e) {
    if (e instanceof ControlDenied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return taskMutationError(e, 'task control')
  }
}
