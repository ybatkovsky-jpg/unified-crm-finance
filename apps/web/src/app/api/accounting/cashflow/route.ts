/**
 * GET /api/accounting/cashflow?period=
 *
 * ДДС (движение денежных средств) — план/факт по месяцам периода. ACCT-04.
 * Отличие от P&L: привязка к моменту движения денег (не начислению).
 *
 * План — CashFlowPayment(status in planned/scheduled), по дате платежа.
 * Факт — Transaction(status=confirmed), по дате проводки.
 * Разбивка по месяцам: приток (income) / отток (expense), сальдо.
 *
 * period по умолчанию — текущий квартал.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { prisma } from '../../../../lib/db/prisma'
import { parsePeriodToDateRange, monthsInRange } from '../../../../lib/periods'
import {toKopecks,fromKopecks,sumKopecks} from '@/lib/finance/money'

const now0 = () => new Date()

function defaultQuarterPeriod(): string {
  const d = now0()
  const q = Math.floor(d.getMonth() / 3) + 1
  return `${d.getFullYear()}-Q${q}`
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const denied = requireSectionAccess(await getSession(), 'accounting')
    if (denied) return denied

    const searchParams = request.nextUrl.searchParams
    const period = searchParams.get('period') ?? defaultQuarterPeriod()

    const asOf=new Date()
    const range = parsePeriodToDateRange(period,asOf)
    if (!range) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'Unsupported period format' },
        { status: 400 }
      )
    }

    const months = monthsInRange(period,asOf)

    // --- План: плановые/запланированные платежи ---
    const plannedPayments = await prisma.cashFlowPayment.findMany({
      where: {
        status: { in: ['planned', 'scheduled'] },
        date: { gte: range.start, lte: range.end },
      },
      select: { type: true, amount: true, date: true },
    })

    // --- Факт: подтверждённые транзакции ---
    const actualTxs = await prisma.transaction.findMany({
      where: {
        deletedAt: null,
        status: 'confirmed',
        date: { gte: range.start, lte: range.end },
      },
      select: { type: true, amount: true, date: true },
    })

    const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

    // По месяцам: { planned: {in,out}, actual: {in,out} }
    type Bucket = { plannedIn: bigint; plannedOut: bigint; actualIn: bigint; actualOut: bigint }
    const buckets = new Map<string, Bucket>()
    for (const m of months) {
      buckets.set(m, { plannedIn: 0n, plannedOut: 0n, actualIn: 0n, actualOut: 0n })
    }

    const touch = (key: string): Bucket => {
      let b = buckets.get(key)
      if (!b) {
        b = { plannedIn: 0n, plannedOut: 0n, actualIn: 0n, actualOut: 0n }
        buckets.set(key, b)
      }
      return b
    }

    for (const p of plannedPayments) {
      const b = touch(monthKey(p.date))
      if (p.type === 'income') b.plannedIn += toKopecks(p.amount)
      else b.plannedOut += toKopecks(p.amount)
    }
    for (const t of actualTxs) {
      const b = touch(monthKey(t.date))
      if (t.type === 'income') b.actualIn += toKopecks(t.amount)
      else b.actualOut += toKopecks(t.amount)
    }

    const monthly = months.map((m) => {
      const b = buckets.get(m)!
      return {
        month: m,
        planned: { income: fromKopecks(b.plannedIn), expense: fromKopecks(b.plannedOut), net: fromKopecks(b.plannedIn - b.plannedOut) },
        actual: { income: fromKopecks(b.actualIn), expense: fromKopecks(b.actualOut), net: fromKopecks(b.actualIn - b.actualOut) },
      }
    })

    const totals=months.map(m=>buckets.get(m)!)
    const totalPlannedIn = sumKopecks(totals,b=>b.plannedIn)
    const totalPlannedOut = sumKopecks(totals,b=>b.plannedOut)
    const totalActualIn = sumKopecks(totals,b=>b.actualIn)
    const totalActualOut = sumKopecks(totals,b=>b.actualOut)

    return NextResponse.json({
      data: {
        period,
        range: { start: range.start, end: range.end },
        monthly,
        summary: {
          planned: {
            income: fromKopecks(totalPlannedIn),
            expense: fromKopecks(totalPlannedOut),
            net: fromKopecks(totalPlannedIn - totalPlannedOut),
          },
          actual: {
            income: fromKopecks(totalActualIn),
            expense: fromKopecks(totalActualOut),
            net: fromKopecks(totalActualIn - totalActualOut),
          },
          monthCount: monthly.length,
        },
      },
    })
  } catch (error) {
    console.error('Failed to compute cashflow:', error)
    return NextResponse.json(
      { error: 'Failed to compute cashflow', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
