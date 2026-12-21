/**
 * TaskTemplateRepository — шаблоны орг-задач + материализация инстансов. PLAT-06.
 *
 * Шаблон = разовая задача (rrule=null, dtStart=срок) или повторяющаяся (RFC-5545 rrule).
 * Из повторяющихся шаблонов лениво материализуются инстансы Task при наступлении срока:
 * при чтении доски/«Моих задач» вызывается materializeInstances(now) — для каждого активного
 * шаблона вычисляются инстансы с датой <= now, для которых нет Task(templateId, plannedDate),
 * и создаются. Идемпотентно: повторный вызов ничего не добавляет.
 *
 * Assignee-стратегии шаблона:
 *   function_responsible → первый FunctionAssignment(role=responsible) функции,
 *   function_head        → FunctionAssignment(role=head) функции,
 *   fixed                → fixedAssigneeId,
 *   unassigned           → без исполнителя.
 */

import { coveredUser } from '@/lib/org/cover'
import { prisma } from './prisma'
import type { TaskTemplate, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { NotFoundError, ValidationError } from './errors'
import { occurrencesBetween, isValidRrule, scheduledOccurrences } from '@/lib/org/rrule'

export const TEMPLATE_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const
export type TemplatePriority = (typeof TEMPLATE_PRIORITIES)[number]

export const ASSIGNEE_STRATEGIES = [
  'function_responsible',
  'function_head',
  'fixed',
  'unassigned',
] as const
export type AssigneeStrategy = (typeof ASSIGNEE_STRATEGIES)[number]

export const ASSIGNEE_STRATEGY_LABELS: Record<AssigneeStrategy, string> = {
  function_responsible: 'Ответственный функции',
  function_head: 'Руководитель функции',
  fixed: 'Конкретный сотрудник',
  unassigned: 'Без исполнителя',
}

const TEMPLATE_INCLUDE = {
  OrgFunction: { select: { id: true, name: true, Department: { select: { id: true, name: true } } } },
  User_TaskTemplate_createdByToUser: { select: { id: true, name: true } },
  User_TaskTemplate_fixedAssigneeToUser: { select: { id: true, name: true } },
} as const

export type TemplateDetails = {
  startClock?: string | null
  durationMinutes?: number | null
  excludedDays?: string[]
  checklist?: string[]
  instructionId?: string | null
}
export function validateTemplateDetails(data: TemplateDetails) {
  if (data.startClock != null && (typeof data.startClock !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(data.startClock))) throw new ValidationError('Invalid startClock')
  if (data.durationMinutes != null && (!Number.isInteger(data.durationMinutes) || data.durationMinutes <= 0 || data.durationMinutes > 2147483647)) throw new ValidationError('Invalid durationMinutes')
  if (data.excludedDays !== undefined && (!Array.isArray(data.excludedDays) || data.excludedDays.some(d => typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0,10) !== d))) throw new ValidationError('Invalid excludedDays')
  if (data.checklist !== undefined && (!Array.isArray(data.checklist) || data.checklist.some(s => typeof s !== 'string' || !s.trim()))) throw new ValidationError('Invalid checklist')
  if (data.instructionId != null && (typeof data.instructionId !== 'string' || !data.instructionId.trim())) throw new ValidationError('Invalid instructionId')
}
function templateDetails(data: TemplateDetails) {
  return {
    ...(data.startClock !== undefined && {startClock:data.startClock}),
    ...(data.durationMinutes !== undefined && {durationMinutes:data.durationMinutes}),
    ...(data.excludedDays !== undefined && {excludedDays:data.excludedDays}),
    ...(data.checklist !== undefined && {checklist:data.checklist}),
    ...(data.instructionId !== undefined && {instructionId:data.instructionId}),
  }
}
export type TaskTemplateCreateInput = TemplateDetails & {
  functionId?: string | null
  title: string
  description?: string | null
  priority?: TemplatePriority
  rrule?: string | null
  dtStart: Date
  dtEnd?: Date | null
  assigneeStrategy?: AssigneeStrategy
  fixedAssigneeId?: string | null
  createdBy: string
}

