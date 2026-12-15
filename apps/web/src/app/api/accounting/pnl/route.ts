/**
 * GET /api/accounting/pnl?period=
 *
 * P&L (прибыли/убытки) организации за период. ACCT-02.
 *
 * Доходы — Transaction(type=income). Расходы — Transaction(type=expense),
 * с разбивкой на постоянные (projectId = null, орг-учёт) и проектные (projectId задан).
 * Группировка по статьям (Category). period через parsePeriodToDateRange.
 *
 * Возвращает: статьи доходов/расходов с суммами, итоги, прибыль/убыток.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { prisma } from '../../../../lib/db/prisma'
import { parsePeriodToDateRange,validReportPeriod } from '../../../../lib/periods'
import {toKopecks,fromKopecks,sumKopecks,percent} from '@/lib/finance/money'

interface ArticleRow {
  categoryId: string
  categoryName: string
  amount: bigint
  transactionCount: number
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const denied = requireSectionAccess(await getSession(), 'accounting')
    if (denied) return denied

    const searchParams = request.nextUrl.searchParams
    const period = searchParams.get('period') ?? '12m'

    if(!validReportPeriod(period,true))return NextResponse.json({error:'Validation failed',message:'Unsupported period format'},{status:400})
    const range = parsePeriodToDateRange(period)

    // Базовый фильтр: подтверждённые, не удалённые транзакции в периоде.
    const where: Record<string, unknown> = { deletedAt: null, status: 'confirmed' }
    if (range) where.date = { gte: range.start, lte: range.end }

    const txs = await prisma.transaction.findMany({
      where,
      select: {
        type: true,
        amount: true,
        projectId: true,
        categoryId: true,
        Category: { select: { id: true, name: true, order: true } },
      },
    })

    // Группировка: доходы / постоянные расходы / проектные расходы — по статьям.
    const incomeMap = new Map<string, ArticleRow>()
    const constantMap = new Map<string, ArticleRow>()
    const projectMap = new Map<string, ArticleRow>()

    for (const t of txs) {
      const key = t.categoryId
      const map = t.type === 'income'
        ? incomeMap
        : t.projectId === null
          ? constantMap
          : projectMap
      let row = map.get(key)
      if (!row) {
        row = {
          categoryId: t.categoryId,
          categoryName: t.Category.name,
          amount: 0n,
          transactionCount: 0,
        }
        map.set(key, row)
      }
      row.amount += toKopecks(t.amount)
      row.transactionCount += 1
    }

    const byOrder = (a: ArticleRow, b: ArticleRow) => a.categoryName.localeCompare(b.categoryName, 'ru')

    const income = [...incomeMap.values()].sort(byOrder)
    const constantExpenses = [...constantMap.values()].sort(byOrder)
    const projectExpenses = [...projectMap.values()].sort(byOrder)

    const totalIncome = sumKopecks(income,r=>r.amount)
    const totalConstant = sumKopecks(constantExpenses,r=>r.amount)
    const totalProject = sumKopecks(projectExpenses,r=>r.amount)
    const totalExpenses = totalConstant + totalProject
    const netProfit = totalIncome - totalExpenses

    // УСН 15% (расчётно): если доход/расход положительный — прикидка налога.
    const usnTaxBase = Math.max(0, fromKopecks(netProfit))
    const usnTax15 = Math.round(usnTaxBase * 0.15)
    const usnTaxMin = Math.round(fromKopecks(totalIncome) * 0.01) // existing indicative estimate; not tax accounting
    const estimatedTax = Math.max(usnTax15, usnTaxMin)

    return NextResponse.json({
      data: {
        period,
        range: range ? { start: range.start, end: range.end } : null,
        income:income.map(r=>({...r,amount:fromKopecks(r.amount)})),
        constantExpenses:constantExpenses.map(r=>({...r,amount:fromKopecks(r.amount)})),
        projectExpenses:projectExpenses.map(r=>({...r,amount:fromKopecks(r.amount)})),
        summary: {
          totalIncome:fromKopecks(totalIncome),
          totalConstantExpenses:fromKopecks(totalConstant),
          totalProjectExpenses:fromKopecks(totalProject),
          totalExpenses:fromKopecks(totalExpenses),
          netProfit:fromKopecks(netProfit),
          marginPct:percent(netProfit,totalIncome),
        },
        // Прикидка налога УСН — ориентир, не финрезультат (учёт в 1С).
        estimatedUsnTax: {
          base: usnTaxBase,
          tax15: usnTax15,
          min1pct: usnTaxMin,
          applicable: estimatedTax,
        },
      },
    })
  } catch (error) {
    console.error('Failed to compute P&L:', error)
    return NextResponse.json(
      { error: 'Failed to compute P&L', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
