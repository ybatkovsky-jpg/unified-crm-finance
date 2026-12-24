/** FIN-B.4 original-lot cost allocation. Quantity is micro-units, value is integer kopecks. */
const MAX_BIGINT = 9223372036854775807n
type Lot = { sourceIssueMovementId: string; remainingQuantityMicros: bigint; remainingValueKopecks: bigint }
export type WorkshopWipOutflowSlice = Lot & { quantityMicros: bigint; valueKopecks: bigint }

function nonNegative(value: bigint, label: string) {
  if (value < 0n) throw new Error(`${label} must be non-negative`)
  if (value > MAX_BIGINT) throw new Error(`${label} is outside PostgreSQL BIGINT range`)
}

/** round-half-up(remainingV * q / remainingQ); full depletion takes all residual value. */
export function calculateWorkshopWipOutflowValue(remainingQuantityMicros: bigint, remainingValueKopecks: bigint, outflowQuantityMicros: bigint) {
  nonNegative(remainingValueKopecks, 'remainingValueKopecks')
  nonNegative(remainingQuantityMicros, 'remainingQuantityMicros')
  if (outflowQuantityMicros <= 0n) throw new Error('outflow quantity must be positive')
  if (remainingQuantityMicros <= 0n || outflowQuantityMicros > remainingQuantityMicros) throw new Error('outflow quantity exceeds available lot quantity')
  if (outflowQuantityMicros === remainingQuantityMicros) return remainingValueKopecks
  const value = (remainingValueKopecks * outflowQuantityMicros + remainingQuantityMicros / 2n) / remainingQuantityMicros
  nonNegative(value, 'outflow value')
  return value
}

/**
 * Allocate a WIP outflow across source lots in the supplied FIFO order (caller must order lots
 * deterministically by issue createdAt/id). One slice per touched lot preserves original cost.
 */
export function allocateWorkshopWipFifo(lots: readonly Lot[], quantityMicros: bigint) {
  if (quantityMicros <= 0n) throw new Error('outflow quantity must be positive')
  const seen = new Set<string>()
  for (const lot of lots) {
    if (seen.has(lot.sourceIssueMovementId)) throw new Error('duplicate source lot')
    seen.add(lot.sourceIssueMovementId)
    nonNegative(lot.remainingQuantityMicros, 'lot quantity')
    nonNegative(lot.remainingValueKopecks, 'lot value')
    if (lot.remainingQuantityMicros === 0n && lot.remainingValueKopecks !== 0n) throw new Error('zero lot quantity must have zero value')
  }
  let need = quantityMicros
  const slices: WorkshopWipOutflowSlice[] = []
  let totalValueKopecks = 0n
  for (const lot of lots) {
    if (need === 0n) break
    const take = need < lot.remainingQuantityMicros ? need : lot.remainingQuantityMicros
    if (take === 0n) continue
    const valueKopecks = calculateWorkshopWipOutflowValue(lot.remainingQuantityMicros, lot.remainingValueKopecks, take)
    slices.push({ ...lot, quantityMicros: take, valueKopecks })
    totalValueKopecks += valueKopecks
    need -= take
  }
  if (need !== 0n) throw new Error('outflow quantity exceeds total available WIP quantity')
  nonNegative(totalValueKopecks, 'total outflow value')
  return { slices, totalValueKopecks }
}
