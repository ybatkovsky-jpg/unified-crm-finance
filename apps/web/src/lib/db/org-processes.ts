import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { isAdminOrDirector } from '@/lib/auth/permissions'
import type { SessionUser } from '@/lib/auth/session'

type Tx = Prisma.TransactionClient
type Definition = { title: string; functionId: string; hours: number }
function field(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 200) throw new ValidationError('Некорректное поле')
  return v.trim()
}
export function parseDefinition(raw: unknown): Definition[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30) throw new ValidationError('Требуется 1–30 шагов')
  return raw.map(v => {
    if (!v || !Number.isInteger(v.hours) || v.hours < 1 || v.hours > 720) throw new ValidationError('Срок 1–720 часов')
    return { title: field(v.title), functionId: field(v.functionId), hours: v.hours }
  })
}
async function participants(tx: Tx, functionId: string) {
  const fn = await tx.orgFunction.findFirst({ where: { id: functionId, deletedAt: null } })
  if (!fn) throw new ValidationError('Функция недоступна')
  const rows = await tx.functionAssignment.findMany({
    where: { functionId, User: { isActive: true, deletedAt: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  const assignee = rows.find(r => r.role === 'responsible')
  const reviewer = rows.find(r => r.role === 'head' && r.userId !== assignee?.userId)
  if (!assignee || !reviewer) throw new ValidationError('Нужны разные исполнитель и руководитель функции')
  return { assigneeId: assignee.userId, reviewerId: reviewer.userId }
}
async function activate(tx: Tx, step: { id: string; title: string; functionId: string; assigneeId: string; dueDate: Date }, actorId: string) {
  const task = await tx.task.create({ data: {
    id: randomUUID(), title: step.title, type: 'org', status: 'todo', orgFunctionId: step.functionId,
    assigneeId: step.assigneeId, dueDate: step.dueDate, createdBy: actorId, updatedAt: new Date(),
  } })
  await tx.orgProcessStep.update({ where: { id: step.id }, data: { taskId: task.id, status: 'working', journal: [{ action: 'activate', actorId, at: new Date().toISOString() }] } })
}
export const orgProcesses = {
  async publish(actor: SessionUser, input: { templateId?: string; title: unknown; steps: unknown }) {
    if (!isAdminOrDirector(actor)) throw new NotFoundError('Публикация недоступна')
    const definition = parseDefinition(input.steps)
    const title = field(input.title)
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx
      for (const step of definition) await participants(tx, step.functionId)
      const template = input.templateId
        ? await tx.orgProcessTemplate.findUnique({ where: { id: field(input.templateId) } })
        : await tx.orgProcessTemplate.create({ data: { title, createdBy: actor.id } })
      if (!template) throw new NotFoundError('Шаблон не найден')
      await tx.$queryRaw`SELECT id FROM "OrgProcessTemplate" WHERE id = ${template.id} FOR UPDATE`
      const latest = await tx.orgProcessVersion.findFirst({ where: { templateId: template.id }, orderBy: { number: 'desc' } })
      return tx.orgProcessVersion.create({ data: { templateId: template.id, number: (latest?.number ?? 0) + 1, definition, publishedBy: actor.id } })
    }, { isolationLevel: 'ReadCommitted' })
  },
  async launch(actor: SessionUser, templateIdRaw: unknown, keyRaw: unknown) {
    if (!isAdminOrDirector(actor)) throw new NotFoundError('Запуск недоступен')
    const templateId = field(templateIdRaw), launchKey = field(keyRaw)
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.id} FOR UPDATE`
      const existing = await tx.orgProcessRun.findUnique({ where: { startedBy_launchKey: { startedBy: actor.id, launchKey } }, include: { version: true, steps: true } })
      if (existing) {
        if (existing.version.templateId !== templateId) throw new ConflictError('Ключ уже использован для другого шаблона')
        return existing
      }
      const version = await tx.orgProcessVersion.findFirst({ where: { templateId }, orderBy: { number: 'desc' } })
      if (!version) throw new NotFoundError('Нет опубликованной версии')
      const definition = parseDefinition(version.definition)
      const run = await tx.orgProcessRun.create({ data: { versionId: version.id, startedBy: actor.id, launchKey } })
      let deadline = Date.now()
      for (const [position, def] of definition.entries()) {
        deadline += def.hours * 3600000
        const people = await participants(tx, def.functionId)
        const step = await tx.orgProcessStep.create({ data: { runId: run.id, position, title: def.title, functionId: def.functionId, ...people, dueDate: new Date(deadline) } })
        if (position === 0) await activate(tx, step, actor.id)
      }
      return tx.orgProcessRun.findUniqueOrThrow({ where: { id: run.id }, include: { version: true, steps: true } })
    }, { isolationLevel: 'ReadCommitted' })
  },
  async transition(actor: SessionUser, runId: string, stepId: string, action: unknown, reason: unknown) {
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx
      await tx.$queryRaw`SELECT id FROM "OrgProcessRun" WHERE id = ${runId} FOR UPDATE`
      const step = await tx.orgProcessStep.findFirst({ where: { id: stepId, runId }, include: { run: true } })
      if (!step || ![step.assigneeId, step.reviewerId].includes(actor.id)) throw new NotFoundError('Шаг недоступен')
      if (step.run.status !== 'active' || !step.taskId) throw new ConflictError('Шаг не активен')
      let status: string
      if (action === 'submit' && actor.id === step.assigneeId && ['working', 'returned'].includes(step.status)) status = 'review'
      else if (action === 'approve' && actor.id === step.reviewerId && step.status === 'review') status = 'done'
      else if (action === 'return' && actor.id === step.reviewerId && step.status === 'review') status = 'returned'
      else throw new ConflictError('Переход недоступен')
      const comment = typeof reason === 'string' ? reason.trim() : ''
      if (comment.length > 4000 || (action === 'return' && !comment)) throw new ValidationError('Укажите причину возврата')
      const journal = Array.isArray(step.journal) ? step.journal : []
      await tx.orgProcessStep.update({ where: { id: step.id }, data: { status, journal: [...journal, { action: String(action), actorId: actor.id, comment, at: new Date().toISOString() }] } })
      await tx.task.update({ where: { id: step.taskId }, data: { status: status === 'done' ? 'done' : 'in_progress', completedAt: status === 'done' ? new Date() : null, updatedAt: new Date() } })
      if (status === 'done') {
        const next = await tx.orgProcessStep.findUnique({ where: { runId_position: { runId, position: step.position + 1 } } })
        if (next) await activate(tx, next, actor.id)
        else await tx.orgProcessRun.update({ where: { id: runId }, data: { status: 'done' } })
      }
      return tx.orgProcessRun.findUniqueOrThrow({ where: { id: runId }, include: { steps: { orderBy: { position: 'asc' } } } })
    }, { isolationLevel: 'ReadCommitted' })
  },
}
