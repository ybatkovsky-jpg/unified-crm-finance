import type { Task, TaskControl } from '@prisma/client'
import { ConflictError, ValidationError } from './errors'

export class ControlDenied extends Error {
  statusCode = 403
}
type Assignment = Pick<Task, 'assigneeId' | 'createdBy' | 'status'>
type Control = Pick<
  TaskControl,
  'requiresAcceptance' | 'requiresReview' | 'phase' | 'reviewerId' | 'acceptedBy'
>

export function initialControl(body: Record<string, unknown>, assigneeId: string | null, creator: string) {
  const { requiresAcceptance = false, requiresReview = false, reviewerId = null } = body
  if (typeof requiresAcceptance !== 'boolean' || typeof requiresReview !== 'boolean')
    throw new ValidationError('Некорректные флаги поручения')
  if (!requiresReview && reviewerId !== null) throw new ValidationError('Проверка отключена')
  if (!requiresAcceptance && !requiresReview) return
  if (body.type !== 'org' || !assigneeId) throw new ValidationError('Укажите исполнителя орг-задачи')
  const reviewer = requiresReview ? (reviewerId ?? creator) : null
  if (reviewer !== null && (typeof reviewer !== 'string' || !reviewer.trim() || reviewer === assigneeId))
    throw new ValidationError('Нужен другой проверяющий')
  return {
    requiresAcceptance,
    requiresReview,
    reviewerId: reviewer,
    phase: requiresAcceptance ? 'pending' : 'working',
  }
}

export function assertControlledPatch(control: Control | null | undefined, patch: object, executor: boolean) {
  if (!control) return
  if (
    !executor ||
    !['working', 'returned'].includes(control.phase) ||
    Object.keys(patch).some((k) => k !== 'checkedItems')
  )
    throw new ConflictError('Используйте действия поручения')
}

export function transition(
  task: Assignment,
  c: Control,
  actor: string,
  lead: boolean,
  action: unknown,
  raw?: unknown,
) {
  const executor = task.assigneeId === actor
  const reviewer = !executor && (lead || c.reviewerId === actor)
  if (
    action !== 'accept' &&
    action !== 'submit' &&
    action !== 'approve' &&
    action !== 'return' &&
    action !== 'finish'
  )
    throw new ValidationError('Неизвестное действие')
  if (!(action === 'approve' || action === 'return' ? reviewer : executor))
    throw new ControlDenied('Нет прав на действие')
  if (!['todo', 'in_progress'].includes(task.status)) throw new ConflictError('Задача закрыта')
  const comment = typeof raw === 'string' ? raw.trim() : ''
  if (
    (raw != null && typeof raw !== 'string') ||
    comment.length > 4000 ||
    (!comment && (action === 'return' || action === 'submit'))
  )
    throw new ValidationError('Укажите результат или комментарий до 4000 символов')
  const working =
    ['working', 'returned'].includes(c.phase) && (!c.requiresAcceptance || c.acceptedBy === task.assigneeId)
  let phase: string
  if (action === 'accept' && c.requiresAcceptance && c.phase === 'pending' && !c.acceptedBy) phase = 'working'
  else if (action === 'submit' && working && c.requiresReview) phase = 'review'
  else if (action === 'finish' && working && !c.requiresReview) phase = 'done'
  else if (action === 'approve' && c.phase === 'review' && c.requiresReview) phase = 'done'
  else if (action === 'return' && c.phase === 'review' && c.requiresReview) phase = 'returned'
  else throw new ConflictError('Статус изменился. Обновите список.')
  return { phase, action, comment: comment || null, status: phase === 'done' ? 'done' : 'in_progress' }
}

export const participation = (id: string) => [
  { observers: { some: { userId: id } } },
  { control: { is: { reviewerId: id } } },
  { createdBy: id, control: { isNot: null } },
]

export const participantsInclude = {
  control: {
    include: {
      events: { orderBy: { id: 'asc' }, include: { actor: { select: { name: true } } } },
      reviewer: { select: { name: true } },
    },
  },
  observers: { select: { userId: true, user: { select: { name: true } } } },
} as const

// Additional participants receive task content only, never CRM links or related records.
export function participantView<
  T extends Task & { observers?: { userId: string }[]; control?: Control | null },
>(row: T, id: string, lead: boolean) {
  const owner = row.createdBy === id
  const executor = row.assigneeId === id
  const watching = row.observers?.some((o) => o.userId === id) ?? false
  const assignedReviewer = row.control?.reviewerId === id
  const readOnly = !lead && !owner && !executor
  const permissions = {
    readOnly,
    watching,
    executor,
    manage: lead,
    review: !executor && (lead || assignedReviewer),
  }
  if (!readOnly || (!watching && !assignedReviewer)) return { ...row, permissions }
  const {
    id: taskId,
    title,
    description,
    type,
    status,
    priority,
    dueDate,
    completedAt,
    durationMinutes,
    instructionId,
    checklist,
    checkedItems,
    control,
  } = row
  return {
    id: taskId,
    title,
    description,
    type,
    status,
    priority,
    dueDate,
    completedAt,
    durationMinutes,
    instructionId,
    checklist,
    checkedItems,
    control,
    permissions,
  }
}
