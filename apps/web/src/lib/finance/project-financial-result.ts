export type FinancialResult = {
  recognizedRevenueKopecks: bigint
  recognizedCostKopecks: bigint
  grossProfitKopecks: bigint
  wipKopecks: bigint
  grossMarginBasisPoints: bigint | null
}

/** Canonical ledger projection: signed revenue rows, COGS cost rows, and separate WIP balance. */
export function projectFinancialResult(input: {
  revenueAmounts: bigint[]
  costs: Array<{ location: string; amountKopecks: bigint }>
}): FinancialResult {
  const recognizedRevenueKopecks = input.revenueAmounts.reduce((sum, amount) => sum + amount, 0n)
  let recognizedCostKopecks = 0n
  let wipKopecks = 0n
  for (const cost of input.costs) {
    if (cost.location === 'COGS') recognizedCostKopecks += cost.amountKopecks
    else if (cost.location === 'WIP') wipKopecks += cost.amountKopecks
  }
  const grossProfitKopecks = recognizedRevenueKopecks - recognizedCostKopecks
  return {
    recognizedRevenueKopecks,
    recognizedCostKopecks,
    grossProfitKopecks,
    wipKopecks,
    grossMarginBasisPoints: recognizedRevenueKopecks > 0n
      ? (grossProfitKopecks * 10000n) / recognizedRevenueKopecks
      : null,
  }
}
