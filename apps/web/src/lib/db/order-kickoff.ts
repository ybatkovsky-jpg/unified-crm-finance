import type {Prisma} from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError } from './errors'

export async function getOrderKickoff(projectId: string, db: Pick<Prisma.TransactionClient, 'project' | 'contract'> = prisma as unknown as Prisma.TransactionClient) {
  const project = await db.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: {
      contractId: true, contractAmount: true,
      ProjectPayment: {
        where: { paymentType: 'prepayment' },
        select: { plannedAmount: true, receivedAmount: true },
      },
    },
  })
  if (!project) throw new NotFoundError('Заказ не найден.')
  const contract = project.contractId ? await db.contract.findFirst({
    where: { id: project.contractId, deletedAt: null },
    select: { status: true, signedAt: true },
  }) : null
  const signed = contract?.status === 'signed' || (contract?.status === 'active' && !!contract.signedAt)
  const kopecks = (amount: unknown) => Math.round(Number(amount ?? 0) * 100)
  const planned = project.ProjectPayment.length
    ? project.ProjectPayment.reduce((sum, stage) => sum + kopecks(stage.plannedAmount), 0)
    : Math.round(kopecks(project.contractAmount) * 7 / 10)
  const received = project.ProjectPayment.reduce((sum, stage) => sum + kopecks(stage.receivedAmount), 0)
  const prepaymentDue = Math.max(0, planned - received) / 100
  return { signed, prepaymentDue, ready: signed && prepaymentDue === 0 }
}

export async function requireOrderKickoff(projectId: string, db?: Pick<Prisma.TransactionClient,'project'|'contract'>) {
  const state = await getOrderKickoff(projectId,db)
  if (!state.signed) throw new ConflictError('Сначала отметьте договор подписанным.')
  if (state.prepaymentDue > 0) throw new ConflictError('Сначала зафиксируйте предоплату клиента.')
}
