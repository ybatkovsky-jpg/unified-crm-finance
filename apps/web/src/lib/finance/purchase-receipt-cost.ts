/** FIN-B.2 cumulative allocation of confirmed document value to sequential partial receipts. */
export function allocateDocumentReceiptValue(input: {
  documentValueKopecks: bigint
  documentQuantityMicros: bigint
  previousReceivedMicros: bigint
  receiptQuantityMicros: bigint
}): bigint {
  const { documentValueKopecks, documentQuantityMicros, previousReceivedMicros, receiptQuantityMicros } = input
  if (documentValueKopecks < 0n) throw new Error('document value must be non-negative')
  if (documentQuantityMicros <= 0n || previousReceivedMicros < 0n || receiptQuantityMicros <= 0n) throw new Error('invalid quantities')
  const cumulative = previousReceivedMicros + receiptQuantityMicros
  if (cumulative > documentQuantityMicros) throw new Error('receipt exceeds document quantity')
  const roundedCumulative = (q: bigint) => (documentValueKopecks * q + documentQuantityMicros / 2n) / documentQuantityMicros
  return roundedCumulative(cumulative) - roundedCumulative(previousReceivedMicros)
}
