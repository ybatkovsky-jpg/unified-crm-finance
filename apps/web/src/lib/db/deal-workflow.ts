import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { getOrderKickoff } from './order-kickoff'
import { ConflictError } from './errors'
import { auditTask } from './task-audit'
import type { TaskAuthorization } from './tasks'
import {
  dealSalesStepForStage,
  dealSalesSteps,
  dealTaskStep,
  dealWorkflowPrefix,
  isDealSalesStep,
  nextDealStage,
} from '@/lib/deal-workflow'
import { notifyDealStageChange } from '../notifications/events'

type Target = { dealId: string } | { projectId: string } | { contractId: string }
type Step = { code: string; title: string; role?: 'technologist' | 'supply' | 'accountant'; stage?: string; days?: number }

export async function syncDealWorkflow(target: Target, actorId: string) {
  return prisma.$transaction(async (tx) => {
    const filter = 'dealId' in target ? { id: target.dealId }
      : 'projectId' in target ? { OR: [{ projectId: target.projectId }, { Project: { id: target.projectId } }] }
      : { OR: [{ contractId: target.contractId }, { Contract: { id: target.contractId } }, { Project: { contractId: target.contractId } }] }
    const match = await tx.deal.findFirst({ where: filter, select: { id: true } })
    if (!match) return []
    await tx.$queryRaw`SELECT id FROM "Deal" WHERE id = ${match.id} FOR UPDATE`
    const deal = await tx.deal.findUniqueOrThrow({
      where: { id: match.id },
      select: {
        id: true, managerId: true, contactId: true, contractId: true, projectId: true, deletedAt: true,
        Contract: { select: { id: true } },
        DealStage: { select: { code: true, isLostStage: true, isWonStage: true } },
        Project: {
          select: {
            id: true, managerId: true, status: true, deletedAt: true,
            BOM: { select: { status: true, BOMItem: { where: { isFromWarehouse: false }, take: 1, select: { id: true } } } },
            ProjectStage: { select: { code: true, assigneeId: true, endDate: true } },
            Production: {
              where: { deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              select: { id: true, title: true, status: true, materialMode: true, materialsReceivedAt: true,
                actualStartDate: true, ProductionMail: { where: { direction: 'outgoing', status: 'sent' }, select: { id: true }, take: 1 } },
            },
          },
        },
      },
    })
    const prefix = `${dealWorkflowPrefix}${deal.id}:`
    const project = deal.Project?.deletedAt ? null : deal.Project
    const prior = await tx.task.findMany({ where: { dealId: deal.id, id: { startsWith: prefix } } })
    const done = (code: string) => prior.some(task => task.id === prefix + code && task.status === 'done')
    const completed = new Set<string>()
    const wanted: Step[] = []
    const stage = deal.DealStage.code
    const contract = deal.contractId ?? deal.Contract?.id

    if (!deal.deletedAt && !deal.DealStage.isLostStage && project?.status !== 'completed' && (!deal.DealStage.isWonStage || project)) {
      if (!contract && !project) {
        // Задача привязана к текущей стадии воронки: пока сделка на этой
        // стадии, открыт ровно один соответствующий ей шаг. Следующий шаг
        // появится только после перехода на следующую стадию.
        const stepIndex = dealSalesSteps.findIndex(item => item.stageCode === stage)
        if (stepIndex >= 0) {
          dealSalesSteps.slice(0, stepIndex).forEach(item => completed.add(item.code))
          const currentStep = dealSalesSteps[stepIndex]
          wanted.push({ code: currentStep.code, title: currentStep.title })
        } else if (stage === 'contract') {
          dealSalesSteps.forEach(item => completed.add(item.code))
        }
      } else {
        for (const code of ['call', 'meeting', 'present', 'approval', 'contract']) completed.add(code)
        const kickoff = project ? await getOrderKickoff(project.id, tx as unknown as Prisma.TransactionClient) : null
        const signedContract = !project && contract ? await tx.contract.findUnique({
          where: { id: contract, deletedAt: null }, select: { status: true, signedAt: true },
        }) : null
        const signed = kickoff?.signed ?? (signedContract?.status === 'signed' || (signedContract?.status === 'active' && !!signedContract.signedAt))
        if (signed) completed.add('sign')
        if (!signed) wanted.push({ code: 'sign', title: 'Получить подпись на договоре' })
        if (signed && !project) wanted.push({ code: 'order', title: 'Оформить заказ из сделки' })
        if (project) completed.add('order')
        if (kickoff?.ready) completed.add('advance')
        if (signed && kickoff && !kickoff.ready) wanted.push({ code: 'advance', title: 'Получить предоплату клиента', role: 'accountant' })
        if (project && kickoff?.ready) {
          const specificationReady = project.BOM?.status === 'locked'
          const handedToTechnologist = specificationReady || done('technologist')
          if (handedToTechnologist) completed.add('technologist')
          if (specificationReady) completed.add('specification')
          if (!handedToTechnologist) wanted.push({ code: 'technologist', title: 'Передать заказ технологу' })
          else if (!specificationReady) wanted.push({ code: 'specification', title: 'Подготовить и передать утверждённую спецификацию', role: 'technologist', stage: 'specification', days: 2 })
          else {
            if (project.BOM?.BOMItem.length && !done('materials')) wanted.push({ code: 'materials', title: 'Заказать материалы по спецификации', role: 'supply', stage: 'procurement' })
            if (project.Production.length) completed.add('production')
            else wanted.push({ code: 'production', title: 'Подготовить производственные наряды', role: 'supply', stage: 'production' })
            for (const order of project.Production) {
              const deliver = `deliver:${order.id}`
              const send = `send:${order.id}`
              const transferred = order.ProductionMail.length > 0 || !!order.actualStartDate || order.status === 'completed'
              const materialsReady = order.materialMode === 'partner_materials' || !!order.materialsReceivedAt
              if (materialsReady || transferred) completed.add(deliver)
              if (transferred) completed.add(send)
              else if (materialsReady) wanted.push({ code: send, title: `Передать в производство: ${order.title || 'наряд'}`, role: 'supply', stage: 'production' })
              else wanted.push({ code: deliver, title: `Подтвердить доставку материалов: ${order.title || 'наряд'}`, role: 'supply', stage: 'procurement' })
            }
          }
        }
      }
    }

    const now = new Date()
    const managerId = project?.managerId ?? deal.managerId ?? actorId
    const desired = new Set(wanted.map(step => prefix + step.code))
    for (const task of prior) {
      if (desired.has(task.id) || task.status === 'done') continue
      const status = completed.has(task.id.slice(prefix.length)) ? 'done' : 'cancelled'
      if (task.status !== status) await tx.task.update({ where: { id: task.id }, data: { status, completedAt: status === 'done' ? now : null, updatedAt: now } })
    }

    for (const step of wanted) {
      const id = prefix + step.code
      const existing = prior.find(task => task.id === id)
      const projectStage = project?.ProjectStage.find(item => item.code === step.stage)
      const candidates = step.role ? await tx.user.findMany({
        where: { isActive: true, deletedAt: null, UserRole: { some: { Role: { code: step.role } } } },
        select: { id: true }, take: 2,
      }) : []
      const stageAssignee = projectStage?.assigneeId ? await tx.user.findFirst({
        where: { id: projectStage.assigneeId, isActive: true, deletedAt: null }, select: { id: true },
      }) : null
      const assigneeId = stageAssignee?.id ?? (candidates.length === 1 ? candidates[0].id : managerId)
      const dueDate = projectStage?.endDate ?? new Date(now.getTime() + (step.days ?? 1) * 86_400_000)
      if (!existing) await tx.task.create({ data: {
        id, title: step.title, dealId: deal.id, projectId: project?.id, contactId: deal.contactId,
        assigneeId, createdBy: deal.managerId ?? actorId, dueDate, updatedAt: now,
      } })
      else if (existing.status === 'cancelled' || existing.status === 'done' || existing.status === 'failed' || existing.deletedAt) {
        await tx.task.update({ where: { id }, data: {
          title: step.title, status: 'todo', assigneeId, dueDate, completedAt: null, deletedAt: null, updatedAt: now,
        } })
      }
    }

    const rows = await tx.task.findMany({ where: { id: { in: [...desired] }, deletedAt: null },
      include: { User_Task_assigneeIdToUser: { select: { id: true, name: true, email: true } } },
    })
    return wanted.flatMap(step => rows.filter(task => task.id === prefix + step.code))
  })
}

export async function syncDealWorkflowAfterChange(target: Target, actorId: string) {
  try { await syncDealWorkflow(target, actorId) }
  catch (error) { console.error('Failed to sync deal workflow', target, error) }
}

/** Ошибка бизнес-логики завершения шага воронки (например, задача устарела). */
export class DealWorkflowStepError extends ConflictError {}

/**
 * Завершение автоматической задачи этапа воронки.
 *
 * В одной транзакции: проверяем права на задачу, помечаем её выполненной
 * (с аудитом), переводим сделку на следующую стадию воронки и пишем
 * DealHistory. После этого вызывающий код запускает syncDealWorkflow — он
 * создаёт задачу уже для новой стадии.
 */
export async function completeDealWorkflowStep(
  taskId: string,
  actorId: string,
  authorize?: TaskAuthorization
): Promise<void> {
  const moved = await prisma.$transaction(async (tx) => {
    const snapshot = await tx.task.findUnique({ where: { id: taskId } })
    if (!snapshot || snapshot.deletedAt) throw new DealWorkflowStepError('Задача не найдена.')
    const step = dealTaskStep(taskId)
    if (!step || !isDealSalesStep(step)) throw new DealWorkflowStepError('Задача не относится к этапу воронки.')
    if (!snapshot.dealId) throw new DealWorkflowStepError('Задача не привязана к сделке.')

    // Блокируем сделку и задачу, чтобы двойной клик/параллельные запросы не
    // сдвинули стадию дважды. Порядок «сделка → задача» совпадает с syncDealWorkflow.
    await tx.$queryRaw`SELECT id FROM "Deal" WHERE id = ${snapshot.dealId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`
    const task = await tx.task.findUnique({ where: { id: taskId } })
    if (!task || task.deletedAt) throw new DealWorkflowStepError('Задача не найдена.')
    if (!task.dealId) throw new DealWorkflowStepError('Задача не привязана к сделке.')
    if (authorize) await authorize(task, tx as unknown as Prisma.TransactionClient)

    if (task.status === 'done') {
      throw new DealWorkflowStepError('Статус этой задачи определяется этапом сделки. Откройте карточку сделки, чтобы продолжить.')
    }
    if (!['todo', 'in_progress'].includes(task.status)) {
      throw new DealWorkflowStepError('Задачу нельзя завершить в текущем статусе.')
    }
    if (await tx.task.findFirst({ where: { parentTaskId: taskId }, select: { id: true } })) {
      throw new DealWorkflowStepError('У задачи уже есть преемник. Используйте новую задачу.')
    }

    const deal = await tx.deal.findFirst({
      where: { id: task.dealId, deletedAt: null },
      select: {
        id: true,
        title: true,
        managerId: true,
        stageId: true,
        pipelineId: true,
        DealStage: { select: { id: true, code: true, name: true } },
      },
    })
    if (!deal) throw new DealWorkflowStepError('Сделка не найдена.')

    const currentStageStep = dealSalesStepForStage(deal.DealStage.code)
    if (!currentStageStep || currentStageStep.code !== step) {
      throw new DealWorkflowStepError('Задача не соответствует текущему этапу сделки. Обновите карточку сделки.')
    }

    const stages = await tx.dealStage.findMany({
      where: { pipelineId: deal.pipelineId },
      select: { id: true, name: true, order: true, isLostStage: true, isWonStage: true },
    })
    const nextStage = nextDealStage(stages, deal.stageId)
    if (!nextStage) throw new DealWorkflowStepError('Следующий этап воронки не найден.')

    const now = new Date()
    const updatedTask = await tx.task.update({
      where: { id: taskId },
      data: { status: 'done', completedAt: now, updatedAt: now },
    })
    await auditTask(tx as unknown as Prisma.TransactionClient, actorId, 'edit', task, updatedTask)
    await tx.dealHistory.create({
      data: {
        id: randomUUID(),
        dealId: deal.id,
        fromStageId: deal.stageId,
        toStageId: nextStage.id,
        comment: `Выполнена задача: ${task.title}`,
        changedBy: actorId,
        changedAt: now,
      },
    })
    await tx.deal.update({
      where: { id: deal.id },
      data: {
        stageId: nextStage.id,
        updatedAt: now,
        ...(nextStage.isWonStage ? { actualCloseDate: now, closedAt: now } : {}),
      },
    })
    return {
      dealId: deal.id,
      dealTitle: deal.title,
      managerId: deal.managerId,
      fromName: deal.DealStage.name,
      toName: nextStage.name,
    }
  })

  if (moved?.managerId) {
    try {
      await notifyDealStageChange(moved.managerId, moved.dealTitle, moved.fromName, moved.toName, moved.dealId)
    } catch (error) {
      console.error('[completeDealWorkflowStep] notification failed:', error)
    }
  }
}
