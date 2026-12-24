/** FIN-C.4 derived project receivable/advance position. Pure read arithmetic in integer kopecks. */
export type ReceivableRevenueInput = { amountKopecks: bigint; entryType?: string }
export type ReceivableReceiptInput = { amountKopecks: bigint }
export type ReceivableScheduleInput = { id: string; paymentType: string; status: string; plannedKopecks: bigint; receivedKopecks: bigint; dueDate: Date | null }
export type ProjectReceivablePosition = {
  contractKopecks: bigint
  recognizedRevenueKopecks: bigint
  receivedKopecks: bigint
  contractRemainderKopecks: bigint
  receivableKopecks: bigint
  clientAdvanceKopecks: bigint
  overpaymentKopecks: bigint
  overdueKopecks: bigint
  futureScheduledKopecks: bigint
  undatedOutstandingKopecks: bigint
  schedulePlannedKopecks: bigint
  anomalies: string[]
  schedule: Array<{ id: string; paymentType: string; status: string; plannedKopecks: bigint; receivedKopecks: bigint; outstandingKopecks: bigint; dueDate: string | null; bucket: 'overdue' | 'future' | 'undated' | 'paid' }>
}
const positive = (v: bigint) => v > 0n ? v : 0n

/**
 * Contractual remainder is contract minus cash received. Earned receivable is signed-act
 * revenue net of reversals minus cash received; excess cash over recognized revenue is a
 * client advance. They are separate measures, never one mixed "debt" number.
 * Overdue uses only explicit schedule due dates; missing due date is never overdue.
 */
export function projectReceivablePosition(input: {
  contractKopecks: bigint
  revenues: readonly ReceivableRevenueInput[]
  receipts: readonly ReceivableReceiptInput[]
  stages: readonly ReceivableScheduleInput[]
  asOf: Date
}): ProjectReceivablePosition {
  if (!Number.isFinite(input.asOf.getTime())) throw new Error('Invalid receivable asOf date')
  const contract = input.contractKopecks
  const recognized = input.revenues.reduce((sum, r) => sum + r.amountKopecks, 0n)
  const received = input.receipts.reduce((sum, r) => sum + r.amountKopecks, 0n)
  const schedule = input.stages.map(stage => {
    const outstanding = positive(stage.plannedKopecks - stage.receivedKopecks)
    const bucket = outstanding === 0n ? 'paid' as const : stage.dueDate === null ? 'undated' as const : stage.dueDate.getTime() <= input.asOf.getTime() ? 'overdue' as const : 'future' as const
    return { ...stage, outstandingKopecks: outstanding, dueDate: stage.dueDate ? stage.dueDate.toISOString().slice(0, 10) : null, bucket }
  })
  const planned = input.stages.reduce((sum, r) => sum + r.plannedKopecks, 0n)
  const anomalies: string[] = []
  if (received > contract) anomalies.push('CLIENT_OVERPAYMENT')
  if (recognized > contract) anomalies.push('REVENUE_EXCEEDS_CONTRACT')
  if (recognized < 0n) anomalies.push('NEGATIVE_RECOGNIZED_REVENUE')
  if (planned !== contract) anomalies.push('PAYMENT_SCHEDULE_MISMATCH')
  if (input.stages.some(s => s.receivedKopecks > s.plannedKopecks)) anomalies.push('STAGE_OVERPAID')
  return {
    contractKopecks: contract,
    recognizedRevenueKopecks: recognized,
    receivedKopecks: received,
    contractRemainderKopecks: positive(contract - received),
    receivableKopecks: positive(recognized - received),
    clientAdvanceKopecks: positive(received - recognized),
    overpaymentKopecks: positive(received - contract),
    overdueKopecks: schedule.filter(s => s.bucket === 'overdue').reduce((sum, s) => sum + s.outstandingKopecks, 0n),
    futureScheduledKopecks: schedule.filter(s => s.bucket === 'future').reduce((sum, s) => sum + s.outstandingKopecks, 0n),
    undatedOutstandingKopecks: schedule.filter(s => s.bucket === 'undated').reduce((sum, s) => sum + s.outstandingKopecks, 0n),
    schedulePlannedKopecks: planned,
    anomalies,
    schedule,
  }
}
