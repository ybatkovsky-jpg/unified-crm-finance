/** FIN-C.6.2 read-only financial reconciliation adapter. One RepeatableRead read-only snapshot; no writes/registers. */
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ValidationError } from './errors'
import { getProjectFinancialResult } from './finance-result'
import { toKopecks } from '@/lib/finance/money'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { isClientReceiptTransaction } from '@/lib/finance/client-receipts'
import { projectReceivablePosition } from '@/lib/finance/project-receivable-position'
import { stageNetAppliedKopecks } from './project-payments'
import {
  type ReconciliationFinding, type ReconciliationResult, type RegistryRef,
  cashClosing, grossProfit, netClientReceipts, creditRemaining, wipSignedValue,
  performerOutstandingFromLedger, refundDocumentExpected, finding, summarize, assertNoUnverifiedPass,
} from '@/lib/finance/reconciliation'

export type ReconciliationOptions = { projectId?: string; managerId?: string; period?: string | null; asOf?: string | null; codes?: string[]; limit?: number; offset?: number }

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
  receiptIntegrity?: ReconciliationFinding['receiptIntegrity'];
  expectedQuantityMicros?: bigint | null; actualQuantityMicros?: bigint | null;
  reason?: { code: string; text: string }; remediation?: ReconciliationFinding['remediation']; limitations?: string[];
}) {
  return finding({
    code, status, severity, projectId: project?.id, projectName: project?.name, period,
    expected: opts.expected ?? null, actual: opts.actual ?? null, registryRefs: opts.registryRefs,
    expectedQuantityMicros: opts.expectedQuantityMicros, actualQuantityMicros: opts.actualQuantityMicros,
    integrityUnverified: opts.integrityUnverified, receiptIntegrity: opts.receiptIntegrity, reason: opts.reason, remediation: opts.remediation, limitations: opts.limitations,
  })
}

/** Independent authoritative FIN-C.4 DB projection inside the caller's snapshot (does not use precomputed net/revenue). */
async function loadFinC4(tx: any, projectId: string) {
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { contractAmount: true } })
  if (!project) return null
  const revenues = await tx.revenueRecognition.findMany({ where: { projectId }, select: { amountKopecks: true, entryType: true } })
  const incomes = await tx.transaction.findMany({ where: { projectId, type: 'income', status: 'confirmed', deletedAt: null }, select: { id: true, amount: true, source: true, paymentType: true } })
  const docs = incomes.length ? await tx.financeCashDocument.findMany({ where: { transactionId: { in: incomes.map((t: any) => t.id) }, kind: 'CLIENT_RECEIPT' }, select: { transactionId: true } }) : []
  const explicit = new Set<string>(docs.map((d: any) => d.transactionId))
  const receiptTxs = incomes.filter((t: any) => isClientReceiptTransaction(t, explicit, t.id))
  const gross: bigint = receiptTxs.reduce((s: bigint, t: any) => s + toKopecks(t.amount), 0n)
  const unclassified: bigint = incomes.filter((t: any) => !isClientReceiptTransaction(t, explicit, t.id)).reduce((s: bigint, t: any) => s + toKopecks(t.amount), 0n)
  const refundDocs = await tx.financeCashDocument.findMany({ where: { projectId, kind: 'CLIENT_REFUND' }, select: { amountKopecks: true } })
  const refunds: bigint = refundDocs.reduce((s: bigint, d: any) => s + d.amountKopecks, 0n)
  const stages = await tx.projectPayment.findMany({ where: { projectId }, select: { id: true, paymentType: true, status: true, plannedAmount: true, receivedAmount: true, dueDate: true } })
  const offsets = await stageNetAppliedKopecks(tx, stages.map((s: any) => s.id))
  const raw = projectReceivablePosition({
    contractKopecks: toKopecks(project.contractAmount ?? 0), revenues,
    receipts: [{ amountKopecks: gross - refunds }], unclassifiedIncomeKopecks: unclassified,
    stages: stages.map((s: any) => ({ id: s.id, paymentType: s.paymentType, status: s.status, plannedKopecks: toKopecks(s.plannedAmount), receivedKopecks: toKopecks(s.receivedAmount), offsetKopecks: offsets.get(s.id) ?? 0n, dueDate: s.dueDate })),
    asOf: new Date(),
  })
  return { net: raw.receivedKopecks, receivable: raw.receivableKopecks, advance: raw.clientAdvanceKopecks, revenues, incomes }
}

