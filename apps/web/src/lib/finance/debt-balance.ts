import { toKopecks, sumKopecks } from './money'

export const positiveBalance = (amount: bigint) => amount > 0n ? amount : 0n

export function nonNegativeKopecks(value: unknown): bigint {
  const cents = toKopecks(value)
  if (cents < 0n) throw new Error('Invalid negative debt source amount')
  return cents
}

export function receivableBalance(contractAmount: unknown, receipts: readonly { amount: unknown }[]) {
  const contract = nonNegativeKopecks(contractAmount ?? 0)
  const received = sumKopecks(receipts, row => nonNegativeKopecks(row.amount))
  return { contract, received, outstanding: positiveBalance(contract - received), overpayment: positiveBalance(received - contract) }
}

/** Only confirmed, non-deleted expense rows linked by invoiceId are passed by callers.
 * paidAt is evidence of a declared state, not an additional payment. Inconsistent
 * legacy markers are already blockers in financial-preflight; expose them explicitly.
 */
export function supplierBalance(invoice: { totalAmount: unknown; status?: string; paidAt?: Date | null; Transaction: readonly { amount: unknown }[] }) {
  const total = nonNegativeKopecks(invoice.totalAmount)
  const paid = sumKopecks(invoice.Transaction, row => nonNegativeKopecks(row.amount))
  const outstanding = invoice.status === 'cancelled' ? 0n : positiveBalance(total - paid)
  return { total, paid, outstanding, paymentMarkerMismatch: invoice.status !== 'cancelled' && ((!!invoice.paidAt || invoice.status === 'paid') && paid !== total || total > 0n && paid === total && !invoice.paidAt || paid > total) }
}
