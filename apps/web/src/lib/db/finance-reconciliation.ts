/** FIN-C.6.2 read-only financial reconciliation adapter. One RepeatableRead read-only snapshot; no writes/registers. */
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ValidationError } from './errors'
import { getProjectFinancialResult } from './finance-result'
import { toKopecks } from '@/lib/finance/money'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { isClientReceiptTransaction } from '@/lib/finance/client-receipts'
import { stageNetAppliedKopecks } from './project-payments'
import {
  type ReconciliationFinding, type ReconciliationResult, type RegistryRef,
  cashClosing, grossProfit, netClientReceipts, creditRemaining, wipSignedValue,
  performerOutstandingFromLedger, refundDocumentExpected, finding, summarize, assertNoUnverifiedPass,
} from '@/lib/finance/reconciliation'

export type ReconciliationOptions = { projectId?: string; managerId?: string; period?: string | null; asOf?: string | null; codes?: string[] }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
function validDate(value: string): Date | null {
  if (!DATE_RE.test(value)) return null
  const [y, m, d] = value.split('-').map(Number), date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date : null
}
function monthStart(period: string): Date {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new ValidationError('Период должен быть в формате ГГГГ-ММ.')
  const [y, m] = period.split('-').map(Number); return new Date(Date.UTC(y, m - 1, 1))
}
function nextMonth(start: Date): Date { return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)) }
function nextDay(start: Date): Date { return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 1)) }
function dateKey(d: Date): string { return d.toISOString().slice(0, 10) }
function txPeriodKey(d: Date): string { return vladivostokBusinessPeriod(d).periodKey }
function lowerDate(a: Date, b: Date): Date { return a.getTime() <= b.getTime() ? a : b }
function baseFinding(code: string, project: { id: string; name: string } | null, period: string | null, status: ReconciliationFinding['status'], severity: ReconciliationFinding['severity'], opts: {
  expected?: bigint | null; actual?: bigint | null; registryRefs?: RegistryRef[]; integrityUnverified?: boolean;
  reason?: { code: string; text: string }; remediation?: ReconciliationFinding['remediation']; limitations?: string[];
}) {
  return finding({
    code, status, severity, projectId: project?.id, projectName: project?.name, period,
    expected: opts.expected ?? null, actual: opts.actual ?? null, registryRefs: opts.registryRefs,
    integrityUnverified: opts.integrityUnverified, reason: opts.reason, remediation: opts.remediation, limitations: opts.limitations,
  })
}

