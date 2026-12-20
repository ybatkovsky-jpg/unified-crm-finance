import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { tasks } from './tasks'
import { auditTask } from './task-audit'
import { hasSection, isRoleCode } from '../auth/roles'
import { isAdminOrDirector } from '../auth/permissions'
import type { SessionUser } from '../auth/session'

function field(value: unknown, max = 180) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new ValidationError('Проверьте заполнение полей проекта')
  return value.trim()
}
function date(value: unknown) {
  const day = field(value, 10)
  const result = new Date(day + 'T18:00:00+03:00')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+result) || !result.toISOString().startsWith(day))
    throw new ValidationError('Укажите корректную дату')
  return result
}
function array(input: unknown, max: number): unknown[] {
  if (!Array.isArray(input) || input.length > max) throw new ValidationError('Проверьте состав проекта')
  return input
}
function object(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new ValidationError('Некорректные данные')
  return input as Record<string, unknown>
}
export function parseProject(input: unknown) {
  const body = object(input)
  const deadline = date(body.deadline)
  const members = new Map([[field(body.leadId), 'lead']])
  let count = 0
  const stages = array(body.stages, 20).map((value, position) => {
    const stage = object(value)
    const items = array(stage.tasks, 100).map((item) => {
      const t = object(item)
      const assigneeId = field(t.assigneeId)
      if (!members.has(assigneeId)) members.set(assigneeId, 'executor')
      const dueDate = date(t.due || body.deadline)
      if (++count > 100 || dueDate > deadline || typeof t.required !== 'boolean')
        throw new ValidationError('Допустимо до 100 задач со сроками в пределах проекта')
      return { title: field(t.title), assigneeId, dueDate, orgRequired: t.required }
    })
    if (!items.some((t) => t.orgRequired))
      throw new ValidationError('На каждом этапе нужна обязательная задача')
    return { name: field(stage.name), position, items }
  })
  if (!stages.length) throw new ValidationError('Добавьте этап')
  for (const id of array(body.observers, 100).map((v) => field(v))) {
    if (members.has(id)) throw new ValidationError('Наблюдатель не может одновременно занимать другую роль')
    members.set(id, 'observer')
  }
  return { title: field(body.title), outcome: field(body.outcome, 1500), deadline, stages, members }
}

const person = { id: true, name: true } as const
async function people(db: Pick<Prisma.TransactionClient, 'user'>, ids?: string[]) {
  const rows = await db.user.findMany({
    where: { isActive: true, deletedAt: null, ...(ids ? { id: { in: ids } } : {}) },
    select: { ...person, UserRole: { select: { Role: { select: { code: true } } } } },
    orderBy: { name: 'asc' },
  })
  return rows
    .filter((row) => {
      const roles = row.UserRole.map((r) => r.Role.code).filter(isRoleCode)
      return hasSection(roles, 'org') && hasSection(roles, 'tasks')
    })
    .map(({ id, name }) => ({ id, name }))
}

class OrgProjectsRepository {
  async list(actor: SessionUser) {
    const manage = isAdminOrDirector(actor)
    const projects = await prisma.orgProject.findMany({
      where: { deletedAt: null, ...(manage ? {} : { members: { some: { userId: actor.id } } }) },
      orderBy: { number: 'desc' },
      select: {
        id: true,
        number: true,
        title: true,
        outcome: true,
        deadline: true,
        members: { select: { role: true, user: { select: person } } },
        stages: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            name: true,
            tasks: {
              where: { deletedAt: null },
              orderBy: [{ dueDate: 'asc' }, { title: 'asc' }],
              select: {
                id: true,
                title: true,
                status: true,
                assigneeId: true,
                dueDate: true,
                orgRequired: true,
                orgStageId: true,
              },
            },
          },
        },
      },
    })
    return {
      actor: actor.id,
      manage,
      projects,
      people: manage ? await people(prisma as unknown as Prisma.TransactionClient) : [],
    }
  }

  async create(actor: SessionUser, input: unknown) {
    if (!isAdminOrDirector(actor)) throw new ValidationError('Недостаточно прав')
    const { stages, members, ...data } = parseProject(input)
    return prisma.$transaction(
      async (extended) => {
        const tx = extended as unknown as Prisma.TransactionClient
        if ((await people(tx, [...members.keys()])).length !== members.size)
          throw new ValidationError('Выберите действующих сотрудников с доступом к задачам и оргструктуре')
        const project = await tx.orgProject.create({
          data: {
            ...data,
            createdBy: actor.id,
            members: { create: [...members].map(([userId, role]) => ({ userId, role })) },
          },
        })
        const assignees = new Set<string>()
        for (const { items, ...stage } of stages) {
          const { id } = await tx.orgProjectStage.create({ data: { ...stage, projectId: project.id } })
          for (const item of items) {
            const task = await tx.task.create({
              data: {
                ...item,
                id: randomUUID(),
                type: 'org',
                orgStageId: id,
                createdBy: actor.id,
                updatedAt: new Date(),
              },
            })
            await auditTask(tx, actor.id, 'create', null, task)
            assignees.add(item.assigneeId)
          }
        }
        return { id: project.id, assignees: [...assignees] }
      },
      { timeout: 15000 },
    )
  }

  async move(actor: SessionUser, input: unknown) {
    const body = object(input)
    const projectId = field(body.projectId)
    const status = field(body.status)
    if (!['todo', 'in_progress', 'done'].includes(status)) throw new ValidationError('Недопустимый статус')
    return tasks.update(
      field(body.taskId),
      { status },
      async (task, tx) => {
        const role = task.assigneeId === actor.id ? { in: ['lead', 'executor'] } : 'lead'
        if (
          !task.orgStageId ||
          !(await tx.orgProjectStage.findFirst({
            where: {
              id: task.orgStageId,
              projectId,
              project: {
                deletedAt: null,
                ...(isAdminOrDirector(actor) ? {} : { members: { some: { userId: actor.id, role } } }),
              },
            },
          }))
        )
          throw new NotFoundError('Задача проекта недоступна')
        if (body.previous !== task.status) throw new ConflictError('Статус уже изменился. Обновите проект.')
      },
      actor.id,
    )
  }
}
export const orgProjects = new OrgProjectsRepository()