/** Read-only reconciliation. Caller must pass managerId for restricted users (never trust request body). */
export async function getReconciliation(options: ReconciliationOptions): Promise<ReconciliationResult | null> {
  if (options.period !== undefined && options.period !== null && options.period !== '' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(options.period)) throw new ValidationError('Период должен быть в формате ГГГГ-ММ.')
  const today = vladivostokBusinessPeriod(new Date()).businessDate
  const asOfDate = options.asOf ? validDate(options.asOf) : today
  if (!asOfDate) throw new ValidationError('Дата на дату отчёта должна быть существующей календарной датой ГГГГ-ММ-ДД.')
  if (asOfDate.getTime() > today.getTime()) throw new ValidationError('Дата отчёта не может быть будущей.')
  const asOf = dateKey(asOfDate), asOfEnd = nextDay(asOfDate)
  const period = options.period || null
  const pStart = period ? monthStart(period) : null
  const pEnd = pStart ? nextMonth(pStart) : null
  if (pStart && pStart.getTime() > today.getTime()) throw new ValidationError('Период не может быть будущим.')
  if (pStart && asOfDate.getTime() < pStart.getTime()) throw new ValidationError('asOf не может быть раньше начала выбранного периода.')
  const upper = pEnd ? lowerDate(pEnd, asOfEnd) : asOfEnd
  const current = !pStart && asOf === dateKey(today)
  const limit = Math.max(1, Math.min(200, Number.isFinite(options.limit) ? Number(options.limit) : 100))
  const offset = Math.max(0, Number.isFinite(options.offset) ? Math.floor(Number(options.offset)) : 0)
  const requested = options.codes && options.codes.length ? new Set(options.codes) : null
  const need = (code: string) => !requested || requested.has(code)

  const result = await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    const findings: ReconciliationFinding[] = []
    const push = (f: ReconciliationFinding) => { if (!requested || requested.has(f.code) || (f.code.startsWith('DIAG-') && requested.has('INV-03'))) findings.push(f) }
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
    const [{ active: protectedReceipts }] = await tx.$queryRaw<{ active: boolean }[]>`
      SELECT active FROM crm_finance_guard.cutover_status`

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
      // C62-R01: getProjectFinancialResult is cumulative. No independent historical projection exists:
      // period/as-of slice is HISTORICAL_LIMITATION with actual=null; never assign actual=expected.
      const actualProfit = current && rawFinancialResult ? BigInt(rawFinancialResult.grossProfitKopecks) : null
      const refs2 = [...revRows.map(r => ({ registry: 'RevenueRecognition', id: r.id, role: 'recognizedRevenue' })), ...costRows.map(c => ({ registry: 'CostRecognition', id: c.id, role: 'recognizedCOGS' }))]
      if (!current) push(baseFinding('INV-02', p, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected: expectedProfit, actual: null, registryRefs: refs2, reason: { code: 'HISTORICAL_ACCRUAL_PROJECTION_NOT_AVAILABLE', text: 'Независимой исторической accrual-проекции нет; period-суммы не сравниваются с накопительным getProjectFinancialResult.' } }))
      else if (rawFinancialResult == null) push(baseFinding('INV-02', p, period, 'INSUFFICIENT_DATA', 'HIGH', { reason: { code: 'PROJECT_RESULT_UNAVAILABLE', text: 'Проектная accrual-проекция недоступна.' } }))
      else if (actualProfit !== expectedProfit) push(baseFinding('INV-02', p, period, 'VIOLATION', 'CRITICAL', { expected: expectedProfit, actual: actualProfit, registryRefs: refs2, reason: { code: 'GROSS_PROFIT_MISMATCH', text: 'grossProfit не равен признанной выручке минус признанная COGS.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить RevenueRecognition/CostRecognition(COGS) и читатель getProjectFinancialResult; не исправлять автоматически.' } }))
      else push(baseFinding('INV-02', p, period, 'PASS', 'INFO', { expected: expectedProfit, actual: actualProfit, registryRefs: refs2 }))

      // INV-03 — net client receipts = gross client receipts − client refunds.
      const incomesAll = await tx.transaction.findMany({ where: { projectId: p.id, type: 'income', status: 'confirmed', deletedAt: null }, select: { id: true, amount: true, source: true, paymentType: true, date: true } })
      // C62-R07: typed FinanceCashDocument supplies purpose+businessDate; legacy Transaction uses Vladivostok date.
      const incomeDocs = incomesAll.length ? await tx.financeCashDocument.findMany({ where: { transactionId: { in: incomesAll.map(t => t.id) } }, select: { id: true, transactionId: true, kind: true, businessDate: true } }) : []
      const docByTx = new Map<string, { id: string; transactionId: string; kind: string; businessDate: Date }>()
      for (const d of incomeDocs) if (!docByTx.has(d.transactionId)) docByTx.set(d.transactionId, d)
      const explicit = new Set(incomeDocs.filter(d => d.kind === 'CLIENT_RECEIPT').map(d => d.transactionId))
      const effective = (t: typeof incomesAll[number]) => { const d = docByTx.get(t.id); if (d) { const s = dateKey(d.businessDate); return { date: s, key: s.slice(0, 7) } }; const bp = vladivostokBusinessPeriod(t.date); return { date: dateKey(bp.businessDate), key: bp.periodKey } }
      const incomes = incomesAll.filter(t => { const e = effective(t); return e.date <= asOf && (!period || e.key === period) })
      const receiptTxs = incomes.filter(t => isClientReceiptTransaction(t, explicit, t.id))
      const gross = receiptTxs.reduce((s, t) => s + toKopecks(t.amount), 0n)
      const refundDocs = await tx.financeCashDocument.findMany({ where: { projectId: p.id, kind: 'CLIENT_REFUND', ...(pStart ? { businessDate: { gte: pStart, lt: upper } } : { businessDate: { lt: upper } }) }, select: { id: true, amountKopecks: true } })
      const refunds = refundDocs.reduce((s, d) => s + d.amountKopecks, 0n)
      const net = netClientReceipts({ grossReceiptsKopecks: gross, clientRefundsKopecks: refunds })
      // Supplier refund and other typed income are not unclassified client income.
      const unclassifiedTxs = incomes.filter(t => !isClientReceiptTransaction(t, explicit, t.id) && !docByTx.has(t.id))
      const unclassified = unclassifiedTxs.reduce((s, t) => s + toKopecks(t.amount), 0n)
      const refs3 = [...receiptTxs.map(t => ({ registry: 'Transaction', id: t.id, role: 'clientReceipt' })), ...refundDocs.map(d => ({ registry: 'FinanceCashDocument', id: d.id, role: 'clientRefund' }))]
      // C62-R02: actual is loaded by an independent authoritative FIN-C.4 DB read in this same snapshot (never precomputed net/revenue).
      const finC4 = current ? await loadFinC4(tx, p.id) : null
      const actualNet = finC4 ? finC4.net : null
      if (!current) push(baseFinding('INV-03', p, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected: gross - refunds, actual: null, registryRefs: refs3, reason: { code: 'HISTORICAL_FIN_C4_POSITION_NOT_AVAILABLE', text: 'Исторической FIN-C.4 проекции нет; месячный отрицательный оборот не является нарушением.' } }))
      else if (actualNet == null) push(baseFinding('INV-03', p, period, 'INSUFFICIENT_DATA', 'HIGH', { registryRefs: refs3, reason: { code: 'FIN_C4_PROJECTION_UNAVAILABLE', text: 'Авторитетная FIN-C.4 проекция в снимке недоступна.' } }))
      else if (net < 0n) push(baseFinding('INV-03', p, period, 'VIOLATION', 'HIGH', { expected: gross - refunds, actual: actualNet, registryRefs: refs3, reason: { code: 'CLIENT_REFUNDS_EXCEED_RECEIPTS', text: 'За всё время возвраты клиенту превышают клиентские поступления.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить классификацию поступлений/возвратов.' } }))
      else if (actualNet !== gross - refunds) push(baseFinding('INV-03', p, period, 'VIOLATION', 'HIGH', { expected: gross - refunds, actual: actualNet, registryRefs: refs3, reason: { code: 'FIN_C4_NET_RECEIPTS_MISMATCH', text: 'Чистые поступления не совпали с независимой FIN-C.4 позицией в том же снимке.' } }))
      else push(baseFinding('INV-03', p, period, 'PASS', 'INFO', { expected: gross - refunds, actual: actualNet, registryRefs: refs3 }))
      if (unclassified !== 0n) push(baseFinding('DIAG-UNCLASSIFIED_INCOME', p, period, 'VIOLATION', 'MEDIUM', { expected: 0n, actual: unclassified, registryRefs: unclassifiedTxs.map(t => ({ registry: 'Transaction', id: t.id, role: 'unclassifiedIncome' })), reason: { code: 'UNCLASSIFIED_PROJECT_INCOME', text: 'Доход без клиентской классификации и без типизированного FinanceCashDocument не растворён в нуле.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить назначение дохода; не переклассифицировать автоматически.' } }))

      // INV-04 — recognized revenue − net receipts = receivable − clientAdvance.
      const expectedGap = revenue - net
      const actualGap = finC4 ? finC4.receivable - finC4.advance : null
      if (!current) push(baseFinding('INV-04', p, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected: expectedGap, actual: null, registryRefs: refs2.concat(refs3), reason: { code: 'HISTORICAL_FIN_C4_POSITION_NOT_AVAILABLE', text: 'Историческая FIN-C.4 позиция не хранится; PASS/VIOLATION по текущей позиции запрещены.' } }))
      else if (revenue < 0n) push(baseFinding('INV-04', p, period, 'VIOLATION', 'CRITICAL', { expected: expectedGap, actual: actualGap, registryRefs: refs2.concat(refs3), reason: { code: 'NEGATIVE_RECOGNIZED_REVENUE', text: 'Отрицательная признанная выручка требует FIN-D корректировки/диагностики.' }, remediation: { mode: 'FIN_D_CORRECTION', text: 'Проверить корректирующие документы FIN-D; автоматически не сторнировать.' } }))
      else if (actualGap == null) push(baseFinding('INV-04', p, period, 'INSUFFICIENT_DATA', 'HIGH', { registryRefs: refs2.concat(refs3), reason: { code: 'FIN_C4_PROJECTION_UNAVAILABLE', text: 'Авторитетная FIN-C.4 проекция в снимке недоступна.' } }))
      else if (actualGap !== expectedGap) push(baseFinding('INV-04', p, period, 'VIOLATION', 'HIGH', { expected: expectedGap, actual: actualGap, registryRefs: refs2.concat(refs3), reason: { code: 'FIN_C4_RECEIVABLE_MISMATCH', text: 'Признанная выручка минус чистые поступления не совпали с независимой FIN-C.4 позицией в том же снимке.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить FIN-C.4 позицию и регистры.' } }))
      else push(baseFinding('INV-04', p, period, 'PASS', 'INFO', { expected: expectedGap, actual: actualGap, registryRefs: refs2.concat(refs3) }))

      // INV-05 — credit remaining/status.
      const credits = await tx.financeCredit.findMany({ where: { projectId: p.id, createdAt: { lt: upper } }, select: { id: true, originalKopecks: true, remainingKopecks: true, status: true, kind: true } })
      if (!credits.length) na('INV-05', p, 'У проекта нет FinanceCredit.')
      for (const c of credits) {
        const allMvs = await tx.financeCreditMovement.findMany({ where: { creditId: c.id }, select: { id: true, kind: true, amountKopecks: true, businessDate: true } })
        const mvs = current ? allMvs : allMvs.filter(m => m.businessDate < upper)
        const sum = (kind: string) => mvs.filter(m => m.kind === kind).reduce((s, m) => s + m.amountKopecks, 0n)
        const expected = creditRemaining({ originalKopecks: c.originalKopecks, offsetKopecks: sum('OFFSET'), refundKopecks: sum('REFUND'), releaseKopecks: sum('RELEASE') })
        const refs = [{ registry: 'FinanceCredit', id: c.id, role: 'credit' }, ...mvs.map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: m.kind }))]
        const actualStatusBad = expected < 0n || (expected === 0n && c.status !== 'CLOSED') || (expected > 0n && c.status === 'CLOSED')
        if (!current) push(baseFinding('INV-05', p, period, 'HISTORICAL_LIMITATION', 'HIGH', { expected, actual: null, registryRefs: refs, reason: { code: 'HISTORICAL_CREDIT_BALANCE_NOT_STORED', text: 'Исторический remaining на дату не хранится; показан расчёт по движениям до asOf, без сравнения с текущим FinanceCredit.' } }))
        else if (actualStatusBad || expected !== c.remainingKopecks) push(baseFinding('INV-05', p, period, 'VIOLATION', 'HIGH', { expected, actual: c.remainingKopecks, registryRefs: refs, reason: { code: actualStatusBad ? 'CREDIT_STATUS_OR_NEGATIVE_REMAINING' : 'CREDIT_REMAINING_MISMATCH', text: 'Остаток/статус FinanceCredit не соответствуют движениям OFFSET/REFUND/RELEASE.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Диагностировать credit/movements; не изменять строки автоматически.' } }))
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
      const protectedStages = protectedReceipts && stageIds.length
        ? await tx.$queryRaw<{ stage_id: string; boundary_at: Date; opening_kopecks: bigint;
          verified_net_delta_kopecks: bigint; verified_from_start: boolean; reconciled: boolean; historical_unverified: boolean }[]>`
          SELECT stage_id,boundary_at,opening_kopecks,verified_net_delta_kopecks::bigint,
            verified_from_start,reconciled,historical_unverified FROM crm_finance_guard.stage_received_integrity
          WHERE stage_id IN (SELECT id FROM "ProjectPayment" WHERE "projectId"=${p.id})`
        : []
      const integrityByStage = new Map(protectedStages.map(row => [row.stage_id, row]))
      for (const s of stages) {
        const offset = offsetRows.filter(m => m.targetPaymentId === s.id).reduce((sum, m) => sum + m.amountKopecks, 0n)
        const release = releaseRows.filter(m => m.targetPaymentId === s.id).reduce((sum, m) => sum + m.amountKopecks, 0n)
        const direct = toKopecks(s.receivedAmount), planned = toKopecks(s.plannedAmount)
        const coverage = direct + offset - release
        const integrity = integrityByStage.get(s.id)
        const unverified = protectedReceipts ? !integrity || integrity.historical_unverified
          : refundRows.some(r => r.targetPaymentId === s.id) || release > 0n
        const receiptIntegrity = integrity ? { boundaryAt: integrity.boundary_at.toISOString(),
          openingKopecks: integrity.opening_kopecks.toString(), verifiedNetDeltaKopecks: integrity.verified_net_delta_kopecks.toString(),
          verifiedFromStart: integrity.verified_from_start } : undefined
        const refs: RegistryRef[] = [{ registry: 'ProjectPayment', id: s.id, role: 'stage' }, ...offsetRows.filter(m => m.targetPaymentId === s.id).map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: 'OFFSET' })), ...releaseRows.filter(m => m.targetPaymentId === s.id).map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: 'RELEASE' })), ...refundRows.filter(r => r.targetPaymentId === s.id).map(r => ({ registry: 'ProjectPaymentRefund', id: r.id, role: 'ALLOCATION' }))]
        const expectedStatus = coverage <= 0n ? 'planned' : coverage >= planned ? 'paid' : 'partial'
        const receivedAtBad = expectedStatus === 'paid' ? s.receivedAt == null : s.receivedAt != null
        const formalBad = coverage < 0n || s.status !== expectedStatus || receivedAtBad
        if (!current) push(baseFinding('INV-09', p, period, 'HISTORICAL_LIMITATION', 'HIGH', { expected: null, actual: null, registryRefs: refs, integrityUnverified: unverified, reason: { code: 'HISTORICAL_STAGE_STATE_NOT_STORED', text: 'Прошлое состояние ProjectPayment/статуса/receivedAt не хранится; текущее состояние нельзя сравнивать с историческим периодом.' }, limitations: ['Для исторического среза доступны только текущие status/receivedAmount; PASS не заявляется.'] }))
        else if (protectedReceipts && (!integrity || !integrity.reconciled)) push(baseFinding('INV-09', p, period, 'VIOLATION', 'HIGH', {
          expected: integrity ? integrity.opening_kopecks + integrity.verified_net_delta_kopecks : null, actual: direct,
          registryRefs: refs, integrityUnverified: true, receiptIntegrity,
          reason: { code: 'RECEIPT_PROVENANCE_MISMATCH', text: 'Фактические поступления не совпадают с начальным остатком и подтверждёнными изменениями.' },
          remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить защищённый журнал и начальный остаток этапа.' },
        }))
        else if (formalBad) push(baseFinding('INV-09', p, period, 'VIOLATION', 'HIGH', { expected: coverage, actual: direct + (nets.get(s.id) ?? 0n), registryRefs: refs, integrityUnverified: unverified, receiptIntegrity, reason: { code: 'STAGE_COVERAGE_STATUS_MISMATCH', text: `Покрытие этапа требует статус ${expectedStatus}${expectedStatus === 'paid' ? ' с receivedAt' : ' без receivedAt'}; фактически ${s.status}.` }, remediation: { mode: 'MANUAL_REVIEW', text: 'Не изменять receivedAmount вручную; проверить историю платежей/возвратов.' } }))
        else if (unverified) push(baseFinding('INV-09', p, period, 'HISTORICAL_LIMITATION', 'HIGH', { expected: coverage, actual: direct + (nets.get(s.id) ?? 0n), registryRefs: refs, integrityUnverified: true, receiptIntegrity, reason: { code: 'REFUND_ALLOCATION_HISTORY_INTEGRITY_UNVERIFIED', text: protectedReceipts
          ? 'Изменения после установки защиты сверены. Начальная история этапа не подтверждена.'
          : 'Есть история возвратов/RELEASE; открытый C6-SEC-01 не позволяет подтвердить целостность журнала распределений — PASS запрещён.' }, remediation: { mode: 'MANUAL_REVIEW', text: protectedReceipts
          ? 'Проверить документы, сформировавшие начальный остаток этапа.'
          : 'Отдельно подтвердить/закрыть C6-SEC-01; до этого не считать INV-09 безусловно PASS.' }, limitations: protectedReceipts ? ['История до границы защищённого учёта не проверена.'] : ['C6-SEC-01 OPEN'] }))
        else push(baseFinding('INV-09', p, period, 'PASS', 'INFO', { expected: coverage, actual: direct + (nets.get(s.id) ?? 0n), registryRefs: refs, receiptIntegrity }))
      }

      // INV-10 — refund document amount = direct allocations + REFUND movements; historical refund docs unverified until C6-SEC-01.
      const clientRefundDocs = await tx.financeCashDocument.findMany({ where: { projectId: p.id, kind: 'CLIENT_REFUND', businessDate: { lt: upper, ...(pStart ? { gte: pStart } : {}) } }, select: { id: true, amountKopecks: true, businessDate: true } })
      const protectedRefunds = protectedReceipts && clientRefundDocs.length
        ? await tx.$queryRaw<{ cash_document_id: string; historical_unverified: boolean }[]>`
          SELECT cash_document_id,historical_unverified FROM crm_finance_guard.refund_document_integrity WHERE project_id=${p.id}`
        : []
      const protectedRefundById = new Map(protectedRefunds.map(row => [row.cash_document_id, row]))
      if (!clientRefundDocs.length) na('INV-10', p, 'У проекта нет CLIENT_REFUND документов.')
      for (const d of clientRefundDocs) {
        const alloc = await tx.projectPaymentRefund.findMany({ where: { cashDocumentId: d.id }, select: { id: true, amountKopecks: true } })
        const moves = await tx.financeCreditMovement.findMany({ where: { cashDocumentId: d.id, kind: 'REFUND' }, select: { id: true, amountKopecks: true } })
        const actual = refundDocumentExpected({ directAllocationsKopecks: alloc.reduce((s, a) => s + a.amountKopecks, 0n), creditRefundsKopecks: moves.reduce((s, m) => s + m.amountKopecks, 0n) })
        const refs = [{ registry: 'FinanceCashDocument', id: d.id, role: 'CLIENT_REFUND' }, ...alloc.map(a => ({ registry: 'ProjectPaymentRefund', id: a.id, role: 'ALLOCATION' })), ...moves.map(m => ({ registry: 'FinanceCreditMovement', id: m.id, role: 'REFUND' }))]
        if (!current) push(baseFinding('INV-10', p, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected: d.amountKopecks, actual: null, registryRefs: refs, integrityUnverified: true, reason: { code: 'HISTORICAL_REFUND_DISTRIBUTION_NOT_STORED', text: 'Исторический срез распределений/движений возврата не подтверждает текущую сумму; PASS не заявляется.' }, limitations: ['C6-SEC-01 OPEN; исторический INV-10 не PASS.'] }))
        else if (actual !== d.amountKopecks) push(baseFinding('INV-10', p, period, 'VIOLATION', 'HIGH', { expected: d.amountKopecks, actual, registryRefs: refs, integrityUnverified: true, reason: { code: 'REFUND_DOCUMENT_ALLOCATION_SUM_MISMATCH', text: 'Сумма распределений возврата не равна сумме документа возврата.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Не исправлять документы автоматически; проверить движения/распределения.' } }))
        else if (protectedReceipts && protectedRefundById.get(d.id)?.historical_unverified === false)
          push(baseFinding('INV-10', p, period, 'PASS', 'INFO', { expected: d.amountKopecks, actual, registryRefs: refs }))
        else push(baseFinding('INV-10', p, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected: d.amountKopecks, actual, registryRefs: refs, integrityUnverified: true, reason: { code: 'REFUND_ALLOCATION_HISTORY_INTEGRITY_UNVERIFIED', text: protectedReceipts
          ? 'Сумма сходится. Возврат связан с историей до границы защищённого учёта.'
          : 'Формальная сумма сходится, но целостность истории распределений не подтверждена из-за открытого C6-SEC-01.' }, remediation: { mode: 'MANUAL_REVIEW', text: protectedReceipts
          ? 'Проверить исходные исторические документы возврата.'
          : 'Подтвердить/закрыть C6-SEC-01; до этого не считать исторический возврат безусловно PASS.' }, limitations: protectedReceipts ? ['Историческая целостность не подтверждена.'] : ['C6-SEC-01 OPEN'] }))
      }
    }

    // Company-wide balance registers INV-06..INV-08. Project scope does not evaluate warehouse pools (no project owner per pool).
    if (options.projectId) {
      if (!requested || requested.has('INV-06')) na('INV-06', projects[0], 'INV-06 — складской пул по WarehouseItem; запрошен проектный scope.')
    } else {
      if (need('INV-06')) {
      const valuations = await tx.inventoryValuation.findMany({ include: { ledgerRows: { orderBy: [{ businessDate: 'asc' }, { sequence: 'asc' }] } }, orderBy: { id: 'asc' } })
      if (!valuations.length) na('INV-06', null, 'Нет InventoryValuation.')
      for (const v of valuations) {
        if (v.status !== 'ACTIVE') { na('INV-06', null, `Позиция ${v.warehouseItemId}: valuation ${v.status} — вне объектов INV-06.`); continue }
        const rows = v.ledgerRows, upTo = rows.filter(r => r.businessDate < upper)
        const opening = pStart ? rows.filter(r => r.businessDate < pStart).reduce((s, r) => s + r.valueDeltaKopecks, 0n) : 0n
        const periodDelta = (pStart ? upTo.filter(r => r.businessDate >= pStart) : upTo).reduce((s, r) => s + r.valueDeltaKopecks, 0n)
        const expectedClosing = opening + periodDelta
        const actualClosing = current ? v.valueKopecks : (upTo.length ? upTo[upTo.length - 1].valueAfterKopecks : opening)
        const totalDelta = rows.reduce((s, r) => s + r.valueDeltaKopecks, 0n)
        const storedEq = !current || totalDelta === v.valueKopecks
        // C62-R04: quantity micros are reconciled independently (same opening/period/delta rule).
        const qOpening = pStart ? rows.filter(r => r.businessDate < pStart).reduce((s, r) => s + r.quantityDeltaMicros, 0n) : 0n
        const qDelta = (pStart ? upTo.filter(r => r.businessDate >= pStart) : upTo).reduce((s, r) => s + r.quantityDeltaMicros, 0n)
        const qExpectedClosing = qOpening + qDelta
        const qActualClosing = current ? v.quantityMicros : (upTo.length ? upTo[upTo.length - 1].quantityAfterMicros : qOpening)
        const qStoredEq = !current || rows.reduce((s, r) => s + r.quantityDeltaMicros, 0n) === v.quantityMicros
        const qtyBad = qExpectedClosing !== qActualClosing || !qStoredEq
        const refs = [{ registry: 'InventoryValuation', id: v.id, role: 'valuation' }, ...upTo.map(r => ({ registry: 'InventoryValuationLedger', id: r.id, role: r.kind }))]
        if (!rows.length || (!current && !upTo.length)) push(baseFinding('INV-06', null, period, 'INSUFFICIENT_DATA', 'HIGH', { registryRefs: [{ registry: 'InventoryValuation', id: v.id, role: 'valuation' }], reason: { code: 'NO_VALUATION_LEDGER_ROWS', text: 'Активная valuation без строк журнала на отчётную дату — недостаточно данных.' } }))
        else if (qtyBad || expectedClosing !== actualClosing || !storedEq) push(baseFinding('INV-06', null, period, 'VIOLATION', 'HIGH', { expected: expectedClosing, actual: actualClosing, expectedQuantityMicros: qExpectedClosing, actualQuantityMicros: qActualClosing, registryRefs: refs, reason: { code: qtyBad ? 'INVENTORY_QUANTITY_MISMATCH' : storedEq ? 'INVENTORY_CLOSING_MISMATCH' : 'INVENTORY_STORED_POOL_MISMATCH', text: `Складской остаток не совпадает с историческими дельтами (OPENING учитывается один раз; quantityExpected=${qExpectedClosing}, quantityActual=${qActualClosing}, qStoredEq=${qStoredEq}).` }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить InventoryValuationLedger; автоматически не корректировать.' } }))
        else push(baseFinding('INV-06', null, period, 'PASS', 'INFO', { expected: expectedClosing, actual: actualClosing, expectedQuantityMicros: qExpectedClosing, actualQuantityMicros: qActualClosing, registryRefs: refs }))
      }

      }

      // INV-07 — WIP opening + ISSUE − outflows = closing; lots remaining are actual for current all-time.
      if (need('INV-07')) {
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
    }

    // INV-08 — performer liabilities; also evaluated for project scope where applicable.
    if (need('INV-08')) {
    const liabilities = await tx.performerLiability.findMany({ where: { ...(options.projectId ? { costEvent: { projectId: options.projectId } } : {}), createdAt: { lt: upper } }, include: { ledgerRows: { orderBy: [{ sequence: 'asc' }] } }, orderBy: { id: 'asc' } })
    if (!liabilities.length) na('INV-08', projects[0] ?? null, 'Нет PerformerLiability в области.')
    for (const l of liabilities) {
      const ledgerRows = current ? l.ledgerRows : l.ledgerRows.filter(r => r.businessDate < upper)
      const expected = performerOutstandingFromLedger(ledgerRows.map(r => r.amountKopecks))
      const actual = l.outstandingKopecks
      const statusBad = (expected === 0n && l.status !== 'SETTLED') || (expected > 0n && l.status === 'SETTLED') || expected < 0n
      const refs = [{ registry: 'PerformerLiability', id: l.id, role: 'liability' }, ...ledgerRows.map(r => ({ registry: 'PerformerLiabilityLedger', id: r.id, role: r.kind }))]
      if (!current) push(baseFinding('INV-08', null, period, 'HISTORICAL_LIMITATION', 'MEDIUM', { expected, actual: null, registryRefs: refs, reason: { code: 'HISTORICAL_LIABILITY_STATUS_NOT_STORED', text: 'Исторический status/outstanding не хранится; показан ledger до asOf без сравнения с текущим.' } }))
      else if (expected !== actual || statusBad) push(baseFinding('INV-08', null, period, 'VIOLATION', 'HIGH', { expected, actual, registryRefs: refs, reason: { code: 'PERFORMER_LIABILITY_MISMATCH', text: 'Outstanding/status обязательства не соответствуют ledger.' }, remediation: { mode: 'MANUAL_REVIEW', text: 'Проверить PerformerLiabilityLedger; автоматически не править.' } }))
      else push(baseFinding('INV-08', null, period, 'PASS', 'INFO', { expected, actual, registryRefs: refs }))
    }
    }

    findings.sort((a, b) => `${a.code}\u0000${a.projectId ?? ''}\u0000${a.period ?? ''}\u0000${a.reason?.code ?? ''}`.localeCompare(`${b.code}\u0000${b.projectId ?? ''}\u0000${b.period ?? ''}\u0000${b.reason?.code ?? ''}`))
    assertNoUnverifiedPass(findings)
    return { findings }
  }, { isolationLevel: 'RepeatableRead', timeout: 30000 })

  if (!result) return null
  const page = result.findings.slice(offset, offset + limit)
  return {
    schemaVersion: 1,
    asOf,
    period,
    snapshot: { isolation: 'RepeatableRead', readOnly: true, queriedAt: new Date().toISOString() },
    scope: options.projectId ? { kind: 'PROJECT', id: options.projectId } : { kind: 'COMPANY' },
    summary: summarize(page),
    totalSummary: summarize(result.findings),
    pagination: { limit, offset, totalFindings: result.findings.length },
    findings: page,
  }
}
