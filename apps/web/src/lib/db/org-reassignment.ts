import { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, ValidationError } from './errors'
import { auditTask } from './task-audit'
import { coveredUser } from '@/lib/org/cover'

type Tx = Prisma.TransactionClient
const active = { deletedAt: null, isActive: true }
const person = { id: true, name: true, email: true }
type Approval = { id: string; version: string; from: string | null; to: string }

function validateSelection(value: unknown): Approval[] {
  if (!Array.isArray(value) || !value.length || value.length > 100 ||
      value.some(row => !row || ![row.id, row.version, row.to].every(s => typeof s === 'string' && s.length && s.length <= 200)
        || (row.from !== null && typeof row.from !== 'string')) ||
      new Set(value.map(row => row.id)).size !== value.length) {
    throw new ValidationError('Выберите от 1 до 100 разных задач')
  }
  return value
}

async function candidates(db: Tx, ids?: string[]) {
  const rows = await db.task.findMany({
    where: {
      ...(ids && { id: { in: ids } }), type: 'org', deletedAt: null, completedAt: null,
      status: { in: ['todo', 'in_progress'] }, plannedDate: { not: null },
      dealId: null, projectId: null, contactId: null, control: null, Other_Task_ParentTask: null,
      OrgFunction: { deletedAt: null, Department: { deletedAt: null } },
      TaskTemplate: { deletedAt: null, assigneeStrategy: { in: ['function_head', 'function_responsible'] } },
    },
    include: {
      User_Task_assigneeIdToUser: { select: person },
      observers: { select: { userId: true } },
      TaskTemplate: { select: { assigneeStrategy: true, functionId: true } },
      OrgFunction: { select: { name: true } },
    },
    orderBy: [{ plannedDate: 'asc' }, { id: 'asc' }],
  })
  if (!rows.length) return []
  const assignments = await db.functionAssignment.findMany({
    where: { functionId: { in: [...new Set(rows.flatMap(r => r.orgFunctionId ?? []))] }, User: active },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      User: { select: person },
      covers: { where: { cancelledAt: null, substitute: active }, include: { substitute: { select: person } } },
    },
  })
  const primary = new Map<string, typeof assignments[number]>()
  for (const assignment of assignments) {
    const key = assignment.functionId + '/' + assignment.role
    if (!primary.has(key)) primary.set(key, assignment)
  }
  return rows.flatMap(task => {
    const template = task.TaskTemplate
    if (!template || !task.plannedDate || task.orgFunctionId !== template.functionId) return []
    const role = template.assigneeStrategy === 'function_head' ? 'head' : 'responsible'
    const assignment = primary.get(task.orgFunctionId + '/' + role)
    if (!assignment) return []
    const to = coveredUser(assignment.userId, assignment.covers, task.plannedDate)
    if (!to || to === task.assigneeId || task.observers.some(o => o.userId === to)) return []
    const substitute = assignment.covers.find(c => c.substituteId === to)?.substitute
    const next = substitute ?? assignment.User
    const previous = task.User_Task_assigneeIdToUser
    return [{ task, preview: {
      id: task.id, version: task.updatedAt.toISOString(), title: task.title,
      due: task.dueDate?.toISOString() ?? null, planned: task.plannedDate.toISOString(),
      functionName: task.OrgFunction?.name, from: task.assigneeId, to,
      oldName: previous?.name || previous?.email || 'Без исполнителя', newName: next.name || next.email,
      reason: substitute ? 'Замещение' : role === 'head' ? 'Руководитель функции' : 'Исполнитель функции',
    } }]
  })
}

export async function previewReassignment() {
  const rows = await candidates(prisma as unknown as Tx)
  return rows.map(row => row.preview)
}

export async function applyReassignment(actor: string, value: unknown) {
  const selected = validateSelection(value)
  const ids = selected.map(row => row.id)
  return prisma.$transaction(async extended => {
    const tx = extended as unknown as Tx
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`
    const rows = await candidates(tx, ids)
    const approvals = new Map(selected.map(row => [row.id, row]))
    if (rows.length !== selected.length || rows.some(({ preview }) => {
      const expected = approvals.get(preview.id)
      return !expected || expected.version !== preview.version || expected.from !== preview.from || expected.to !== preview.to
    })) throw new ConflictError('Задачи или назначения изменились. Обновите список и подтвердите заново.')
    for (const { task, preview } of rows) {
      const updated = await tx.task.update({
        where: { id: task.id }, data: { assigneeId: preview.to, updatedAt: new Date() },
      })
      await auditTask(tx, actor, 'org_reassign', task, updated, undefined, preview.reason)
    }
    return { count: rows.length, users: [...new Set(rows.flatMap(({preview}) => [preview.from, preview.to]))] }
  }, { isolationLevel: 'Serializable', timeout: 15000 })
}
