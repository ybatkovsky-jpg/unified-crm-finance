import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { projectFinancialResult } from '@/lib/finance/project-financial-result'

/** New v2 projection only; legacy reports are not switched by this endpoint. */
export async function getProjectFinancialResult(projectId: string, tx: Prisma.TransactionClient = prisma as unknown as Prisma.TransactionClient) {
  const db = tx as Prisma.TransactionClient
  const project = await db.project.findFirst({ where: { id: projectId, deletedAt: null }, select: { id: true, currency: true } })
  if (!project) return null
  const [revenues, costs] = await Promise.all([
    db.revenueRecognition.findMany({ where: { projectId }, select: { amountKopecks: true } }),
    db.costRecognition.findMany({ where: { projectId }, select: { location: true, amountKopecks: true } }),
  ])
  const result = projectFinancialResult({
    revenueAmounts: revenues.map(r => r.amountKopecks),
    costs,
  })
  return {
    projectId, currency: project.currency,
    recognizedRevenueKopecks: result.recognizedRevenueKopecks.toString(),
    recognizedCostKopecks: result.recognizedCostKopecks.toString(),
    grossProfitKopecks: result.grossProfitKopecks.toString(),
    wipKopecks: result.wipKopecks.toString(),
    grossMarginBasisPoints: result.grossMarginBasisPoints?.toString() ?? null,
  }
}
