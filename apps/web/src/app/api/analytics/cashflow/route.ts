/**
 * GET /api/analytics/cashflow
 *
 * Cash flow projection: upcoming planned + scheduled payments.
 * Query params: projectId (optional), months (default: 6)
 *
 * Returns: monthly cash flow forecast with incoming/outgoing totals.
 *
 * RBAC: не-viewAllProjects видят только свои проекты (PLAT-03..05 RBAC fix).
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import {toKopecks,fromKopecks} from '@/lib/finance/money'
import { getSession } from '@/lib/auth/session'
import { hasSection } from '@/lib/auth/roles'
import { analyticsManagerScope } from '@/lib/auth/analytics-rbac'
import { canRecordFinance } from '@/lib/auth/permissions'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!hasSection(session.roleCodes, 'analytics') || !hasSection(session.roleCodes, 'finance')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const searchParams = request.nextUrl.searchParams
    const projectId = searchParams.get('projectId')
    const rawMonths=searchParams.get('months')??'6'
    const months=Number(rawMonths)
    if(!/^\d+$/.test(rawMonths)||!Number.isInteger(months)||months<1||months>36)return NextResponse.json({error:'Validation failed'},{status:400})

    // RBAC: не-viewAllProjects — только свои проекты.
    const managerScope = analyticsManagerScope(session)

    const now = new Date()
    const startDate=new Date(now.getFullYear(),now.getMonth(),now.getDate())
    const endDate = new Date(now.getFullYear(), now.getMonth() + months, 1)

    const where: Record<string, unknown> = {
      status: { in: ['planned', 'scheduled'] },
      date: { gte: startDate, lt: endDate },
    }

    if (projectId) {
      where.projectId = projectId
    }

    // RBAC: фильтр по менеджеру через связь Project.
    const projectScope={deletedAt:null,...(managerScope?{managerId:managerScope}:{})}
    if(managerScope||!canRecordFinance(session))where.Project=projectScope
    else where.OR=[{projectId:null},{Project:projectScope}]

    const payments = await prisma.cashFlowPayment.findMany({
      where,
      include: {
        Counterparty: { select: { id: true, name: true } },
        Project: { select: { id: true, name: true } },
      },
      orderBy: { date: 'asc' },
    })

    // Group by month
    const monthly: Record<string, { income: bigint; expense: bigint; payments: typeof payments }> = {}

    for (const p of payments) {
      const key = `${p.date.getFullYear()}-${String(p.date.getMonth() + 1).padStart(2, '0')}`
      if (!monthly[key]) monthly[key] = { income: 0n, expense: 0n, payments: [] }
      if (p.type === 'income') monthly[key].income += toKopecks(p.amount)
      else monthly[key].expense += toKopecks(p.amount)
      monthly[key].payments.push(p)
    }

    const data = Object.entries(monthly).map(([month, val]) => ({
      month,
      income: fromKopecks(val.income),
      expense: fromKopecks(val.expense),
      netCashFlow: fromKopecks(val.income - val.expense),
      paymentCount: val.payments.length,
    }))

    // Totals
    const totalIncome = payments.filter(p => p.type === 'income').reduce((s, p) => s + toKopecks(p.amount), 0n)
    const totalExpense = payments.filter(p => p.type !== 'income').reduce((s, p) => s + toKopecks(p.amount), 0n)

    return NextResponse.json({
      data,
      summary: {
        totalIncome:fromKopecks(totalIncome),
        totalExpense:fromKopecks(totalExpense),
        netCashFlow:fromKopecks(totalIncome-totalExpense),
        monthCount: data.length,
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
