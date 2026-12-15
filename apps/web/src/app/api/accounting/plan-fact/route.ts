/**
 * GET /api/accounting/plan-fact?period=&scope=
 *
 * План/факт по статьям расходов и периодам. ACCT-03.
 *
 * План — Budget (projectId = null для орг-плана; если scope=project — проектные).
 * Факт — Transaction(type=expense), GROUP BY categoryId.
 * По каждой статье: план | факт | отклонение | %.
 *
 * Параметры:
 *   period — "2026-01" / "2026-Q1" / "2026" (по умолчанию текущий месяц)
 *   scope  — "org" (по умолчанию, постоянные расходы) | "project" (требует projectId)
 *   projectId — для scope=project
 */

import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { Prisma } from '@prisma/client'
import { prisma } from '../../../../lib/db/prisma'
import { parsePeriodToDateRange } from '../../../../lib/periods'
import { validBudgetPeriod } from '@/lib/db/budget-validation'
import {toKopecks,fromKopecks,sumKopecks,percent} from '@/lib/finance/money'
import {budgetWindow,effectiveBudget,budgetMeta} from '@/lib/finance/effective-budget'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const denied = requireSectionAccess(await getSession(), 'accounting')
    if (denied) return denied

    const searchParams = request.nextUrl.searchParams
    const scope = searchParams.get('scope') ?? 'org'
    const projectId = searchParams.get('projectId')

    // period по умолчанию — текущий месяц (план ведётся помесячно).
    const now = new Date()
    const period = searchParams.get('period')
      ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`

    const range = validBudgetPeriod(period) ? parsePeriodToDateRange(period) : null
    if (!range) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'Unsupported period format' },
        { status: 400 }
      )
    }

    if (!['org','project'].includes(scope)) return NextResponse.json({ error: 'Validation failed', message: 'Некорректный scope' }, { status: 400 })
    const isOrg = scope === 'org'

    // --- План ---
    const budgetWhere: Prisma.BudgetWhereInput = { Category: { type: 'expense' } }
    if (isOrg) {
      budgetWhere.projectId = null
    } else {
      if (!projectId) {
        return NextResponse.json(
          { error: 'Validation failed', message: 'projectId is required for scope=project' },
          { status: 400 }
        )
      }
      budgetWhere.projectId = projectId
      budgetWhere.Project={deletedAt:null}
    }

    const planBudgets = await prisma.budget.findMany({
      where: budgetWhere,
      include: { Category: { select: { id: true, name: true, order: true } } },
    })

    const plan=effectiveBudget(planBudgets,budgetWindow(period,now)!.months)
    const plannedByCategory=new Map<string,bigint>()
    for(const share of plan.allocations)plannedByCategory.set(share.categoryId,(plannedByCategory.get(share.categoryId)??0n)+share.amount)
    // --- Факт (расходы за период) ---
    const txWhere: Record<string, unknown> = {
      deletedAt: null,
      status: 'confirmed',
      type: 'expense',
      date: { gte: range.start, lte: range.end },
    }
    if (isOrg) {
      txWhere.projectId = null
    } else {
      txWhere.projectId = projectId
      txWhere.Project={deletedAt:null}
    }

    const actualTxs = await prisma.transaction.findMany({
      where: txWhere,
      select: { categoryId: true, amount: true, Category: { select: { name: true } } },
    })

    const actualByCategory = new Map<string, { amount: bigint; count: number }>()
    for (const t of actualTxs) {
      const e = actualByCategory.get(t.categoryId) ?? { amount: 0n, count: 0 }
      e.amount += toKopecks(t.amount)
      e.count += 1
      actualByCategory.set(t.categoryId, e)
    }

    // --- Объединение план + факт по статьям ---
    const seen = new Set<string>()
    const rows: Array<{
      categoryId: string
      categoryName: string
      planned: number
      actual: number
      variance: number
      percentUsed: number
      transactionCount: number
    }> = []

    for (const [categoryId,planned] of plannedByCategory) {
      const b=planBudgets.find(b=>b.categoryId===categoryId)!
      seen.add(b.categoryId)
      const actual = actualByCategory.get(b.categoryId)?.amount ?? 0n
      rows.push({
        categoryId: b.categoryId,
        categoryName: b.Category.name,
        planned:fromKopecks(planned),
        actual:fromKopecks(actual),
        variance:fromKopecks(planned - actual),
        percentUsed:percent(actual,planned),
        transactionCount: actualByCategory.get(b.categoryId)?.count ?? 0,
      })
    }

    // Статьи с фактом, но без плана (перерасход вне плана).
    for (const [categoryId, e] of actualByCategory) {
      if (seen.has(categoryId)) continue
      const name = actualTxs.find((t) => t.categoryId === categoryId)?.Category.name ?? '—'
      rows.push({
        categoryId,
        categoryName: name,
        planned: 0,
        actual: fromKopecks(e.amount),
        variance: fromKopecks(-e.amount),
        percentUsed: 0,
        transactionCount: e.count,
      })
    }

    rows.sort((a, b) => a.categoryName.localeCompare(b.categoryName, 'ru'))

    const totalPlanned = sumKopecks(rows,r=>toKopecks(r.planned))
    const totalActual = sumKopecks(rows,r=>toKopecks(r.actual))

    return NextResponse.json({
      data: {
        scope: isOrg ? 'org' : 'project',
        projectId: isOrg ? null : projectId,
        period,
        range: { start: range.start, end: range.end },
        rows,
        budgetPlan:budgetMeta(plan),
        summary: {
          totalPlanned:fromKopecks(totalPlanned),
          totalActual:fromKopecks(totalActual),
          totalVariance:fromKopecks(totalPlanned - totalActual),
          percentUsed:percent(totalActual,totalPlanned),
          rowCount: rows.length,
        },
      },
    })
  } catch (error) {
    console.error('Failed to compute plan/fact:', error)
    return NextResponse.json(
      { error: 'Failed to compute plan/fact', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
