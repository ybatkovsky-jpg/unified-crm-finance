/** FIN-C.6.2 read-only reconciliation core. Pure integer-kopeck arithmetic and stable findings contract. */
export type ReconciliationStatusCode = 'INV-01'|'INV-02'|'INV-03'|'INV-04'|'INV-05'|'INV-06'|'INV-07'|'INV-08'|'INV-09'|'INV-10'|string
export type ReconciliationStatus = 'PASS'|'VIOLATION'|'HISTORICAL_LIMITATION'|'INSUFFICIENT_DATA'|'NOT_APPLICABLE'
export type ReconciliationSeverity = 'CRITICAL'|'HIGH'|'MEDIUM'|'INFO'
export type RemediationMode = 'NO_ACTION'|'DIAGNOSE_ONLY'|'FIN_D_CORRECTION'|'FIN_E_OPENING'|'MANUAL_REVIEW'|'OUT_OF_SCOPE_LEGACY_VIEW'

export type RegistryRef = { registry: string; id: string; role: string }
export type ReconciliationFinding = {
  code: ReconciliationStatusCode
  status: ReconciliationStatus
  severity: ReconciliationSeverity
  projectId?: string
  projectName?: string
  period?: string | null
  expectedKopecks: string | null
  actualKopecks: string | null
  differenceKopecks: string | null
  expectedQuantityMicros: string | null
  actualQuantityMicros: string | null
  differenceQuantityMicros: string | null
  integrityUnverified: boolean
  receiptIntegrity?: {
    boundaryAt: string
    openingKopecks: string
    verifiedNetDeltaKopecks: string
    verifiedFromStart: boolean
  }
  registryRefs: RegistryRef[]
  registryRefsTruncated: boolean
  reason?: { code: string; text: string }
  remediation: { mode: RemediationMode; text: string }
  limitations?: string[]
}

export type ReconciliationResult = {
  schemaVersion: 1
  asOf: string
  period: string | null
  snapshot: { isolation: 'RepeatableRead'; readOnly: true; queriedAt: string }
  scope: { kind: 'COMPANY'|'PROJECT'; id?: string }
  summary: { pass: number; violation: number; historicalLimitation: number; insufficientData: number; notApplicable: number }
  totalSummary: { pass: number; violation: number; historicalLimitation: number; insufficientData: number; notApplicable: number }
  pagination: { limit: number; offset: number; totalFindings: number }
  findings: ReconciliationFinding[]
}

export const kopeckString = (value: bigint | null | undefined): string | null => value == null ? null : value.toString()
export const reconciliationDifference = (expected: bigint, actual: bigint): bigint => expected - actual

export function cashClosing(input: { openingKopecks: bigint; inflowKopecks: bigint; outflowKopecks: bigint }): bigint {
  return input.openingKopecks + input.inflowKopecks - input.outflowKopecks
}
export function grossProfit(input: { revenueKopecks: bigint; cogsKopecks: bigint }): bigint {
  return input.revenueKopecks - input.cogsKopecks
}
export function netClientReceipts(input: { grossReceiptsKopecks: bigint; clientRefundsKopecks: bigint }): bigint {
  return input.grossReceiptsKopecks - input.clientRefundsKopecks
}
export function creditUsed(input: { offsetKopecks: bigint; refundKopecks: bigint; releaseKopecks: bigint }): bigint {
  return input.offsetKopecks + input.refundKopecks - input.releaseKopecks
}
export function creditRemaining(input: { originalKopecks: bigint; offsetKopecks: bigint; refundKopecks: bigint; releaseKopecks: bigint }): bigint {
  return input.originalKopecks - creditUsed(input)
}
export const inventoryDelta = (input: { receiptKopecks: bigint; issueKopecks: bigint; wipReturnKopecks: bigint }): bigint => input.receiptKopecks - input.issueKopecks + input.wipReturnKopecks
export function wipSignedValue(kind: string, valueKopecks: bigint): bigint {
  return kind === 'ISSUE_TO_WORKSHOP' ? valueKopecks : -valueKopecks
}
export function stageCoverage(input: { directReceivedKopecks: bigint; offsetKopecks: bigint; releaseKopecks: bigint }): bigint {
  return input.directReceivedKopecks + input.offsetKopecks - input.releaseKopecks
}
export function performerOutstandingFromLedger(amountKopecks: readonly bigint[]): bigint {
  return amountKopecks.reduce((sum, amount) => sum + amount, 0n)
}
export function refundDocumentExpected(input: { directAllocationsKopecks: bigint; creditRefundsKopecks: bigint }): bigint {
  return input.directAllocationsKopecks + input.creditRefundsKopecks
}

export function finding(input: Omit<ReconciliationFinding, 'expectedKopecks'|'actualKopecks'|'differenceKopecks'|'expectedQuantityMicros'|'actualQuantityMicros'|'differenceQuantityMicros'|'registryRefs'|'registryRefsTruncated'|'integrityUnverified'|'remediation'> & {
  expected: bigint | null
  actual: bigint | null
  expectedQuantityMicros?: bigint | null
  actualQuantityMicros?: bigint | null
  registryRefs?: RegistryRef[]
  integrityUnverified?: boolean
  remediation?: { mode: RemediationMode; text: string }
}): ReconciliationFinding {
  const { expected, actual, expectedQuantityMicros, actualQuantityMicros, ...rest } = input
  const refs = input.registryRefs ?? []
  return {
    ...rest,
    expectedKopecks: kopeckString(expected),
    actualKopecks: kopeckString(actual),
    differenceKopecks: expected != null && actual != null ? reconciliationDifference(expected, actual).toString() : null,
    expectedQuantityMicros: kopeckString(expectedQuantityMicros),
    actualQuantityMicros: kopeckString(actualQuantityMicros),
    differenceQuantityMicros: expectedQuantityMicros != null && actualQuantityMicros != null ? reconciliationDifference(expectedQuantityMicros, actualQuantityMicros).toString() : null,
    integrityUnverified: input.integrityUnverified === true,
    registryRefs: refs.slice(0, 50),
    registryRefsTruncated: refs.length > 50,
    remediation: input.remediation ?? { mode: 'DIAGNOSE_ONLY', text: 'Диагностика только; автоматическое исправление запрещено.' },
  }
}

export function summarize(findings: readonly ReconciliationFinding[]): ReconciliationResult['summary'] {
  return {
    pass: findings.filter(f => f.status === 'PASS').length,
    violation: findings.filter(f => f.status === 'VIOLATION').length,
    historicalLimitation: findings.filter(f => f.status === 'HISTORICAL_LIMITATION').length,
    insufficientData: findings.filter(f => f.status === 'INSUFFICIENT_DATA').length,
    notApplicable: findings.filter(f => f.status === 'NOT_APPLICABLE').length,
  }
}

/** Accepted user-facing statuses must never turn an unverified history into PASS. */
export function assertNoUnverifiedPass(findings: readonly ReconciliationFinding[]): void {
  for (const f of findings) {
    if (f.integrityUnverified && f.status === 'PASS') throw new Error(`Unverified integrity cannot PASS: ${f.code}`)
    if (f.status === 'PASS' && (f.expectedKopecks == null || f.actualKopecks == null || f.differenceKopecks !== '0')) throw new Error(`Mismatch/incomplete data cannot PASS: ${f.code}`)
  }
}
