import { toKopecks } from './money'

/**
 * FIN-C.4 classification shared by receivable reports and FIN-C.5.5.5B designer-bonus qualification:
 * - new client money: FinanceCashDocument kind='CLIENT_RECEIPT' linked to the Transaction;
 * - legacy client money: source='manual' AND paymentType != null;
 * - supplier_refund and every other unclassified income are NOT client receipts;
 * - client cash refunds reduce net client receipts via FinanceCashDocument kind='CLIENT_REFUND'.
 */
export type ClientReceiptCandidate = {
  id: string
  amount: unknown
  source: string | null
  paymentType: string | null
}

export function isClientReceiptTransaction(
  t: { source: string | null; paymentType: string | null },
  explicitReceiptTransactionIds: ReadonlySet<string>,
  id?: string,
): boolean {
  if (id && explicitReceiptTransactionIds.has(id)) return true
  return t.source === 'manual' && t.paymentType !== null
}

export async function loadClientReceiptClassification(tx: any, projectId: string) {
  const incomes = await tx.transaction.findMany({
    where: { projectId, type: 'income', status: 'confirmed', deletedAt: null },
    select: { id: true, amount: true, source: true, paymentType: true },
  }) as ClientReceiptCandidate[]
  const documents = incomes.length
    ? await tx.financeCashDocument.findMany({ where: { transactionId: { in: incomes.map(t => t.id) }, kind: 'CLIENT_RECEIPT' }, select: { transactionId: true } })
    : []
  const explicit = new Set<string>(documents.map((d: { transactionId: string }) => d.transactionId))
  const receiptTransactions = incomes.filter(t => isClientReceiptTransaction(t, explicit, t.id))
  const grossClientReceiptsKopecks = receiptTransactions.reduce((sum, t) => sum + toKopecks(t.amount), 0n)
  const refunds = await tx.financeCashDocument.aggregate({ where: { projectId, kind: 'CLIENT_REFUND' }, _sum: { amountKopecks: true } })
  const clientRefundsKopecks = BigInt(refunds._sum.amountKopecks ?? 0n)
  return {
    incomes,
    receiptTransactions,
    explicitClientReceiptTransactionIds: explicit,
    grossClientReceiptsKopecks,
    clientRefundsKopecks,
    netClientReceiptsKopecks: grossClientReceiptsKopecks - clientRefundsKopecks,
  }
}
