import { prisma } from './prisma'

/** Project-scoped read model for performer liabilities and their append-only settlement ledger. */
export async function listPerformerLiabilities(projectId: string) {
  const rows = await prisma.performerLiability.findMany({
    where: { costEvent: { projectId } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, costEventId: true, performerId: true, amountKopecks: true, outstandingKopecks: true,
      status: true, createdAt: true, updatedAt: true,
      costEvent: { select: { id: true, costClass: true, sourceType: true, sourceId: true, occurredAt: true, businessDate: true } },
      ledgerRows: { orderBy: [{ createdAt: 'asc' }, { kind: 'asc' }, { id: 'asc' }], select: { id: true, kind: true, amountKopecks: true, payoutEventId: true, businessDate: true, periodKey: true, idempotencyKey: true, createdAt: true } },
    },
  })
  return rows.map(row => ({
    ...row,
    amountKopecks: row.amountKopecks.toString(),
    outstandingKopecks: row.outstandingKopecks.toString(),
    ledgerRows: row.ledgerRows.map(line => ({ ...line, amountKopecks: line.amountKopecks.toString() })),
  }))
}
