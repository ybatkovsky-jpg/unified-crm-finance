import { prisma } from './prisma'
import { toKopecks } from '@/lib/finance/money'
import { projectReceivablePosition } from '@/lib/finance/project-receivable-position'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

/** Read-only FIN-C.4 project position. managerId scopes the project in the DB predicate. */
export class ReceivablePositionRepository {
  async getProjectPosition(projectId: string, managerId?: string) {
    const project = await prisma.project.findFirst({
      where: { id: projectId, deletedAt: null, ...(managerId ? { managerId } : {}) },
      select: {
        id: true, name: true, externalNumber: true, currency: true, contractAmount: true,
        financeRevenueRecognitions: { select: { amountKopecks: true, entryType: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        Transaction: { where: { type: 'income', status: 'confirmed', deletedAt: null }, select: { amount: true, paymentType: true, source: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] },
        ProjectPayment: { select: { id: true, paymentType: true, status: true, plannedAmount: true, receivedAmount: true, dueDate: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    })
    if (!project) return null
    if (project.currency !== 'RUB') throw new Error('Receivable position supports only RUB')
    const now = new Date(), businessDate = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)
    // Only explicit client-stage receipts (recordPayment writes both source=manual and paymentType)
    // count as client cash. Other confirmed project income is exposed separately as an anomaly.
    const clientReceipts = project.Transaction.filter(t => t.source === 'manual' && t.paymentType !== null)
    const unclassifiedIncomeKopecks = project.Transaction.filter(t => !(t.source === 'manual' && t.paymentType !== null)).reduce((sum, t) => sum + toKopecks(t.amount), 0n)
    const raw = projectReceivablePosition({
      contractKopecks: toKopecks(project.contractAmount ?? 0),
      revenues: project.financeRevenueRecognitions.map(r => ({ amountKopecks: r.amountKopecks, entryType: r.entryType })),
      receipts: clientReceipts.map(t => ({ amountKopecks: toKopecks(t.amount) })),
      unclassifiedIncomeKopecks,
      stages: project.ProjectPayment.map(s => ({ id: s.id, paymentType: s.paymentType, status: s.status, plannedKopecks: toKopecks(s.plannedAmount), receivedKopecks: toKopecks(s.receivedAmount), dueDate: s.dueDate })),
      asOf: now,
    })
    return {
      projectId: project.id, projectName: project.name, externalNumber: project.externalNumber, currency: project.currency, positionDate: businessDate, positionKind: 'CURRENT' as const,
      contractKopecks: raw.contractKopecks.toString(), recognizedRevenueKopecks: raw.recognizedRevenueKopecks.toString(), receivedKopecks: raw.receivedKopecks.toString(),
      contractRemainderKopecks: raw.contractRemainderKopecks.toString(), receivableKopecks: raw.receivableKopecks.toString(), clientAdvanceKopecks: raw.clientAdvanceKopecks.toString(),
      overpaymentKopecks: raw.overpaymentKopecks.toString(), contractualOverdueKopecks: raw.contractualOverdueKopecks.toString(), dueTodayKopecks: raw.dueTodayKopecks.toString(),
      earnedOverdueKopecks: raw.earnedOverdueKopecks, futureScheduledKopecks: raw.futureScheduledKopecks.toString(), unclassifiedIncomeKopecks: raw.unclassifiedIncomeKopecks.toString(),
      undatedOutstandingKopecks: raw.undatedOutstandingKopecks.toString(), schedulePlannedKopecks: raw.schedulePlannedKopecks.toString(), anomalies: raw.anomalies,
      schedule: raw.schedule.map(s => ({ ...s, plannedKopecks: s.plannedKopecks.toString(), receivedKopecks: s.receivedKopecks.toString(), outstandingKopecks: s.outstandingKopecks.toString() })),
    }
  }
}
export const receivablePositions = new ReceivablePositionRepository()
