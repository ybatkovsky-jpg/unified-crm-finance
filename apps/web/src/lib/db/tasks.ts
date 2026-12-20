import {assertControlledPatch,participantsInclude,participation,participantView} from './task-control'
import { isLearningTask } from '@/lib/learning/program'
/**
 * TaskRepository — CRUD + фильтры + lineage переноса/пересоздания. PLAT-01.
 *
 * Паттерн как BudgetRepository: class-синглтон, валидация FK, randomUUID,
 * мягкое удаление. Дополнительно: фильтры (assignee/status/type/due),
 * статус-переходы, перенос (reschedule) и пересоздание (recreate) с lineage.
 */

import { prisma } from './prisma'
import type { Task, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'

/** Контролируемые значения type/status (модель хранит String, валидация — в коде). */
import {auditTask} from './task-audit'
import { ConflictError,NotFoundError,ValidationError } from './errors'
import { dealTaskStep,manualDealSteps } from '@/lib/deal-workflow'
import { normalizeReminderOffsets,validateTaskScheduleFields } from '@/lib/task-scheduling'

export const TASK_TYPES = ['measurement_1', 'measurement_2', 'installation', 'general', 'client', 'org'] as const
export type TaskType = (typeof TASK_TYPES)[number]

export const TASK_STATUSES = ['todo', 'in_progress', 'done', 'failed', 'cancelled'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

/** Метки типов выездов для UI. */
export const TASK_TYPE_LABELS: Record<string, string> = {
  measurement_1: 'Замер #1',
  measurement_2: 'Замер #2',
  installation: 'Монтаж',
  general: 'Общая',
  client: 'Клиентская',
  org: 'Орг-задача',
}

export type TaskCreateInput = Omit<
  Prisma.TaskUncheckedCreateInput,
  'id' | 'updatedAt'
> &
  Partial<Pick<Prisma.TaskUncheckedCreateInput, 'id' | 'updatedAt'>>

export interface TaskFilters {
  participant?: {id:string;lead:boolean}
  projectId?: string
  dealId?: string
  assigneeId?: string
  status?: string
  type?: string
  dueBefore?: string
  overdueOnly?: boolean
}

const ASSIGNEE_INCLUDE = {
  User_Task_assigneeIdToUser: { select: { id: true, name: true, email: true } },
} as const

async function checkProjectDate(tx:Prisma.TransactionClient,id:string,date:unknown) {
  const {project} = await tx.orgProjectStage.findUniqueOrThrow({where:{id},select:{project:{select:{deadline:true}}}})
  if(!(date instanceof Date) || !Number.isFinite(+date) || date > project.deadline)
    throw new ValidationError('Срок задачи должен быть в пределах проекта')
}

export type TaskAuthorization=(task:Task,tx:Prisma.TransactionClient)=>Promise<void>

export class TaskRepository {
  /** Одна задача по id (с исполнителем). */
  async findById(id: string): Promise<Task | null> {
    return prisma.task.findUnique({
      where: { id,deletedAt:null },
      include: ASSIGNEE_INCLUDE,
    })
  }

  /**
   * Список задач с фильтрами. deletedAt: null по умолчанию.
   * overdueOnly — только просроченные (dueDate < now, status не done/cancelled).
   */
  async findWithFilters(filters: TaskFilters): Promise<Task[]> {
    const where: Prisma.TaskWhereInput = { deletedAt: null }

    if (filters.projectId) where.projectId = filters.projectId
    if (filters.dealId) where.dealId = filters.dealId
    if (filters.participant) {
      const id=filters.participant.id
      where.OR=[{assigneeId:id},...participation(id)]
    } else if (filters.assigneeId) where.assigneeId = filters.assigneeId
    if (filters.status) where.status = filters.status
    if (filters.type) where.type = filters.type

    const now = new Date()
    if (filters.overdueOnly) {
      where.dueDate = { lt: now }
      where.status = { notIn: ['done', 'cancelled', 'failed'] }
    } else if (filters.dueBefore) {
      where.dueDate = { lte: new Date(filters.dueBefore) }
    }

    if(filters.participant){
      const {id,lead}=filters.participant
      const rows=await prisma.task.findMany({where,include:{...ASSIGNEE_INCLUDE,...participantsInclude},orderBy:[{dueDate:'asc'},{createdAt:'desc'}]})
      return rows.map(row=>participantView(row,id,lead)) as Task[]
    }
    const args: Prisma.TaskFindManyArgs = {
      where,
      include: ASSIGNEE_INCLUDE,
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }],
    }
    return prisma.task.findMany(args)
  }

  /** Создание задачи. Валидирует type/status и существование assignee/project. */
  async create(data: TaskCreateInput,actorId?:string): Promise<Task> {
    if (data.type && !TASK_TYPES.includes(data.type as TaskType)) {
      throw new Error(`Invalid task type: ${data.type}`)
    }
    if (data.status && !TASK_STATUSES.includes(data.status as TaskStatus)) {
      throw new Error(`Invalid task status: ${data.status}`)
    }
    const scheduleError=validateTaskScheduleFields({
      durationMinutes:data.durationMinutes,
      reminderOffsets:data.reminderOffsets,
    })
    if(scheduleError)throw new ValidationError(scheduleError)

    if (data.assigneeId) {
      const u = await prisma.user.findUnique({ where: { id: data.assigneeId }, select: { id: true } })
      if (!u) throw new Error(`Assignee ${data.assigneeId} not found`)
    }
    if (data.projectId) {
      const p = await prisma.project.findUnique({ where: { id: data.projectId }, select: { id: true } })
      if (!p) throw new Error(`Project ${data.projectId} not found`)
    }

    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient
      const task=await tx.task.create({
        data:{
          ...data,
          id:data.id??randomUUID(),
          reminderOffsets:Array.isArray(data.reminderOffsets)?normalizeReminderOffsets(data.reminderOffsets):data.reminderOffsets,
          updatedAt:data.updatedAt??new Date(),
        },
        include:ASSIGNEE_INCLUDE,
      })
      await auditTask(tx,actorId,'create',null,task)
      return task
    })
  }

  // Authorization callback runs against the same freshly locked row and transaction.
  private async lockedTask(tx:Prisma.TransactionClient,id:string,authorize?:TaskAuthorization){
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id=${id} FOR UPDATE`
    const old=await tx.task.findUnique({where:{id},include:{control:true,observers:true}})
    if(!old||old.deletedAt)throw new NotFoundError(`Task ${id} not found`)
    if(authorize)await authorize(old,tx)
    if(isLearningTask(id))throw new ConflictError('Обязательная задача изменяется только в разделе обучения.')
    return old
  }

  private async assertLeaf(tx:Prisma.TransactionClient,id:string){
    if(await tx.task.findFirst({where:{parentTaskId:id},select:{id:true}}))
      throw new ConflictError('У задачи уже есть преемник. Используйте новую задачу.')
  }

  async update(id:string,data:Partial<TaskCreateInput> & {checkedItems?: number[]},authorize?:TaskAuthorization,actorId?:string):Promise<Task>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient
      const old=await this.lockedTask(tx,id,authorize)
      if(await tx.orgProcessStep.findUnique({where:{taskId:id},select:{id:true}})||await tx.orgProcessGraphWork.findUnique({where:{taskId:id},select:{id:true}})) throw new ConflictError('Управляйте задачей через бизнес-процесс')
      await this.assertLeaf(tx,id)
      if(data.orgStageId!==undefined || data.orgRequired!==undefined) throw new ConflictError('Состав этапа фиксируется при создании проекта')
      if(old.orgStageId) {
        if ((data.assigneeId!==undefined && data.assigneeId!==old.assigneeId) ||
            (data.status!==undefined && !['todo','in_progress','done'].includes(data.status)) ||
            (data.type!==undefined && data.type!=='org') || data.projectId || data.dealId || data.contactId)
          throw new ConflictError('Нельзя изменить состав проекта или отменить задачу этапа')
        if(data.dueDate!==undefined) await checkProjectDate(tx,old.orgStageId,data.dueDate)
      }
      if(old.observers?.length && ((data.type!==undefined && data.type!=='org') || old.observers.some(o=>o.userId===data.assigneeId)))
        throw new ConflictError('Сначала удалите наблюдателя или измените состав участников')
      assertControlledPatch(old.control,data,actorId===old.assigneeId)
      if(data.type&&!TASK_TYPES.includes(data.type as TaskType))throw new ValidationError(`Invalid task type: ${data.type}`)
      if(data.status&&!TASK_STATUSES.includes(data.status as TaskStatus))throw new ValidationError(`Invalid task status: ${data.status}`)
      if(data.dueDate instanceof Date&&!Number.isFinite(data.dueDate.getTime()))throw new ValidationError('Invalid dueDate')
      if(data.checkedItems!==undefined) validateCheckedItems(old.checklist,data.checkedItems)
      const scheduleError=validateTaskScheduleFields({
        durationMinutes:data.durationMinutes,
        reminderOffsets:data.reminderOffsets,
      })
      if(scheduleError)throw new ValidationError(scheduleError)
      if(Array.isArray(data.reminderOffsets)){
        data={...data,reminderOffsets:normalizeReminderOffsets(data.reminderOffsets)}
      }
      const step=dealTaskStep(id)
      if(step&&data.status!==undefined&&(
        !['todo','in_progress','done'].includes(data.status)||
        (data.status==='done'&&(!manualDealSteps.has(step)||!['todo','in_progress'].includes(old.status)))||
        (old.status==='done'&&data.status!=='done')
      ))throw new ConflictError('Статус этой задачи определяется этапом сделки. Откройте карточку сделки, чтобы продолжить.')
      // Same values must not change completion timestamps or create audit noise.
      const changed=Object.entries(data).some(([key,value])=>value!==undefined&&(
        value instanceof Date?value.getTime()!==(old[key as keyof Task] instanceof Date?(old[key as keyof Task] as Date).getTime():NaN):value!==old[key as keyof Task]
      ))
      if(!changed)return tx.task.findUniqueOrThrow({where:{id},include:ASSIGNEE_INCLUDE})
      const task=await tx.task.update({where:{id},data:{...data,completedAt:data.status===old.status?undefined:data.status==='done'?new Date():data.status?null:undefined,updatedAt:new Date()},include:ASSIGNEE_INCLUDE})
      await auditTask(tx,actorId,'edit',old,task)
      return task
    },{isolationLevel:'ReadCommitted'})
  }

  async reschedule(id:string,newDueDate:Date,opts:{failedReason?:string;cancel?:boolean;assigneeId?:string}={},authorize?:TaskAuthorization,actorId?:string,action:'reschedule'|'recreate'='reschedule'):Promise<Task>{
    if(!Number.isFinite(newDueDate.getTime()))throw new ValidationError('Invalid dueDate')
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient
      const old=await this.lockedTask(tx,id,authorize)
      if(await tx.orgProcessStep.findUnique({where:{taskId:id},select:{id:true}})||await tx.orgProcessGraphWork.findUnique({where:{taskId:id},select:{id:true}})) throw new ConflictError('Управляйте задачей через бизнес-процесс')
      await this.assertLeaf(tx,id)
      if(old.orgStageId) await checkProjectDate(tx,old.orgStageId,newDueDate)
      if(old.orgStageId||old.control||old.observers?.length){
        if(action==='recreate'||opts.cancel||opts.assigneeId!==undefined&&opts.assigneeId!==old.assigneeId||!['todo','in_progress'].includes(old.status)||old.control?.phase==='review')
          throw new ConflictError('Можно только перенести дату активного поручения')
        const moved=await tx.task.update({where:{id},data:{dueDate:newDueDate,updatedAt:new Date()},include:ASSIGNEE_INCLUDE})
        await auditTask(tx,actorId,action,old,moved,undefined,opts.failedReason)
        return moved
      }
      if(old.status==='done')throw new ConflictError('Завершённую задачу нельзя перенести.')
      if(dealTaskStep(id)){
        if(opts.cancel)throw new ConflictError('Автоматическую задачу можно перенести без отмены.')
        const task=await tx.task.update({where:{id},data:{dueDate:newDueDate,assigneeId:opts.assigneeId,updatedAt:new Date()},include:ASSIGNEE_INCLUDE})
        await auditTask(tx,actorId,action,old,task,undefined,opts.failedReason)
        return task
      }
      // Failed/cancelled leaves can still be recreated, but never a second successor.
      const predecessor=await tx.task.update({where:{id},data:{status:opts.cancel?'cancelled':'failed',failedReason:opts.failedReason??null,completedAt:null,updatedAt:new Date()}})
      const successor=await tx.task.create({data:{
        id:randomUUID(),title:old.title,description:old.description,type:old.type,status:'todo',priority:old.priority,
        dueDate:newDueDate,durationMinutes:old.durationMinutes,reminderOffsets:old.reminderOffsets,
        checklist:old.checklist,checkedItems:[],instructionId:old.instructionId,
        contactId:old.contactId,projectId:old.projectId,dealId:old.dealId,
        orgFunctionId:old.orgFunctionId,assigneeId:opts.assigneeId??old.assigneeId,createdBy:old.createdBy,
        originalTaskId:old.originalTaskId??old.id,parentTaskId:old.id,updatedAt:new Date(),
      },include:ASSIGNEE_INCLUDE})
      await auditTask(tx,actorId,action,old,predecessor,successor,opts.failedReason)
      return successor
    },{isolationLevel:'ReadCommitted'})
  }

  async recreate(id:string,newDueDate:Date,failedReason:string,assigneeId?:string,authorize?:TaskAuthorization,actorId?:string):Promise<Task>{
    if(typeof failedReason!=='string'||!failedReason.trim())throw new ValidationError('failedReason is required to recreate')
    return this.reschedule(id,newDueDate,{failedReason,cancel:false,assigneeId},authorize,actorId,'recreate')
  }

  /**
   * PLAT-06: Орг-задачи (type='org') с учётом видимости.
   * - Директор: все орг-задачи.
   * - Руководитель функции (head): задачи функций, где он head.
   * - Ответственный: задачи, назначенные на него (assigneeId).
   * @param orgFunctionIds — функции, которые пользователь возглавляет (head). [] для не-head.
   */
  async findOrgTasks(opts: {
    userId: string
    isDirector?: boolean
    participants?:boolean
    headFunctionIds?: string[]
    filters?: { status?: string; functionId?: string; assigneeId?: string }
  }): Promise<Task[]> {
    const { userId, isDirector = false, headFunctionIds = [], filters = {} } = opts
    const where: Prisma.TaskWhereInput = { deletedAt: null, type: 'org' }

    if (filters.status) where.status = filters.status
    if (filters.functionId) where.orgFunctionId = filters.functionId
    if (filters.assigneeId) where.assigneeId = filters.assigneeId

    if (!isDirector) {
      // Видимость: свои assigneeId ИЛИ функции, где head.
      const headClause: Prisma.TaskWhereInput = headFunctionIds.length
        ? { orgFunctionId: { in: headFunctionIds } }
        : { id: '__none__' } // невозможное условие если нет head-функций
      where.OR = [{ assigneeId: userId }, headClause,...(opts.participants?participation(userId):[])]
    }

    const args = {
      where,
      include: {
        ...(opts.participants?participantsInclude:{}),
        ...ASSIGNEE_INCLUDE,
        OrgFunction: { select: { id: true, name: true, Department: { select: { id: true, name: true } } } },
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }],
    } satisfies Prisma.TaskFindManyArgs
    const rows=await prisma.task.findMany(args)
    return opts.participants?rows.map(row=>participantView(row,userId,isDirector)) as Task[]:rows
  }

  /** Мягкое удаление. */
  async softDelete(id:string,authorize?:TaskAuthorization,actorId?:string):Promise<Task>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient
      const old=await this.lockedTask(tx,id,authorize)
      if(await tx.orgProcessStep.findUnique({where:{taskId:id},select:{id:true}})||await tx.orgProcessGraphWork.findUnique({where:{taskId:id},select:{id:true}})) throw new ConflictError('Управляйте задачей через бизнес-процесс')
      if(old.orgStageId)throw new ConflictError('Нельзя удалять задачи этапа проекта')
      if(old.control)throw new ConflictError('Нельзя удалить контролируемое поручение')
      if(dealTaskStep(id))throw new ConflictError('Автоматическая задача закрывается вместе с этапом сделки.')
      const task=await tx.task.update({where:{id},data:{deletedAt:new Date(),updatedAt:new Date()}})
      await auditTask(tx,actorId,'soft_delete',old,task)
      return task
    },{isolationLevel:'ReadCommitted'})
  }
}

/** Singleton instance */
export const tasks = new TaskRepository()
export default tasks

export function validateCheckedItems(checklist: string[] | undefined, items: unknown): void {
 if(!Array.isArray(items)||!checklist?.length||items.some(i=>!Number.isInteger(i)||i<0||i>=checklist.length)||new Set(items).size!==items.length)throw new ValidationError('Invalid checkedItems')
}