export function validateTemplateFields(data: { title: string; dtStart: Date; dtEnd?: Date | null; assigneeStrategy?: string; fixedAssigneeId?: string | null; functionId?: string | null; priority?: string }) {
  if (typeof data.title !== 'string' || !data.title.trim()) throw new ValidationError('Template title is required')
  if (!(data.dtStart instanceof Date) || !Number.isFinite(data.dtStart.getTime())) throw new ValidationError('Invalid dtStart')
  if (data.dtEnd && (!Number.isFinite(data.dtEnd.getTime()) || data.dtEnd < data.dtStart)) throw new ValidationError('Invalid dtEnd')
  const strategy = data.assigneeStrategy ?? 'function_responsible'
  if (!ASSIGNEE_STRATEGIES.includes(strategy as AssigneeStrategy)) throw new ValidationError('Invalid assignee strategy')
  if (strategy === 'fixed' && !data.fixedAssigneeId) throw new ValidationError('fixedAssigneeId is required when strategy=fixed')
  if (data.priority !== undefined && !TEMPLATE_PRIORITIES.includes(data.priority as TemplatePriority)) throw new ValidationError('Invalid priority')
}

export class TaskTemplateRepository {
  /** Все активные шаблоны (с функцией и исполнителем). */
  async findAll(): Promise<TaskTemplate[]> {
    const args: Prisma.TaskTemplateFindManyArgs = {
      where: { deletedAt: null },
      orderBy: [{ title: 'asc' }],
      include: TEMPLATE_INCLUDE,
    }
    return prisma.taskTemplate.findMany(args) as any
  }

  async findById(id: string): Promise<any> {
    const args: Prisma.TaskTemplateFindUniqueArgs = {
      where: { id },
      include: TEMPLATE_INCLUDE,
    }
    return prisma.taskTemplate.findUnique(args)
  }

  /** Создать шаблон. Валидирует rrule и assignee-стратегию. */
  async create(data: TaskTemplateCreateInput): Promise<TaskTemplate> {
    validateTemplateFields(data)
    validateTemplateDetails(data)
    if (!data.title?.trim()) throw new ValidationError('Template title is required')
    if (!data.dtStart) throw new ValidationError('dtStart is required')

    // Функция опциональна, но если задана — должна существовать.
    if (data.functionId) {
      const fn = await prisma.orgFunction.findUnique({ where: { id: data.functionId } })
      if (!fn || fn.deletedAt) throw new NotFoundError(`Function ${data.functionId} not found`)
    }

    // rrule валидация (если задан — это повторяющаяся задача).
    if (data.rrule && !isValidRrule(data.rrule)) {
      throw new ValidationError(`Invalid RRULE: ${data.rrule}`)
    }

    // Assignee-стратегия.
    const strategy = data.assigneeStrategy ?? 'function_responsible'
    if (!ASSIGNEE_STRATEGIES.includes(strategy)) {
      throw new ValidationError(`Invalid assignee strategy: ${strategy}`)
    }
    if (strategy === 'fixed' && !data.fixedAssigneeId) {
      throw new ValidationError('fixedAssigneeId is required when strategy=fixed')
    }
    if (data.fixedAssigneeId) {
      const u = await prisma.user.findUnique({ where: { id: data.fixedAssigneeId } })
      if (!u || u.deletedAt || !u.isActive) throw new NotFoundError(`User ${data.fixedAssigneeId} not found`)
    }

    return prisma.taskTemplate.create({
      data: {
        ...templateDetails(data),
        id: randomUUID(),
        functionId: data.functionId ?? null,
        title: data.title.trim(),
        description: data.description ?? null,
        priority: data.priority ?? 'medium',
        rrule: data.rrule ?? null,
        dtStart: data.dtStart,
        dtEnd: data.dtEnd ?? null,
        isActive: true,
        assigneeStrategy: strategy,
        fixedAssigneeId: data.fixedAssigneeId ?? null,
        createdBy: data.createdBy,
        updatedAt: new Date(),
      },
      include: TEMPLATE_INCLUDE,
    }) as any
  }

  async update(id: string, data: Partial<TaskTemplateCreateInput> & { isActive?: boolean }): Promise<TaskTemplate> {
    const t = await prisma.taskTemplate.findUnique({ where: { id } })
    if (!t || t.deletedAt) throw new NotFoundError(`Template ${id} not found`)

    const merged = { ...t, ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) }
    validateTemplateFields(merged)
    validateTemplateDetails(merged)
    if (merged.fixedAssigneeId) {
      const u = await prisma.user.findUnique({ where: { id: merged.fixedAssigneeId } })
      if (!u || u.deletedAt || !u.isActive) throw new NotFoundError('Assignee not found or inactive')
    }
    if (data.rrule !== undefined && data.rrule && !isValidRrule(data.rrule)) {
      throw new ValidationError(`Invalid RRULE: ${data.rrule}`)
    }
    if (data.functionId !== undefined && data.functionId) {
      const fn = await prisma.orgFunction.findUnique({ where: { id: data.functionId } })
      if (!fn || fn.deletedAt) throw new NotFoundError(`Function ${data.functionId} not found`)
    }

