/** FIN-B.1 pure moving-average helpers. Quantity is integer micros; value is integer kopecks. */
export const QUANTITY_MICROS_PER_UNIT = 1_000_000n

function nonNegative(value: bigint, label: string) {
  if (value < 0n) throw new Error(`${label} must be non-negative`)
}
function checkRange(value: bigint, label: string) {
  if (value < 0n || value > 9223372036854775807n) throw new Error(`${label} is outside PostgreSQL BIGINT range`)
}

/** round-half-up(V0 * issue / Q0), except full depletion takes all residual value. */
export function calculateIssueValueKopecks(quantityMicros: bigint, valueKopecks: bigint, issueMicros: bigint): bigint {
  nonNegative(quantityMicros, 'quantityMicros'); nonNegative(valueKopecks, 'valueKopecks'); nonNegative(issueMicros, 'issueMicros')
  if (issueMicros <= 0n) throw new Error('issue quantity must be positive')
  if (quantityMicros <= 0n || issueMicros > quantityMicros) throw new Error('issue quantity exceeds available quantity')
  if (issueMicros === quantityMicros) return valueKopecks
  const cost = (valueKopecks * issueMicros + quantityMicros / 2n) / quantityMicros
  checkRange(cost, 'issue cost')
  return cost
}

export function applyInventoryReceipt(input: { quantityMicros: bigint; valueKopecks: bigint; receiptMicros: bigint; receiptValueKopecks: bigint }) {
  const { quantityMicros, valueKopecks, receiptMicros, receiptValueKopecks } = input
  nonNegative(quantityMicros, 'quantityMicros'); nonNegative(valueKopecks, 'valueKopecks')
  if (receiptMicros <= 0n) throw new Error('receipt quantity must be positive')
  nonNegative(receiptValueKopecks, 'receiptValueKopecks')
  const nextQuantityMicros = quantityMicros + receiptMicros, nextValueKopecks = valueKopecks + receiptValueKopecks
  checkRange(nextQuantityMicros, 'next quantity'); checkRange(nextValueKopecks, 'next value')
  if (nextQuantityMicros === 0n) throw new Error('receipt quantity overflow')
  return { quantityMicros: nextQuantityMicros, valueKopecks: nextValueKopecks }
}

export function applyInventoryIssue(input: { quantityMicros: bigint; valueKopecks: bigint; issueMicros: bigint }) {
  const issueValueKopecks = calculateIssueValueKopecks(input.quantityMicros, input.valueKopecks, input.issueMicros)
  const quantityMicros = input.quantityMicros - input.issueMicros, valueKopecks = input.valueKopecks - issueValueKopecks
  nonNegative(quantityMicros, 'next quantity'); nonNegative(valueKopecks, 'next value')
  if (quantityMicros === 0n && valueKopecks !== 0n) throw new Error('zero quantity must have zero value')
  if (quantityMicros > 0n && valueKopecks === 0n && input.valueKopecks > 0n) throw new Error('non-zero stock cannot lose all value before depletion')
  return { quantityMicros, valueKopecks, issueValueKopecks }
}