/** Read-only reconciliation. Caller must pass managerId for restricted users (never trust request body). */
export async function getReconciliation(options: ReconciliationOptions): Promise<ReconciliationResult | null> {
  if (options.period !== undefined && options.period !== null && options.period !== '' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(options.period)) throw new ValidationError('Период должен быть в формате ГГГГ-ММ.')
  const today = vladivostokBusinessPeriod(new Date()).businessDate
  const asOfDate = options.asOf ? validDate(options.asOf) : today
  if (!asOfDate) throw new ValidationError('Дата на дату отчёта должна быть существующей календарной датой ГГГГ-ММ-ДД.')
  const asOf = dateKey(asOfDate), asOfEnd = nextDay(asOfDate)
  const period = options.period || null
  const pStart = period ? monthStart(period) : null
  const pEnd = pStart ? nextMonth(pStart) : null
  const upper = pEnd ? lowerDate(pEnd, asOfEnd) : asOfEnd
  const requested = options.codes && options.codes.length ? new Set(options.codes) : null

  const result = await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    const findings: ReconciliationFinding[] = []
    const push = (f: ReconciliationFinding) => { if (!requested || requested.has(f.code)) findings.push(f) }
    const na = (code: string, project: { id: string; name: string } | null, reason: string) => push(baseFinding(code, project, period, 'NOT_APPLICABLE', 'INFO', { reason: { code: 'NOT_APPLICABLE', text: reason }, remediation: { mode: 'NO_ACTION', text: 'Инвариант не применяется к данной области.' } }))

    let projects: Array<{ id: string; name: string; contractAmount: any }>
    if (options.projectId) {
      const p = await tx.project.findFirst({ where: { id: options.projectId, deletedAt: null, ...(options.managerId ? { managerId: options.managerId } : {}) }, select: { id: true, name: true, contractAmount: true } })
      if (!p) return null
      projects = [p]
    } else {
      if (options.managerId) throw new ValidationError('Для пользователя с ограниченной областью проектов укажите projectId.')
      projects = await tx.project.findMany({ where: { deletedAt: null }, select: { id: true, name: true, contractAmount: true }, orderBy: { id: 'asc' } })
    }
    const projectById = new Map(projects.map(p => [p.id, p]))

    if (!options.projectId) {
      // INV-01 — company cash flow identity. No approved opening-balance register exists before FIN-E.
      if (!requested || requested.has('INV-01')) push(baseFinding('INV-01', null, period, 'INSUFFICIENT_DATA', 'HIGH', {
        reason: { code: 'OPENING_BALANCE_UNAVAILABLE', text: 'До FIN-E нет утверждённого регистра начального остатка денежных средств; отсутствие данных не считается нулём.' },
        remediation: { mode: 'FIN_E_OPENING', text: 'Ввести утверждённый начальный остаток денежных средств в FIN-E; после этого повторить INV-01.' },
        limitations: ['Transaction — единственный денежный регистр; внутренние OFFSET/RELEASE не являются денежным движением.'],
      }))
    } else {
      na('INV-01', projects[0], 'INV-01 — общеорганизационный денежный остаток; запрошен проектный scope.')
    }

    // Per-project invariants INV-02..INV-05, INV-09, INV-10.
    for (const p of projects) {
      // INV-02 — gross profit = recognizedRevenue − recognizedCOGS.
      const [revRows, costRows, rawFinancialResult] = await Promise.all([
        tx.revenueRecognition.findMany({ where: { projectId: p.id, ...(pStart ? { businessDate: { gte: pStart, lt: upper } } : { businessDate: { lt: upper } }) }, select: { id: true, amountKopecks: true } }),
        tx.costRecognition.findMany({ where: { projectId: p.id, location: 'COGS', ...(pStart ? { businessDate: { gte: pStart, lt: upper } } : { businessDate: { lt: upper } }) }, select: { id: true, amountKopecks: true } }),
        getProjectFinancialResult(p.id, tx as unknown as Prisma.TransactionClient),
      ])
      const revenue = revRows.reduce((s, r) => s + r.amountKopecks, 0n)
      const cogs = costRows.reduce((s, r) => s + r.amountKopecks, 0n)
      const expectedProfit = grossProfit({ revenueKopecks: revenue, cogsKopecks: cogs })
      const actualProfit = rawFinancialResult ? BigInt(rawFinancialResult.grossProfitKopecks) : null
      const refs2 = [...revRows.map(r => ({ registry: 'RevenueRecognition', id: r.id, role: 'recognizedRevenue' })), ...costRows.map(c => ({ registry: 'CostRecognition', id: c.id, role: 'recognizedCOGS' }))]
      if (rawFinancialResult == null) push(baseFinding('INV-02', p, period, 'INSUFFICIENT_DATA', 'HIGH', { reason: { code: 'PROJECT_RESULT_UNAVAILABLE', text: 'Проектная accrual-проекция недоступна.' } }))
      else if (actualProfit !== expectedProfit) push(baseFinding('INV-02', p, period, 'VIOLATION', 'CRITICAL', { expected: expectedProfit, actual: actualProfit, registryRefs: refs2, reason: { code: 'GROSS_PROFIT_MISMATCH', text: 'grossProfit не равен признанной выручке минус признанная COGS.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить RevenueRecognition/CostRecognition(COGS) и читатель getProjectFinancialResult; не исправлять автоматически.' } }))
      else push(baseFinding('INV-02', p, period, 'PASS', 'INFO', { expected: expectedProfit, actual: actualProfit, registryRefs: refs2 }))

      // INV-03 — net client receipts = gross client receipts − client refunds.
      const incomesAll = await tx.transaction.findMany({ where: { projectId: p.id, type: 'income', status: 'confirmed', deletedAt: null, date: { lt: upper } }, select: { id: true, amount: true, source: true, paymentType: true, date: true } })
      // Transaction.date is a timestamp: use canonical Vladivostok business month for period filtering.
      const incomes = incomesAll.filter(t => !pStart || txPeriodKey(t.date) === period)
      const receiptDocs = incomes.length ? await tx.financeCashDocument.findMany({ where: { transactionId: { in: incomes.map(t => t.id) }, kind: 'CLIENT_RECEIPT' }, select: { id: true, transactionId: true } }) : []
      const explicit = new Set(receiptDocs.map(d => d.transactionId))
      const receiptTxs = incomes.filter(t => isClientReceiptTransaction(t, explicit, t.id))
      const gross = receiptTxs.reduce((s, t) => s + toKopecks(t.amount), 0n)
      const refundDocs = await tx.financeCashDocument.findMany({ where: { projectId: p.id, kind: 'CLIENT_REFUND', ...(pStart ? { businessDate: { gte: pStart, lt: upper } } : { businessDate: { lt: upper } }) }, select: { id: true, amountKopecks: true } })
      const refunds = refundDocs.reduce((s, d) => s + d.amountKopecks, 0n)
      const net = netClientReceipts({ grossReceiptsKopecks: gross, clientRefundsKopecks: refunds })
      const refs3 = [...receiptTxs.map(t => ({ registry: 'Transaction', id: t.id, role: 'clientReceipt' })), ...refundDocs.map(d => ({ registry: 'FinanceCashDocument', id: d.id, role: 'clientRefund' }))]
      if (net < 0n) push(baseFinding('INV-03', p, period, 'VIOLATION', 'HIGH', { expected: gross - refunds, actual: net, registryRefs: refs3, reason: { code: 'CLIENT_REFUNDS_EXCEED_RECEIPTS', text: 'Возвраты клиенту превышают клиентские поступления.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить классификацию поступлений/возвратов; не считать отрицательные чистые поступления нормой.' } }))
      else push(baseFinding('INV-03', p, period, 'PASS', 'INFO', { expected: gross - refunds, actual: net, registryRefs: refs3 }))

      // INV-04 — recognized revenue − net receipts = receivable − clientAdvance.
      const expectedGap = revenue - net
      const receivable = expectedGap > 0n ? expectedGap : 0n
      const advance = expectedGap < 0n ? -expectedGap : 0n
      const actualGap = receivable - advance
      if (revenue < 0n) push(baseFinding('INV-04', p, period, 'VIOLATION', 'CRITICAL', { expected: expectedGap, actual: actualGap, registryRefs: refs2.concat(refs3), reason: { code: 'NEGATIVE_RECOGNIZED_REVENUE', text: 'Отрицательная признанная выручка требует FIN-D корректировки/диагностики.' }, remediation: { mode: 'FIN_D_CORRECTION', text: 'Проверить корректирующие документы FIN-D; автоматически не сторнировать.' } }))
      else push(baseFinding('INV-04', p, period, 'PASS', 'INFO', { expected: expectedGap, actual: actualGap, registryRefs: refs2.concat(refs3), limitations: ['FIN-C.4 выводит receivable/clientAdvance из той же разницы; контроль проверяет независимые суммы выручки и чистых поступлений.'] }))

      // INV-05 — credit remaining/status.
      const credits = await tx.financeCredit.findMany({ where: { projectId: p.id }, select: { id: true, originalKopecks: true, remainingKopecks: true, status: true, kind: true } })
      if (!credits.length) na('INV-05', p, 'У проекта нет FinanceCredit.')
      for (const c of credits) {
        const mvs = await tx.financeCreditMovement.findMany({ where: { creditId: c.id }, select: { id: true, kind: true, amountKopecks: true } })
        const sum = (kind: string) => mvs.filter(m => m.kind === kind).reduce((s, m) => s + m.amountKopecks, 0n)
        const expected = creditRemaining({ originalKopecks: c.originalKopecks, offsetKopecks: sum('OFFSET'), refundKopecks: sum('REFUND'), releaseKopecks: sum('RELEASE') })
        const refs = [{ registry: 'FinanceCredit', id: c.id, role: 'credit' }, ...mvs.map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: m.kind }))]
        const actualStatusBad = expected < 0n || (expected === 0n && c.status !== 'CLOSED') || (expected > 0n && c.status === 'CLOSED')
        if (actualStatusBad || expected !== c.remainingKopecks) push(baseFinding('INV-05', p, period, 'VIOLATION', 'HIGH', { expected, actual: c.remainingKopecks, registryRefs: refs, reason: { code: actualStatusBad ? 'CREDIT_STATUS_OR_NEGATIVE_REMAINING' : 'CREDIT_REMAINING_MISMATCH', text: 'Остаток/статус FinanceCredit не соответствуют движениям OFFSET/REFUND/RELEASE.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Диагностировать credit/movements; не изменять строки автоматически.' } }))
        else push(baseFinding('INV-05', p, period, 'PASS', 'INFO', { expected, actual: c.remainingKopecks, registryRefs: refs }))
      }

      // INV-09 — stage coverage and status; unverified refund/release history cannot PASS.
      const stages = await tx.projectPayment.findMany({ where: { projectId: p.id }, select: { id: true, paymentType: true, status: true, plannedAmount: true, receivedAmount: true, dueDate: true, receivedAt: true } })
      if (!stages.length) na('INV-09', p, 'У проекта нет ProjectPayment этапов.')
      const stageIds = stages.map(s => s.id)
      const nets = stageIds.length ? await stageNetAppliedKopecks(tx, stageIds) : new Map<string, bigint>()
      const refundRows = stageIds.length ? await tx.projectPaymentRefund.findMany({ where: { targetPaymentId: { in: stageIds } }, select: { id: true, targetPaymentId: true, amountKopecks: true } }) : []
      const releaseRows = stageIds.length ? await tx.financeCreditMovement.findMany({ where: { targetPaymentId: { in: stageIds }, kind: 'RELEASE' }, select: { id: true, targetPaymentId: true, amountKopecks: true } }) : []
      const offsetRows = stageIds.length ? await tx.financeCreditMovement.findMany({ where: { targetPaymentId: { in: stageIds }, kind: 'OFFSET' }, select: { id: true, targetPaymentId: true, amountKopecks: true } }) : []
      for (const s of stages) {
        const offset = offsetRows.filter(m => m.targetPaymentId === s.id).reduce((sum, m) => sum + m.amountKopecks, 0n)
        const release = releaseRows.filter(m => m.targetPaymentId === s.id).reduce((sum, m) => sum + m.amountKopecks, 0n)
        const direct = toKopecks(s.receivedAmount), planned = toKopecks(s.plannedAmount)
        const coverage = direct + offset - release
        const unverified = refundRows.some(r => r.targetPaymentId === s.id) || release > 0n
        const formalBad = coverage < 0n || (coverage >= planned ? (s.status !== 'paid' || s.receivedAt == null) : s.status === 'paid')
        const refs: RegistryRef[] = [{ registry: 'ProjectPayment', id: s.id, role: 'stage' }, ...offsetRows.filter(m => m.targetPaymentId === s.id).map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: 'OFFSET' })), ...releaseRows.filter(m => m.targetPaymentId === s.id).map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: 'RELEASE' })), ...refundRows.filter(r => r.targetPaymentId === s.id).map(r => ({ registry: 'ProjectPaymentRefund', id: r.id, role: 'ALLOCATION' }))]
        if (formalBad) push(baseFinding('INV-09', p, period, 'VIOLATION', 'HIGH', { expected: coverage, actual: direct + (nets.get(s.id) ?? 0n), registryRefs: refs, integrityUnverified: unverified, reason: { code: 'STAGE_COVERAGE_STATUS_MISMATCH', text: 'Покрытие этапа и статус/receivedAt не согласованы.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Не изменять receivedAmount вручную; проверить историю платежей/возвратов.' } }))
        else if (unverified) push(baseFinding('INV-09', p, period, 'HISTORICAL_LIMITATION', 'HIGH', { expected: coverage, actual: direct + (nets.get(s.id) ?? 0n), registryRefs: refs, integrityUnverified: true, reason: { code: 'REFUND_ALLOCATION_HISTORY_INTEGRITY_UNVERIFIED', text: 'Есть история возвратов/RELEASE; открытый C6-SEC-01 не позволяет подтвердить целостность журнала распределений — PASS запрещён.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Отдельно подтвердить/закрыть C6-SEC-01; до этого не считать INV-09 безусловно PASS.' }, limitations: ['C6-SEC-01 OPEN'] }))
        else push(baseFinding('INV-09', p, period, 'PASS', 'INFO', { expected: coverage, actual: direct + (nets.get(s.id) ?? 0n), registryRefs: refs }))
      }

      // INV-10 — refund document amount = direct allocations + REFUND movements; historical refund docs unverified until C6-SEC-01.
      const clientRefundDocs = await tx.financeCashDocument.findMany({ where: { projectId: p.id, kind: 'CLIENT_REFUND' }, select: { id: true, amountKopecks: true } })
      if (!clientRefundDocs.length) na('INV-10', p, 'У проекта нет CLIENT_REFUND документов.')
      for (const d of clientRefundDocs) {
        const alloc = await tx.projectPaymentRefund.findMany({ where: { cashDocumentId: d.id }, select: { id: true, amountKopecks: true } })
        const moves = await tx.financeCreditMovement.findMany({ where: { cashDocumentId: d.id, kind: 'REFUND' }, select: { id: true, amountKopecks: true } })
        const actual = refundDocumentExpected({ directAllocationsKopecks: alloc.reduce((s, a) => s + a.amountKopecks, 0n), creditRefundsKopecks: moves.reduce((s, m) => s + m.amountKopecks, 0n) })
        const refs = [{ registry: 'FinanceCashDocument', id: d.id, role: 'CLIENT_REFUND' }, ...alloc.map(a => ({ registry: 'ProjectPaymentRefund', id: a.id, role: 'ALLOCATION' })), ...moves.map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: 'REFUND' }))]
        if (actual !== d.amountKopecks) push(baseFinding('INV-10', p, period, 'VIOLATION', 'HIGH', { expected: d.amountKopecks, actual, registryRefs: refs, integrityUnverified: true, reason: { code: 'REFUND_DOCUMENT_ALLOCATION_SUM_MISMATCH', text: 'Сумма распределений возврата не равна сумме документа возврата.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Не исправлять документы автоматически; проверить движения/распределения.' } }))
        else push(baseFinding('INV-10', p, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected: d.amountKopecks, actual, registryRefs: refs, integrityUnverified: true, reason: { code: 'REFUND_ALLOCATION_HISTORY_INTEGRITY_UNVERIFIED', text: 'Формальная сумма сходится, но целостность истории распределений не подтверждена из-за открытого C6-SEC-01.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Подтвердить/закрыть C6-SEC-01; до этого не считать исторический возврат безусловно PASS.' }, limitations: ['C6-SEC-01 OPEN'] }))
      }
    }

    // Company-wide balance registers INV-06..INV-08. Project scope does not evaluate warehouse pools (no project owner per pool).
    if (options.projectId) {
      if (!requested || requested.has('INV-06')) na('INV-06', projects[0], 'INV-06 — складской пул по WarehouseItem; запрошен проектный scope.')
    } else {
      const valuations = await tx.inventoryValuation.findMany({ include: { ledgerRows: { orderBy: [{ businessDate: 'asc' }, { sequence: 'asc' }] } }, orderBy: { id: 'asc' } })
      if (!valuations.length) na('INV-06', null, 'Нет InventoryValuation.')
      for (const v of valuations) {
        if (v.status !== 'ACTIVE') { na('INV-06', null, `Позиция ${v.warehouseItemId}: valuation ${v.status} — вне объектов INV-06.`); continue }
        const rows = v.ledgerRows, upTo = rows.filter(r => r.businessDate < upper)
        const opening = pStart ? rows.filter(r => r.businessDate < pStart).reduce((s, r) => s + r.valueDeltaKopecks, 0n) : 0n
        const periodDelta = (pStart ? upTo.filter(r => r.businessDate >= pStart) : upTo).reduce((s, r) => s + r.valueDeltaKopecks, 0n)
        const expectedClosing = opening + periodDelta
        const actualClosing = pStart ? (upTo.length ? upTo[upTo.length - 1].valueAfterKopecks : opening) : v.valueKopecks
        const totalDelta = rows.reduce((s, r) => s + r.valueDeltaKopecks, 0n)
        const storedEq = totalDelta === v.valueKopecks
        const refs = [{ registry: 'InventoryValuation', id: v.id, role: 'valuation' }, ...upTo.map(r => ({ registry: 'InventoryValuationLedger', id: r.id, role: r.kind }))]
        if (!rows.length) push(baseFinding('INV-06', null, period, 'INSUFFICIENT_DATA', 'HIGH', { registryRefs: [{ registry: 'InventoryValuation', id: v.id, role: 'valuation' }], reason: { code: 'NO_VALUATION_LEDGER_ROWS', text: 'Активная valuation без строк журнала — недостаточно данных.' } }))
        else if (expectedClosing !== actualClosing || !storedEq) push(baseFinding('INV-06', null, period, 'VIOLATION', 'HIGH', { expected: expectedClosing, actual: actualClosing, registryRefs: refs, reason: { code: storedEq ? 'INVENTORY_CLOSING_MISMATCH' : 'INVENTORY_STORED_POOL_MISMATCH', text: 'Складской остаток не совпадает с историческими дельтами (OPENING учитывается один раз).' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить InventoryValuationLedger; автоматически не корректировать.' } }))
        else push(baseFinding('INV-06', null, period, 'PASS', 'INFO', { expected: expectedClosing, actual: actualClosing, registryRefs: refs }))
      }

      // INV-07 — WIP opening + ISSUE − outflows = closing; lots remaining are actual for current all-time.
      const movements = await tx.workshopWipMovement.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, productionId: true, projectId: true, kind: true, valueKopecks: true, businessDate: true } })
      const lots = await tx.workshopWipLot.findMany({ include: { sourceIssueMovement: { select: { productionId: true, projectId: true } } } })
      const prods = [...new Set(movements.map(m => m.productionId))].sort()
      if (!prods.length) na('INV-07', null, 'Нет WorkshopWipMovement.')
      for (const productionId of prods) {
        const ms = movements.filter(m => m.productionId === productionId)
        const upTo = ms.filter(m => m.businessDate < upper)
        const opening = pStart ? ms.filter(m => m.businessDate < pStart).reduce((s, m) => s + wipSignedValue(m.kind, m.valueKopecks), 0n) : 0n
        const delta = (pStart ? upTo.filter(m => m.businessDate >= pStart) : upTo).reduce((s, m) => s + wipSignedValue(m.kind, m.valueKopecks), 0n)
        const expectedClosing = opening + delta
        const lotRows = lots.filter(l => l.sourceIssueMovement.productionId === productionId)
        const lotSum = lotRows.reduce((s, l) => s + l.remainingValueKopecks, 0n)
        const hasLater = ms.some(m => m.businessDate >= upper)
        const actual = (!hasLater) ? lotSum : null
        const refs = [...upTo.map(m => ({ registry: 'WorkshopWipMovement', id: m.id, role: m.kind })), ...lotRows.map(l => ({ registry: 'WorkshopWipLot', id: l.sourceIssueMovementId, role: 'remaining' }))]
        if (expectedClosing < 0n) push(baseFinding('INV-07', null, period, 'VIOLATION', 'HIGH', { expected: expectedClosing, actual, registryRefs: refs, reason: { code: 'NEGATIVE_WIP_CLOSING', text: 'Отрицательный остаток НЗП.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить WIP-движения и лоты.' } }))
        else if (actual == null) push(baseFinding('INV-07', null, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected: expectedClosing, actual: null, registryRefs: refs, reason: { code: 'WIP_HISTORY_AFTER_ASOF', text: 'После отчётной даты есть движения; текущие лоты не являются историческим closing.' } }))
        else if (expectedClosing !== actual) push(baseFinding('INV-07', null, period, 'VIOLATION', 'HIGH', { expected: expectedClosing, actual, registryRefs: refs, reason: { code: 'WIP_CLOSING_VS_LOTS_MISMATCH', text: 'Закрывающий WIP по движениям не равен остаткам лотов.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить WIP-движения/лоты.' } }))
        else push(baseFinding('INV-07', null, period, 'PASS', 'INFO', { expected: expectedClosing, actual, registryRefs: refs }))
      }
    }

    // INV-08 — performer liabilities; also evaluated for project scope where applicable.
    const liabilities = await tx.performerLiability.findMany({ where: options.projectId ? { costEvent: { projectId: options.projectId } } : {}, include: { ledgerRows: { orderBy: [{ sequence: 'asc' }] } }, orderBy: { id: 'asc' } })
    if (!liabilities.length) na('INV-08', projects[0] ?? null, 'Нет PerformerLiability в области.')
    for (const l of liabilities) {
      const expected = performerOutstandingFromLedger(l.ledgerRows.map(r => r.amountKopecks))
      const actual = l.outstandingKopecks
      const statusBad = (expected === 0n && l.status !== 'SETTLED') || (expected > 0n && l.status === 'SETTLED') || expected < 0n
      const refs = [{ registry: 'PerformerLiability', id: l.id, role: 'liability' }, ...l.ledgerRows.map(r => ({ registry: 'PerformerLiabilityLedger', id: r.id, role: r.kind }))]
      if (expected !== actual || statusBad) push(baseFinding('INV-08', null, period, 'VIOLATION', 'HIGH', { expected, actual, registryRefs: refs, reason: { code: 'PERFORMER_LIABILITY_MISMATCH', text: 'Outstanding/status обязательства не соответствуют ledger.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить PerformerLiabilityLedger; автоматически не править.' } }))
      else push(baseFinding('INV-08', null, period, 'PASS', 'INFO', { expected, actual, registryRefs: refs }))
    }

    assertNoUnverifiedPass(findings)
    return { findings }
  }, { isolationLevel: 'RepeatableRead', timeout: 30000 })

  if (!result) return null
  return {
    schemaVersion: 1,
    asOf,
    period,
    snapshot: { isolation: 'RepeatableRead', readOnly: true, queriedAt: new Date().toISOString() },
    scope: options.projectId ? { kind: 'PROJECT', id: options.projectId } : { kind: 'COMPANY' },
    summary: summarize(result.findings),
    findings: result.findings,
  }
}