    if (data.isActive !== undefined && typeof data.isActive !== 'boolean') throw new ValidationError('Invalid isActive')
    const now = new Date()
    const pauseChange = data.isActive === false && t.isActive
      ? { pausedAt: now }
      : data.isActive === true && !t.isActive
        ? { pausedAt: null, pauseHistory: [...(Array.isArray(t.pauseHistory) ? t.pauseHistory : []), ...(t.pausedAt ? [{from:t.pausedAt.toISOString(),to:now.toISOString()}] : [])] }
        : {}
    return prisma.taskTemplate.update({
      where: { id },
      data: {
        ...templateDetails(data),
        ...pauseChange,
        ...(data.functionId !== undefined && { functionId: data.functionId }),
        ...(data.title !== undefined && { title: data.title.trim() }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.priority !== undefined && { priority: data.priority }),
        ...(data.rrule !== undefined && { rrule: data.rrule }),
        ...(data.dtStart !== undefined && { dtStart: data.dtStart }),
        ...(data.dtEnd !== undefined && { dtEnd: data.dtEnd }),
        ...(data.isActive !== undefined && { isActive: data.isActive }),
        ...(data.assigneeStrategy !== undefined && { assigneeStrategy: data.assigneeStrategy }),
        ...(data.fixedAssigneeId !== undefined && { fixedAssigneeId: data.fixedAssigneeId }),
        updatedAt: new Date(),
      },
      include: TEMPLATE_INCLUDE,
    }) as any
  }

  async softDelete(id: string): Promise<void> {
    const t = await prisma.taskTemplate.findUnique({ where: { id } })
    if (!t || t.deletedAt) throw new NotFoundError(`Template ${id} not found`)
    await prisma.taskTemplate.update({ where: { id }, data: { deletedAt: new Date(), updatedAt: new Date() } })
  }

  // ── Материализация инстансов ────────────────────────────────────────

  /**
   * Резолв исполнителя для инстанса по стратегии шаблона.
   * Возвращает userId или null (если функция без назначений / unassigned).
   */
  async resolveAssignee(template: {
    assigneeStrategy: string
    fixedAssigneeId: string | null
    functionId: string | null
  }, db: Pick<Prisma.TransactionClient,'functionAssignment'> = prisma as unknown as Prisma.TransactionClient): Promise<string | null> {
    switch (template.assigneeStrategy) {
      case 'fixed':
        return template.fixedAssigneeId
      case 'unassigned':
        return null
      case 'function_head':
      case 'function_responsible': {
        if (!template.functionId) return null
        const wantRole = template.assigneeStrategy === 'function_head' ? 'head' : 'responsible'
        const a = await db.functionAssignment.findFirst({
          where: { functionId: template.functionId, role: wantRole, User: { isActive: true, deletedAt: null } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
        return a?.userId ?? null
      }
      default:
        return null
    }
  }

  /**
   * Материализовать инстансы Task для всех активных повторяющихся шаблонов.
   * Для каждого шаблона: вычислить инстансы с plannedDate <= now, которых ещё нет
   * (проверка по (templateId, plannedDate)), и создать Task с type='org'.
   * Идемпотентно. Возвращает кол-во созданных инстансов.
   *
   * Разовые шаблоны (rrule=null) НЕ материализуются здесь — они создают задачу
   * один раз в момент создания шаблона (createOneTimeInstance).
   */
  async materializeInstances(now: Date = new Date()): Promise<number> {
    const templates = await prisma.taskTemplate.findMany({
      where: { deletedAt: null, isActive: true, rrule: { not: null } },
    })

    let created = 0
    // Each template is locked and reread in its own transaction. A stable order
    // avoids overlapping calls holding multiple template locks.
    for (const {id} of templates) {
      created += await this.materializeTemplate(id, now, false)
    }
    return created
  }

  async forecast(id: string, from: Date, to: Date) {
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to < from || to.getTime()-from.getTime()>31*86400000) throw new ValidationError('Invalid forecast window')
    const t = await prisma.taskTemplate.findUnique({where:{id}})
    if (!t || t.deletedAt) throw new NotFoundError('Template not found')
    if (!t.isActive || t.pausedAt || !t.rrule) return []
    const upper = t.dtEnd && t.dtEnd < to ? t.dtEnd : to
    if (upper < from || upper < t.dtStart) return []
    const occurrences = scheduledOccurrences(occurrencesBetween(t.rrule,t.dtStart,from,upper),t)
    const existing = await prisma.task.findMany({where:{templateId:id,plannedDate:{in:occurrences.map(o=>o.plannedDate)}},select:{plannedDate:true}})
    const keys = new Set(existing.map(e=>e.plannedDate?.getTime()))
    return occurrences.map(o=>({...o,exists:keys.has(o.plannedDate.getTime())}))
  }

  async importOccurrences(id: string, selected: Date[]): Promise<number> {
    if (!Array.isArray(selected) || !selected.length || selected.length > 100 || selected.some(d=>!Number.isFinite(d.getTime()))) throw new ValidationError('Invalid selected dates')
    return this.materializeTemplate(id,new Date(),false,selected)
  }

  private async materializeTemplate(id: string, now: Date, oneTime: boolean, selected?: Date[]): Promise<number> {
    return prisma.$transaction(extended =>
      this.materializeInTransaction(extended as unknown as Prisma.TransactionClient, id, now, oneTime, selected),
      { isolationLevel: 'ReadCommitted' })
  }

  async materializeInTransaction(tx: Prisma.TransactionClient, id: string, now: Date, oneTime: boolean, selected?: Date[]): Promise<number> {
      await tx.$queryRaw`SELECT id FROM "TaskTemplate" WHERE id=${id} FOR UPDATE`
      const t=await tx.taskTemplate.findUnique({where:{id}})
      if(!t||t.deletedAt||!t.isActive||t.pausedAt||Boolean(t.rrule)===oneTime) {
        if(selected) throw new ValidationError('Template unavailable for import')
        return 0
      }
      let dates: Date[]
      if(selected){
        const horizon = now.getTime()+5*366*86400000
        dates = [...new Set(selected.map(d=>d.getTime()))].map(ms=>new Date(ms))
        if(dates.some(d=>d<t.dtStart || d.getTime()>horizon || (t.dtEnd && d>t.dtEnd) ||
          !occurrencesBetween(t.rrule!,t.dtStart,d,d).some(o=>o.getTime()===d.getTime()))) throw new ValidationError('Invalid occurrence')
      }else if(oneTime){
        // A one-time template is materialized immediately, even for a future due date.
        dates=[t.dtStart]
      }else{
        const upper=t.dtEnd&&t.dtEnd<now?t.dtEnd:now
        if(upper<t.dtStart)return 0
        // Preserve the existing soft-skip policy for invalid historical RRULE,
        // but explicitly report the affected template without leaking its contents.
        if(!isValidRrule(t.rrule!)){
          console.warn('[task materialization] invalid RRULE for template',t.id)
          return 0
        }
        dates=occurrencesBetween(t.rrule!,t.dtStart,t.dtStart,upper)
      }
      const scheduled = scheduledOccurrences(dates,t).filter(o => selected || oneTime || o.dueDate <= now)
      if(selected && scheduled.length !== dates.length) throw new ValidationError('Excluded or paused occurrence')
      const dueByIdentity = new Map(scheduled.map(o => [o.plannedDate.getTime(),o.dueDate]))
      dates = scheduled.map(o => o.plannedDate)
      if(!dates.length)return 0
      const existing=await tx.task.findMany({where:{templateId:id,plannedDate:{in:dates}},select:{plannedDate:true}})
      const keys=new Set(existing.map(e=>e.plannedDate?.getTime()))
      const missing=dates.filter(d=>!keys.has(d.getTime()))
      if(!missing.length)return 0
      const assigneeId = await this.resolveAssignee(t, tx)
      const covers = assigneeId && t.functionId && t.assigneeStrategy.startsWith('function_')
        ? await tx.functionCover.findMany({
            where: {
              assignment: { functionId: t.functionId, userId: assigneeId,
                role: t.assigneeStrategy === 'function_head' ? 'head' : 'responsible' },
              cancelledAt: null, substitute: { isActive: true, deletedAt: null },
            },
            select: { startsOn: true, endsOn: true, substituteId: true },
          })
        : []
      // Unique occurrence index also protects against writers not using this helper.
      // No existing task is updated, including soft-deleted/finished instances.
      const result=await tx.task.createMany({skipDuplicates:true,data:missing.map(d=>({
        id:randomUUID(),title:t.title,description:t.description,type:'org',
        status:'todo',priority:t.priority,dueDate:dueByIdentity.get(d.getTime())!,templateId:t.id,plannedDate:d,
        durationMinutes:t.durationMinutes,checklist:t.checklist,checkedItems:[],instructionId:t.instructionId,
        orgFunctionId:t.functionId,assigneeId:coveredUser(assigneeId, covers, d),createdBy:t.createdBy,updatedAt:new Date(),
      }))})
      return result.count
  }

  /** Materialize a one-time template immediately and idempotently. */
  async createOneTimeInstance(templateId: string): Promise<void> {
    await this.materializeTemplate(templateId,new Date(),true)
  }

}

/** Singleton instance */
export const taskTemplates = new TaskTemplateRepository()
export default taskTemplates
