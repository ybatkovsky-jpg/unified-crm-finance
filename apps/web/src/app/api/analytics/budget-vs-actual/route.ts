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
import {validReportPeriod} from '@/lib/periods'
import {budgetWindow,compareBudgetRows,budgetMeta} from '@/lib/finance/effective-budget'
import {fromKopecks} from '@/lib/finance/money'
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
    const period=searchParams.get('period')??'all'
    if(!validReportPeriod(period,true))return NextResponse.json({error:'Validation failed',message:'Unsupported period format'},{status:400})
    const window=budgetWindow(period)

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
      where: { projectId, deletedAt: null, status: 'confirmed', ...(window?{date:{gte:window.range.start,lte:window.range.end}}:{}) },
      select: { projectId:true,categoryId: true, amount: true, date: true,type:true },
    })

    const comparison=compareBudgetRows(budgets,allTx,window?.months)
    const data=comparison.rows.map(row=>{
      const budget=budgets.find(b=>b.id===row.budgetId)!
      return {...row,categoryId:budget.categoryId,categoryName:budget.Category.name,categoryType:budget.Category.type,period:budget.period,overBudget:budget.Category.type==='expense'&&row.actual>row.budgeted}
    })
    // No all-time plan/fact ratio: row allocations are only comparable in covered months.
    // Unbudgeted actuals are separate and counted once, not assigned to a broader overridden row.
    const byType=['income','expense'].map(type=>{
      const ids=new Set(budgets.filter(b=>b.Category.type===type).map(b=>b.id))
      const planned=comparison.plan.allocations.filter(s=>ids.has(s.budgetId)).reduce((sum,s)=>sum+s.amount,0n)
      const allocated=[...comparison.actualByBudget].filter(([id])=>ids.has(id)).reduce((sum,[,amount])=>sum+amount,0n)
      const unallocated=comparison.unallocatedByType.get(type)?.amount??0n
      return {type,planned:fromKopecks(planned),allocatedActual:fromKopecks(allocated),unallocatedActual:fromKopecks(unallocated),totalActual:window?fromKopecks(allocated+unallocated):null,variance:window?fromKopecks(planned-allocated-unallocated):null}
    })
    return NextResponse.json({data,summary:{period,basis:window?'selected_calendar_months':'budget_covered_months_only',plan:budgetMeta(comparison.plan),byType,unallocatedActual:fromKopecks(comparison.unallocated.amount),unallocatedTransactionCount:comparison.unallocated.count}})
  } catch (error) {
    console.error('Failed to compute budget vs actual:', error)
    return NextResponse.json(
      { error: 'Failed to compute analytics', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
