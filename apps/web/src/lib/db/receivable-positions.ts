import { prisma } from './prisma'
import { toKopecks } from '@/lib/finance/money'
import { projectReceivablePosition } from '@/lib/finance/project-receivable-position'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

/** Read-only FIN-C.4 project position. managerId scopes the project in the DB predicate. */
export class ReceivablePositionRepository {
  async getProjectPosition(projectId: string, managerId?: string) {
    // FIN-C.5.5.3 R02: one REPEATABLE READ snapshot for every query of the report so a concurrent
    // receipt/refund/offset can never make receipts, refunds and movements come from different states.
    return prisma.$transaction(async tx => {
      const project = await tx.project.findFirst({
        where: { id: projectId, deletedAt: null, ...(managerId ? { managerId } : {}) },
        select: {
          id: true, name: true, externalNumber: true, currency: true, contractAmount: true,
          financeRevenueRecognitions: { select: { amountKopecks: true, entryType: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
          Transaction: { where: { type: 'income', status: 'confirmed', deletedAt: null }, select: { id: true, amount: true, paymentType: true, source: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] },
          ProjectPayment: { select: { id: true, paymentType: true, status: true, plannedAmount: true, receivedAmount: true, dueDate: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        },
      })
      if (!project) return null
      if (project.currency !== 'RUB') throw new Error('Receivable position supports only RUB')
      const now = new Date(), businessDate = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)
      // C5.3: explicit CLIENT_RECEIPT documents identify new client cash; legacy manual+paymentType
      // remains read-compatible without reclassification. Other income stays an anomaly.
      const documents = await tx.financeCashDocument.findMany({ where: { transactionId: { in: project.Transaction.map(t => t.id) }, kind: 'CLIENT_RECEIPT' }, select: { transactionId: true } })
      const offsetRows = await tx.financeCreditMovement.groupBy({ by: ['targetPaymentId'], where: { targetPaymentId: { in: project.ProjectPayment.map(s => s.id) }, targetType: 'PAYMENT_STAGE', kind: 'OFFSET' }, _sum: { amountKopecks: true } })
      const offsets = new Map(offsetRows.map(r => [r.targetPaymentId, r._sum.amountKopecks ?? 0n]))
      const explicit = new Set(documents.map(d => d.transactionId))
      const isClientReceipt = (t: (typeof project.Transaction)[number]) => explicit.has(t.id) || (t.source === 'manual' && t.paymentType !== null)
      const clientReceipts = project.Transaction.filter(isClientReceipt)
      const unclassifiedIncomeKopecks = project.Transaction.filter(t => !isClientReceipt(t)).reduce((sum, t) => sum + toKopecks(t.amount), 0n)
      // D12/D13: confirmed legacy receipts stay in gross client cash; typed CLIENT_REFUND documents reduce net cash.
      const refundDocuments = await tx.financeCashDocument.findMany({ where: { projectId, kind: 'CLIENT_REFUND' }, select: { amountKopecks: true } })
      const clientRefundsKopecks = refundDocuments.reduce((sum, d) => sum + d.amountKopecks, 0n)
      const grossClientReceiptsKopecks = clientReceipts.reduce((sum, t) => sum + toKopecks(t.amount), 0n)
      const netClientReceiptsKopecks = grossClientReceiptsKopecks - clientRefundsKopecks
      const raw = projectReceivablePosition({
        contractKopecks: toKopecks(project.contractAmount ?? 0),
        revenues: project.financeRevenueRecognitions.map(r => ({ amountKopecks: r.amountKopecks, entryType: r.entryType })),
        receipts: [{ amountKopecks: netClientReceiptsKopecks }],
        unclassifiedIncomeKopecks,
        stages: project.ProjectPayment.map(s => ({ id: s.id, paymentType: s.paymentType, status: s.status, plannedKopecks: toKopecks(s.plannedAmount), receivedKopecks: toKopecks(s.receivedAmount), offsetKopecks: offsets.get(s.id) ?? 0n, dueDate: s.dueDate })),
        asOf: now,
      })
      if (netClientReceiptsKopecks < 0n) raw.anomalies.push('CLIENT_REFUNDS_EXCEED_RECEIPTS')
      return {
        projectId: project.id, projectName: project.name, externalNumber: project.externalNumber, currency: project.currency, positionDate: businessDate, positionKind: 'CURRENT' as const,
        contractKopecks: raw.contractKopecks.toString(), recognizedRevenueKopecks: raw.recognizedRevenueKopecks.toString(), receivedKopecks: raw.receivedKopecks.toString(),
        grossClientReceiptsKopecks: grossClientReceiptsKopecks.toString(), clientRefundsKopecks: clientRefundsKopecks.toString(), netClientReceiptsKopecks: netClientReceiptsKopecks.toString(),
        contractRemainderKopecks: raw.contractRemainderKopecks.toString(), receivableKopecks: raw.receivableKopecks.toString(), clientAdvanceKopecks: raw.clientAdvanceKopecks.toString(),
        overpaymentKopecks: raw.overpaymentKopecks.toString(), contractualOverdueKopecks: raw.contractualOverdueKopecks.toString(), dueTodayKopecks: raw.dueTodayKopecks.toString(),
        earnedOverdueKopecks: raw.earnedOverdueKopecks, futureScheduledKopecks: raw.futureScheduledKopecks.toString(), unclassifiedIncomeKopecks: raw.unclassifiedIncomeKopecks.toString(),
        undatedOutstandingKopecks: raw.undatedOutstandingKopecks.toString(), schedulePlannedKopecks: raw.schedulePlannedKopecks.toString(), anomalies: raw.anomalies,
        schedule: raw.schedule.map(s => ({ ...s, plannedKopecks: s.plannedKopecks.toString(), receivedKopecks: s.receivedKopecks.toString(), offsetKopecks: s.offsetKopecks.toString(), outstandingKopecks: s.outstandingKopecks.toString() })),
      }
    }, { isolationLevel: 'RepeatableRead', timeout: 15000 })
  }
}
export const receivablePositions = new ReceivablePositionRepository()
