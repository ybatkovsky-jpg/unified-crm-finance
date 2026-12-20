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

export function assertSubtaskAcyclic(edges: { parentId: string; childId: string }[], parentId: string, childId: string) {
  const pending = [childId]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (id === parentId) throw new ConflictError('Связь создаёт цикл подзадач')
    if (seen.has(id)) continue
    seen.add(id)
    for (const edge of edges) if (edge.parentId === id) pending.push(edge.childId)
  }
}

export function assertDependencyAcyclic(edges: { predecessorId: string; successorId: string }[], predecessorId: string, successorId: string) {
  try {
    assertSubtaskAcyclic(edges.map(e => ({ parentId: e.predecessorId, childId: e.successorId })), predecessorId, successorId)
  } catch (error) {
    if (error instanceof ConflictError) throw new ConflictError('Связь создаёт цикл зависимостей')
    throw error
  }
}

// Templates carry the project structure, never calendar dates or particular employees.
export function projectBlueprint(input: unknown) {
  const draft = object(input)
  let count = 0
  const stages = array(draft.stages, 20).map(value => {
    const stage = object(value)
    const tasks = array(stage.tasks, 100).map(task => {
      const t = object(task)
      if (++count > 100 || typeof t.required !== 'boolean') throw new ValidationError('Проверьте задачи шаблона, максимум 100')
      return { title: field(t.title), required: t.required, assigneeId: '', due: '' }
    })
    if (!tasks.some(t => t.required)) throw new ValidationError('На каждом этапе нужна обязательная задача')
    return { name: field(stage.name), tasks }
  })
  if (!stages.length) throw new ValidationError('Добавьте этап')
  return {
    title: field(draft.title), outcome: field(draft.outcome, 1500),
    leadId: '', deadline: '', observers: [], stages
  }
}

function templates() {
  return prisma.orgProjectTemplate.findMany({ where: { deletedAt: null },
    select: { id: true, title: true, definition: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } })
}

class OrgProjectsRepository {
  async template(actor: SessionUser, input: unknown) {
    if (!isAdminOrDirector(actor)) throw new ValidationError('Недостаточно прав')
    const body = object(input)
    const archive = body.action === 'archiveTemplate'
    const definition = archive ? null : projectBlueprint(body.draft)
    if (body.id === undefined && definition) {
      await prisma.orgProjectTemplate.create({ data: {
        definition, title: definition.title, createdBy: actor.id, updatedBy: actor.id
      } })
    } else {
      const updatedAt = new Date(field(body.updatedAt))
      if (!Number.isFinite(+updatedAt)) throw new ValidationError('Укажите версию шаблона')
      const result = await prisma.orgProjectTemplate.updateMany({
        where: { id: field(body.id), deletedAt: null, updatedAt },
        data: { updatedBy: actor.id, ...(definition ? { definition, title: definition.title } : { deletedAt: new Date() }) }
      })
      if (!result.count) throw new ConflictError('Шаблон изменён или архивирован. Обновите страницу.')
    }
    return templates()
  }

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
                durationMinutes: true,
                orgRequired: true,
                orgStageId: true,
                orgSuccessors: { where: { successor: { deletedAt: null } }, select: { successorId: true } },
                orgPredecessors: { where: { predecessor: { deletedAt: null } }, select: { predecessorId: true } },
                orgSubtasks: { where: { child: { deletedAt: null } }, select: { childId: true } },
                orgSubtaskParents: { where: { parent: { deletedAt: null } }, select: { parentId: true } },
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
      templates: manage ? await templates() : [],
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

  async subtask(actor: SessionUser, input: unknown) {
    const body = object(input)
    const projectId = field(body.projectId)
    const parentId = field(body.parentId)
    const childId = field(body.childId)
    if (parentId === childId) throw new ValidationError('Задача не может быть собственной подзадачей')
    if (body.action !== 'add' && body.action !== 'remove') throw new ValidationError('Недопустимое действие')
    return prisma.$transaction(async (extended) => {
      const tx = extended as unknown as Prisma.TransactionClient
      // Serialize all hierarchy edits for this project before reading edges.
      await tx.$queryRaw`SELECT id FROM "OrgProject" WHERE id = ${projectId} FOR UPDATE`
      const project = await tx.orgProject.findFirst({
        where: { id: projectId, deletedAt: null, ...(isAdminOrDirector(actor) ? {} : { members: { some: { userId: actor.id, role: 'lead' } } }) },
        select: { id: true },
      })
      if (!project) throw new NotFoundError('Проект недоступен')
      const nodes = await tx.task.findMany({
        where: { type: 'org', deletedAt: null, orgStage: { projectId } },
        select: { id: true },
      })
      const ids = nodes.map(n => n.id)
      if (!ids.includes(parentId) || !ids.includes(childId)) throw new NotFoundError('Задача проекта недоступна')
      if (body.action === 'remove') {
        await tx.orgProjectSubtask.deleteMany({ where: { parentId, childId } })
      } else {
        const edges = await tx.orgProjectSubtask.findMany({ where: { parentId: { in: ids } }, select: { parentId: true, childId: true } })
        assertSubtaskAcyclic(edges, parentId, childId)
        await tx.orgProjectSubtask.upsert({ where: { parentId_childId: { parentId, childId } }, create: { parentId, childId }, update: {} })
      }
      return { parentId, childId }
    }, { isolationLevel: 'ReadCommitted' })
  }

  async dependency(actor: SessionUser, input: unknown) {
    const body = object(input)
    const projectId = field(body.projectId)
    const predecessorId = field(body.predecessorId)
    const successorId = field(body.successorId)
    if (predecessorId === successorId) throw new ValidationError('Задача не может зависеть от самой себя')
    if (body.action !== 'add' && body.action !== 'remove') throw new ValidationError('Недопустимое действие')
    return prisma.$transaction(async (extended) => {
      const tx = extended as unknown as Prisma.TransactionClient
      // Serialize all hierarchy edits for this project before reading edges.
      await tx.$queryRaw`SELECT id FROM "OrgProject" WHERE id = ${projectId} FOR UPDATE`
      const project = await tx.orgProject.findFirst({
        where: { id: projectId, deletedAt: null, ...(isAdminOrDirector(actor) ? {} : { members: { some: { userId: actor.id, role: 'lead' } } }) },
        select: { id: true },
      })
      if (!project) throw new NotFoundError('Проект недоступен')
      const nodes = await tx.task.findMany({
        where: { type: 'org', deletedAt: null, orgStage: { projectId } },
        select: { id: true },
      })
      const ids = nodes.map(n => n.id)
      if (!ids.includes(predecessorId) || !ids.includes(successorId)) throw new NotFoundError('Задача проекта недоступна')
      if (body.action === 'remove') {
        await tx.orgProjectDependency.deleteMany({ where: { predecessorId, successorId } })
      } else {
        const edges = await tx.orgProjectDependency.findMany({ where: { predecessorId: { in: ids } }, select: { predecessorId: true, successorId: true } })
        assertDependencyAcyclic(edges, predecessorId, successorId)
        await tx.orgProjectDependency.upsert({ where: { predecessorId_successorId: { predecessorId, successorId } }, create: { predecessorId, successorId }, update: {} })
      }
      return { predecessorId, successorId }
    }, { isolationLevel: 'ReadCommitted' })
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
