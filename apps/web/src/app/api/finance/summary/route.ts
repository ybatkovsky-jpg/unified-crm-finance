/**
 * GET /api/finance/summary
 *
 * Aggregated financial summary for the dashboard.
 * Returns: total balance, income vs expense, budget health, upcoming payments.
 * Query params: projectId (optional — scopes to single project)
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '../../../../lib/db/prisma'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite, canRecordFinance } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import {validReportPeriod} from '@/lib/periods'
import {budgetWindow,effectiveBudget,budgetMeta,monthKey} from '@/lib/finance/effective-budget'
import {toKopecks,fromKopecks,percent} from '@/lib/finance/money'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'finance')
    if (denied) return denied
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401})

    const searchParams = request.nextUrl.searchParams
    const projectId = searchParams.get('projectId')
    const now=new Date()
    const period=searchParams.get('period')??monthKey(now)
    if(!validReportPeriod(period,true))return NextResponse.json({error:'Validation failed',message:'Unsupported period format'},{status:400})
    const window=budgetWindow(period,now)

    const projectScope = { deletedAt: null, ...(!canViewAllProjects(session.roleCodes) ? {managerId:session.id} : {}) }
    const scope = canRecordFinance(session) ? {OR:[{projectId:null},{Project:projectScope}]} : {Project:projectScope}
    const txWhere: Record<string, unknown> = { deletedAt: null, ...scope }
    const budgetWhere: Record<string, unknown> = { ...scope, Category:{type:'expense'} }
    const paymentWhere: Record<string, unknown> = { ...scope }

    if (projectId) {
      txWhere.projectId = projectId
      budgetWhere.projectId = projectId
      paymentWhere.projectId = projectId
    }

    // Totals and budget usage use the SAME selected period. Recent and upcoming lists stay independent.
    const reportWhere={...txWhere,...(window?{date:{gte:window.range.start,lte:window.range.end}}:{})}
    // 1. Income vs Expense totals
    const [incomeAgg, expenseAgg] = await Promise.all([
      prisma.transaction.aggregate({
        where: { ...reportWhere, type: 'income', status:'confirmed' },
        _sum: { amount: true },
      }),
      prisma.transaction.aggregate({
        where: { ...reportWhere, type: 'expense', status:'confirmed' },
        _sum: { amount: true },
      }),
    ])

    const totalIncome = incomeAgg._sum.amount ?? 0
    const totalExpense = expenseAgg._sum.amount ?? 0

    // 2. Effective expense budget. No unbounded comparison.
    const budgetRows=window?await prisma.budget.findMany({where:budgetWhere,select:{id:true,projectId:true,categoryId:true,period:true,amount:true}}):[]
    const plan=window?effectiveBudget(budgetRows,window.months):null
    const totalBudgeted=plan?fromKopecks(plan.total):null

    // 3. Upcoming payments (next 30 days)
    const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)

    const upcomingPayments = await prisma.cashFlowPayment.findMany({
      where: {
        ...paymentWhere,
        status: { in: ['planned', 'scheduled'] },
        date: { lte: thirtyDaysFromNow },
      },
      orderBy: { date: 'asc' },
      take: 10,
      include: {
        Counterparty: { select: { id: true, name: true } },
        Project: { select: { id: true, name: true } },
      },
    })

    // 4. Recent transactions
    const recentTransactions = await prisma.transaction.findMany({
      where: txWhere,
      orderBy: { date: 'desc' },
      take: 10,
      include: {
        Category: { select: { id: true, name: true, type: true } },
        Project: { select: { id: true, name: true } },
        Counterparty: { select: { id: true, name: true } },
      },
    })

    // 5. Transaction count by status
    const [confirmedCount, pendingCount] = await Promise.all([
      prisma.transaction.count({ where: { ...txWhere, status: 'confirmed' } }),
      prisma.transaction.count({ where: { ...txWhere, status: 'pending' } }),
    ])

    // 6. Category breakdown (top 5) — один groupBy вместо N+1
    const categories = await prisma.category.findMany({
      where: { isActive: true },
      select: { id: true, name: true, type: true },
    })

    const top5 = categories.slice(0, 5)
    const top5Ids = top5.map((c) => c.id)

    const breakdownRaw = await prisma.transaction.groupBy({
      by: ['categoryId'],
      where: { ...reportWhere, status:'confirmed', categoryId: { in: top5Ids } },
      _sum: { amount: true },
      _count: true,
    })

    const breakdownMap = new Map(breakdownRaw.map((r) => [r.categoryId, r]))
    const categoryBreakdown = top5.map((cat) => {
      const agg = breakdownMap.get(cat.id)
      return {
        categoryId: cat.id,
        categoryName: cat.name,
        type: cat.type,
        totalAmount: Number(agg?._sum.amount ?? 0),
        transactionCount: agg?._count ?? 0,
      }
    })

    return NextResponse.json({
      data: {
        period,
        expenseBasis: 'confirmed_transactions_direct_scope',
        range:window?.range??null,
        totals: {
          income: fromKopecks(toKopecks(totalIncome)),
          expense: fromKopecks(toKopecks(totalExpense)),
          balance: fromKopecks(toKopecks(totalIncome)-toKopecks(totalExpense)),
        },
        budgets: {
          totalBudgeted,
          budgetCount:plan?budgetMeta(plan).effectiveBudgetCount:null,
          budgetHealth:plan&&plan.total>0n?percent(toKopecks(totalExpense),plan.total):null,
          comparisonAvailable:plan!==null,
          plan:plan?budgetMeta(plan):null,
        },
        payments: {
          upcoming: upcomingPayments.map((p) => ({
            id: p.id,
            date: p.date,
            amount: p.amount,
            type: p.type,
            status: p.status,
            description: p.description,
            counterpartyName: p.Counterparty?.name ?? null,
            projectName: p.Project?.name ?? null,
            dueDate: p.dueDate,
          })),
          upcomingTotal: fromKopecks(upcomingPayments.reduce((s, p) => s + toKopecks(p.amount), 0n)),
        },
        transactions: {
          recent: recentTransactions.map((tx) => ({
            id: tx.id,
            date: tx.date,
            amount: tx.amount,
            type: tx.type,
            description: tx.description,
            status: tx.status,
            categoryName: tx.Category?.name ?? null,
            projectName: tx.Project?.name ?? null,
          })),
          confirmed: confirmedCount,
          pending: pendingCount,
          total: confirmedCount + pendingCount,
        },
        categoryBreakdown: categoryBreakdown
          .filter((c) => c.totalAmount > 0)
          .sort((a, b) => b.totalAmount - a.totalAmount),
      },
    })
  } catch (error) {
    console.error('Failed to compute finance summary:', error)
    return NextResponse.json(
      { error: 'Failed to compute summary', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
