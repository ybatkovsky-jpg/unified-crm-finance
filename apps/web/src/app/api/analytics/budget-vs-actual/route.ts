/**
 * GET /api/analytics/budget-vs-actual
 *
 * Compares budgeted amounts vs actual transaction sums per project/period.
 * Query params: projectId (required)
 *
 * Returns: per-budget comparison with budget amount, actual spend, variance.
 *
 * RBAC: не-viewAllProjects видят только свои проекты (PLAT-03..05 RBAC fix).
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { parsePeriodToDateRange } from '@/lib/periods'
import { validBudgetPeriod } from '@/lib/db/budget-validation'
import { getSession } from '@/lib/auth/session'
import { hasSection } from '@/lib/auth/roles'
import { analyticsManagerScope } from '@/lib/auth/analytics-rbac'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!hasSection(session.roleCodes, 'analytics') || !hasSection(session.roleCodes, 'finance')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const searchParams = request.nextUrl.searchParams
    const projectId = searchParams.get('projectId')

    if (!projectId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'projectId is required' },
        { status: 400 }
      )
    }

    // RBAC: не-viewAllProjects — только свои проекты.
    const managerScope = analyticsManagerScope(session)
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { managerId: true, deletedAt: true } })
    if (!project || project.deletedAt || (managerScope && project.managerId !== managerScope)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    // Fetch all budgets for this project
    const budgets = await prisma.budget.findMany({
      where: { projectId },
      include: {
        Category: { select: { id: true, name: true, type: true } },
      },
      orderBy: { period: 'desc' },
    })

    // N+1 fix: batch all transactions for this project, then match in memory.
    const allTx = await prisma.transaction.findMany({
      where: { projectId, deletedAt: null, status: 'confirmed' },
      select: { categoryId: true, amount: true, date: true },
    })

    // For each budget, sum transactions in same category during same period
    const comparison = budgets.map((budget) => {
      const periodDate = validBudgetPeriod(budget.period) ? parsePeriodToDateRange(budget.period) : null

      const actual = allTx
        .filter((tx) => {
          if (tx.categoryId !== budget.categoryId) return false
          if (!periodDate) return false
          const d = new Date(tx.date)
          return d >= periodDate.start && d <= periodDate.end
        })
        .reduce((sum, tx) => sum + Number(tx.amount), 0)

      const variance = Number(budget.amount) - actual

      return {
        budgetId: budget.id,
        categoryId: budget.categoryId,
        categoryName: budget.Category.name,
        categoryType: budget.Category.type,
        period: budget.period,
        budgeted: budget.amount,
        actual,
        variance,
        invalidPeriod: !periodDate,
        overBudget: budget.Category.type === 'expense' && actual > Number(budget.amount),
        percentUsed: Number(budget.amount) > 0 ? Math.round((actual / Number(budget.amount)) * 100) : 0,
      }
    })

    return NextResponse.json({ data: comparison })
  } catch (error) {
    console.error('Failed to compute budget vs actual:', error)
    return NextResponse.json(
      { error: 'Failed to compute analytics', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
