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
        select: { id: true, plannedAmount: true, receivedAmount: true },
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
  // FIN-C.5.5.5B: actual coverage of prepayment is received cash + net applied credit (OFFSET - RELEASE).
  const prepaymentIds = project.ProjectPayment.map((s: any) => s.id).filter((id: any): id is string => typeof id === 'string')
  const netByStage = new Map<string, bigint>()
  const creditMovements = (db as any).financeCreditMovement
  if (prepaymentIds.length && creditMovements?.groupBy) {
    const rows = await creditMovements.groupBy({
      by: ['targetPaymentId', 'kind'],
      where: { targetPaymentId: { in: prepaymentIds }, targetType: 'PAYMENT_STAGE', kind: { in: ['OFFSET', 'RELEASE'] } },
      _sum: { amountKopecks: true },
    })
    for (const row of rows as Array<{ targetPaymentId: string | null; kind: string; _sum: { amountKopecks: bigint | null } }>) {
      if (!row.targetPaymentId) continue
      const amount = BigInt(row._sum.amountKopecks ?? 0n)
      netByStage.set(row.targetPaymentId, (netByStage.get(row.targetPaymentId) ?? 0n) + (row.kind === 'RELEASE' ? -amount : amount))
    }
  }
  const received = project.ProjectPayment.reduce((sum, stage: any) => sum + kopecks(stage.receivedAmount) + Number(netByStage.get(stage.id) ?? 0n), 0)
  const prepaymentDue = Math.max(0, planned - received) / 100
  return { signed, prepaymentDue, ready: signed && prepaymentDue === 0 }
}

export async function requireOrderKickoff(projectId: string, db?: Pick<Prisma.TransactionClient,'project'|'contract'>) {
  const state = await getOrderKickoff(projectId,db)
  if (!state.signed) throw new ConflictError('Сначала отметьте договор подписанным.')
  if (state.prepaymentDue > 0) throw new ConflictError('Сначала зафиксируйте предоплату клиента.')
}
