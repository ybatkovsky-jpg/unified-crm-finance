import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { getOrderKickoff } from './order-kickoff'
import { dealTaskStep, dealWorkflowPrefix } from '@/lib/deal-workflow'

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
        const sales: Step[] = [
          { code: 'call', title: 'Позвонить клиенту' },
          { code: 'meeting', title: 'Договориться о встрече' },
          { code: 'present', title: 'Провести презентацию' },
          { code: 'approval', title: 'Получить согласование предложения' },
          { code: 'contract', title: 'Подготовить договор' },
        ]
        const start = ({ qualified: 1, meeting: 2, proposal: 2, negotiation: 3, contract: 4 } as Record<string, number>)[stage] ?? 0
        sales.slice(0, start).forEach(step => completed.add(step.code))
        const next = sales.slice(start).find(step => !done(step.code))
        if (next) wanted.push(next)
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
