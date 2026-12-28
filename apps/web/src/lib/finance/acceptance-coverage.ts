export type CoverageAct = {
  id: string
  status: string
  signedAt: Date | null
}

export type CoverageObligation = {
  id: string
  amountKopecks: bigint
}

export type CoverageAllocation = {
  id: string
  acceptanceActId: string
  obligationId: string
  amountKopecks: bigint
  recognizedKopecks: bigint
}

export function evaluateAcceptanceCoverage(input: {
  contractKopecks: bigint
  acts: CoverageAct[]
  obligations: CoverageObligation[]
  allocations: CoverageAllocation[]
  financialMode: boolean
}): boolean {
  const {
    contractKopecks,
    acts,
    obligations,
    allocations,
    financialMode
  } = input

  if (contractKopecks <= 0n) return false
  if (acts.length === 0) return false

  if (acts.some(a =>
    a.status !== 'signed' || !a.signedAt
  )) return false

  // Compatibility for existing unallocated orders.
  if (!financialMode) {
    return acts.length === 1 &&
      obligations.length === 0 &&
      allocations.length === 0
  }

  if (obligations.length === 0) return false

  const total = obligations.reduce(
    (sum, o) => sum + o.amountKopecks,
    0n
  )

  if (total !== contractKopecks) return false

  const actIds = new Set(acts.map(a => a.id))
  const obligationIds =
    new Set(obligations.map(o => o.id))

  const covered = new Map<string, bigint>()
  const allocatedActs = new Set<string>()

  for (const a of allocations) {
    if (
      !actIds.has(a.acceptanceActId) ||
      !obligationIds.has(a.obligationId) ||
      a.amountKopecks <= 0n ||
      a.recognizedKopecks !== a.amountKopecks
    ) return false

    allocatedActs.add(a.acceptanceActId)

    covered.set(
      a.obligationId,
      (covered.get(a.obligationId) ?? 0n) +
        a.recognizedKopecks
    )
  }

  if (allocatedActs.size !== acts.length) {
    return false
  }

  return obligations.every(o =>
    o.amountKopecks > 0n &&
    covered.get(o.id) === o.amountKopecks
  )
}
