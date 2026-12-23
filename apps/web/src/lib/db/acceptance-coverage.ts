import type { Prisma } from '@prisma/client'
import {
  evaluateAcceptanceCoverage
} from '@/lib/finance/acceptance-coverage'

export async function hasFullAcceptanceCoverage(
  tx: Prisma.TransactionClient,
  projectId: string
): Promise<boolean> {
  const project = await tx.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: {
      contractId: true,
      contractAmount: true,
      currency: true,
      AcceptanceAct: {
        select: {
          id: true,
          status: true,
          signedAt: true
        }
      }
    }
  })

  if (!project || project.currency !== 'RUB') {
    return false
  }

  const amount = String(project.contractAmount ?? 0)

  if (!/^\d+(\.\d{1,2})?$/.test(amount)) {
    return false
  }

  const [whole, fraction = ''] = amount.split('.')

  const contractKopecks =
    BigInt(whole) * 100n +
    BigInt(fraction.padEnd(2, '0'))

  const obligations =
    await tx.contractObligation.findMany({
      where: { projectId },
      select: {
        id: true,
        contractId: true,
        currency: true,
        amountKopecks: true
      }
    })

  if (obligations.some(o =>
    o.contractId !== project.contractId ||
    o.currency !== 'RUB'
  )) return false

  const allocations =
    await tx.acceptanceAllocation.findMany({
      where: {
        acceptanceAct: { projectId }
      },
      select: {
        id: true,
        acceptanceActId: true,
        obligationId: true,
        amountKopecks: true,
        revenueRecognitions: {
          select: { amountKopecks: true }
        }
      }
    })

  return evaluateAcceptanceCoverage({
    contractKopecks,
    acts: project.AcceptanceAct,
    obligations,
    financialMode:
      obligations.length > 0 ||
      allocations.length > 0 ||
      project.AcceptanceAct.length > 1,

    allocations: allocations.map(a => ({
      id: a.id,
      acceptanceActId: a.acceptanceActId,
      obligationId: a.obligationId,
      amountKopecks: a.amountKopecks,
      recognizedKopecks:
        a.revenueRecognitions.reduce(
          (sum, r) => sum + r.amountKopecks,
          0n
        )
    }))
  })
}
