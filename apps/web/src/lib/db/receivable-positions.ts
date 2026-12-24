import { prisma } from './prisma'
import { toKopecks } from '@/lib/finance/money'
import { projectReceivablePosition } from '@/lib/finance/project-receivable-position'

/** Read-only FIN-C.4 project position. managerId scopes the project in the DB predicate. */
export class ReceivablePositionRepository {
  async getProjectPosition(projectId: string, managerId?: string, asOf = new Date()) {
    const project = await prisma.project.findFirst({
      where: { id: projectId, deletedAt: null, ...(managerId ? { managerId } : {}) },
      select: {
        id: true, name: true, externalNumber: true, currency: true, contractAmount: true,
        financeRevenueRecognitions: { select: { amountKopecks: true, entryType: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        Transaction: { where: { type: 'income', status: 'confirmed', deletedAt: null }, select: { amount: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] },
        ProjectPayment: { select: { id: true, paymentType: true, status: true, plannedAmount: true, receivedAmount: true, dueDate: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    })
    if (!project) return null
    if (project.currency !== 'RUB') throw new Error('Receivable position supports only RUB')
    const raw = projectReceivablePosition({
      contractKopecks: toKopecks(project.contractAmount ?? 0),
      revenues: project.financeRevenueRecognitions.map(r => ({ amountKopecks: r.amountKopecks, entryType: r.entryType })),
      receipts: project.Transaction.map(t => ({ amountKopecks: toKopecks(t.amount) })),
      stages: project.ProjectPayment.map(s => ({ id: s.id, paymentType: s.paymentType, status: s.status, plannedKopecks: toKopecks(s.plannedAmount), receivedKopecks: toKopecks(s.receivedAmount), dueDate: s.dueDate })),
      asOf,
    })
    return {
      projectId: project.id, projectName: project.name, externalNumber: project.externalNumber, currency: project.currency, asOf: asOf.toISOString(),
      contractKopecks: raw.contractKopecks.toString(), recognizedRevenueKopecks: raw.recognizedRevenueKopecks.toString(), receivedKopecks: raw.receivedKopecks.toString(),
      contractRemainderKopecks: raw.contractRemainderKopecks.toString(), receivableKopecks: raw.receivableKopecks.toString(), clientAdvanceKopecks: raw.clientAdvanceKopecks.toString(),
      overpaymentKopecks: raw.overpaymentKopecks.toString(), overdueKopecks: raw.overdueKopecks.toString(), futureScheduledKopecks: raw.futureScheduledKopecks.toString(),
      undatedOutstandingKopecks: raw.undatedOutstandingKopecks.toString(), schedulePlannedKopecks: raw.schedulePlannedKopecks.toString(), anomalies: raw.anomalies,
      schedule: raw.schedule.map(s => ({ ...s, plannedKopecks: s.plannedKopecks.toString(), receivedKopecks: s.receivedKopecks.toString(), outstandingKopecks: s.outstandingKopecks.toString() })),
    }
  }
}
export const receivablePositions = new ReceivablePositionRepository()
