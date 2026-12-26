/**
 * GET /api/analytics/margin
 *
 * Project P&L and margin analysis.
 * Query params: period ("3m","6m","12m","all"), sortBy ("margin","revenue","profit")
 *
 * Returns per-project: revenue, cost, profit, margin%, budget comparison.
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { parsePeriodToDateRange,validReportPeriod } from '@/lib/periods'
import { getSession } from '@/lib/auth/session'
import { analyticsManagerScope } from '@/lib/auth/analytics-rbac'
import { hasSection } from '@/lib/auth/roles'
import { payoutSourceSelect, projectResultKopecks, serializeProjectResult } from '@/lib/finance/project-result'
import {budgetWindow,effectiveBudget,budgetMeta} from '@/lib/finance/effective-budget'
import {fromKopecks,toKopecks,percent,roundRatio} from '@/lib/finance/money'
import { warehouseIssueSelect } from '@/lib/db/warehouse'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!hasSection(session.roleCodes, 'analytics') || !hasSection(session.roleCodes, 'finance')) {
      return NextResponse.json({ error: 'Forbidden', message: 'Отчёт по марже вам недоступен.' }, { status: 403 })
    }

    const searchParams = request.nextUrl.searchParams
    const period = searchParams.get('period') ?? 'all'
    const sortBy = searchParams.get('sortBy') ?? 'profit'
    const limit = Math.max(1, Math.min(100, Number.parseInt(searchParams.get('limit') ?? '', 10) || 20))

    // Parse period date filter (滚动ное окно "3m"/"6m"/"12m" или "all").
    if(!validReportPeriod(period,true))return NextResponse.json({error:'Validation failed',message:'Unsupported period format'},{status:400})
    const now=new Date()
    const range = parsePeriodToDateRange(period,now)
    const window=budgetWindow(period,now)

    // RBAC-fix: не-viewAllProjects видят только свои проекты.
    const managerScope = analyticsManagerScope(session)

    // Fetch projects with their transactions and cost sources
    const projects = await prisma.project.findMany({
      where: { deletedAt: null, ...(managerScope ? { managerId: managerScope } : {}) },
      select: {
        id: true,
        name: true,
        status: true,
        contractAmount: true,
        marginTarget: true,
        WarehouseTransaction: warehouseIssueSelect,
        Transaction: {
          where: { deletedAt: null, status: 'confirmed' },
          select: { type: true, amount: true, date: true, invoiceId: true, source: true, externalId: true, performerPayoutLedger: payoutSourceSelect },
        },
        Budget: {
          where:{Category:{type:'expense'}},
          select: { id:true,projectId:true,amount: true, period: true, categoryId: true },
        },
        // FIN-04: декомпозиция расходов по источникам
        Invoice: { select: {
          id: true, totalAmount: true, paidAt: true, status: true,
          InvoiceItem: { select: { bomItemId: true, quantity: true } },
          Transaction: {
            where: { projectId: null, deletedAt: null, status: 'confirmed', type: 'expense' },
            select: { type: true, amount: true, date: true, invoiceId: true, source: true, externalId: true },
          },
        } },
        Delivery: { select: { id: true, cost: true, status: true, actualDate: true } },
        Installation: { select: { id: true, cost: true, status: true, actualEndDate: true } },
        DesignerBonus: { select: { id: true, amount: true, status: true, paidAt: true } },
      },
    })

    // Compute P&L per project
    const pnlData = projects.map((p) => {
      const result = projectResultKopecks({
        ...p, Transaction: [...p.Transaction, ...p.Invoice.flatMap((invoice) => invoice.Transaction)],
      }, range)
      const plan=window?effectiveBudget(p.Budget,window.months):null
      const totalBudgeted=plan?fromKopecks(plan.total):null
      const budgetUsage=plan&&plan.total>0n?percent(result.expense,plan.total):null
      const directLedger = p.Transaction.filter(t => t.type === 'expense' && (!range || (t.date >= range.start && t.date <= range.end))).reduce((sum,t) => sum + toKopecks(t.amount), 0n)
      const linkedOrgLedger = result.expenseBreakdown.ledger - directLedger
      const operationalAdditions = result.expense - result.expenseBreakdown.ledger

      // FIN-04: порог маржи и флаг низкомаржинальности.
      const marginTargetPct = Math.round((p.marginTarget ?? 0.25) * 100)
      const lowMargin = result.income > 0n && result.margin < marginTargetPct

      return {
        projectId: p.id,
        projectName: p.name,
        status: p.status,
        ...result,
        expenseBridge: { directLedger, linkedOrgLedger, operationalAdditions, managementExpense: result.expense },
        revenue: result.income,
        cost: result.expense,
        marginTargetPct,
        lowMargin,
        budgeted: totalBudgeted,
        budgetUsage,
        budgetPlan:plan?budgetMeta(plan):null,
      }
    })

    const serializeBridge = (b: (typeof pnlData)[number]['expenseBridge']) => ({
      directLedger: fromKopecks(b.directLedger), linkedOrgLedger: fromKopecks(b.linkedOrgLedger),
      operationalAdditions: fromKopecks(b.operationalAdditions), managementExpense: fromKopecks(b.managementExpense),
    })
    const serializeRow = (p: (typeof pnlData)[number]) => {
      const { warehouseIssues, ...result } = serializeProjectResult(p)
      const { warehouseIssues: _internalIssues, ...row } = p
      return { ...row, ...result, revenue: fromKopecks(p.revenue), cost: fromKopecks(p.cost), expenseBridge: serializeBridge(p.expenseBridge) }
    }
    const compareMoney = (a: bigint, b: bigint) => a < b ? -1 : a > b ? 1 : 0
    // Sort
    pnlData.sort((a, b) => {
      switch (sortBy) {
        case 'margin': return b.margin - a.margin
        case 'revenue': return compareMoney(b.revenue, a.revenue)
        default: return compareMoney(b.profit, a.profit)
      }
    })

    // Summary
    const totalRevenue = pnlData.reduce((s, p) => s + p.revenue, 0n)
    const totalCost = pnlData.reduce((s, p) => s + p.cost, 0n)
    const totalProfit = pnlData.reduce((s, p) => s + p.profit, 0n)
    const avgMargin = pnlData.length > 0
      ? roundRatio(pnlData.reduce((s, p) => s + BigInt(p.margin), 0n), BigInt(pnlData.length))
      : 0
    const profitableCount = pnlData.filter((p) => p.profit > 0n).length
    const unprofitableCount = pnlData.filter((p) => p.profit < 0n).length

    // Distribution buckets
    const distribution = {
      negative: pnlData.filter((p) => p.margin < 0).length,
      low: pnlData.filter((p) => p.margin >= 0 && p.margin < 10).length,
      medium: pnlData.filter((p) => p.margin >= 10 && p.margin < 20).length,
      good: pnlData.filter((p) => p.margin >= 20 && p.margin < 30).length,
      excellent: pnlData.filter((p) => p.margin >= 30).length,
    }

    // FIN-04: алерты по низкомаржинальным проектам (margin < marginTarget).
    const lowMarginAlerts = pnlData
      .filter((p) => p.lowMargin)
      .map((p) => ({
        projectId: p.projectId,
        projectName: p.projectName,
        margin: p.margin,
        target: p.marginTargetPct,
        deficit: p.marginTargetPct - p.margin,
      }))
      .sort((a, b) => b.deficit - a.deficit)

    // PLAT-04: сплит маржи по статусу — текущие (в работе) vs закрытые.
    const isClosed = (s: string) => s === 'completed' || s === 'closed'
    const closed = pnlData.filter((p) => isClosed(p.status))
    const open = pnlData.filter((p) => !isClosed(p.status))
    const marginByStatus = {
      closed: {
        count: closed.length,
        revenue: fromKopecks(closed.reduce((s, p) => s + p.revenue, 0n)),
        profit: fromKopecks(closed.reduce((s, p) => s + p.profit, 0n)),
        avgMargin: closed.length > 0 ? roundRatio(closed.reduce((s, p) => s + BigInt(p.margin), 0n), BigInt(closed.length)) : 0,
      },
      open: {
        count: open.length,
        revenue: fromKopecks(open.reduce((s, p) => s + p.revenue, 0n)),
        profit: fromKopecks(open.reduce((s, p) => s + p.profit, 0n)),
        avgMargin: open.length > 0 ? roundRatio(open.reduce((s, p) => s + BigInt(p.margin), 0n), BigInt(open.length)) : 0,
      },
    }

    return NextResponse.json({
      data: {
        period,
        budgetComparisonAvailable:window!==null,
        expenseBasis: 'management_project_cost',
        expenseBridge: serializeBridge(pnlData.reduce((b, p) => ({
          directLedger: b.directLedger + p.expenseBridge.directLedger,
          linkedOrgLedger: b.linkedOrgLedger + p.expenseBridge.linkedOrgLedger,
          operationalAdditions: b.operationalAdditions + p.expenseBridge.operationalAdditions,
          managementExpense: b.managementExpense + p.expenseBridge.managementExpense,
        }), { directLedger: 0n, linkedOrgLedger: 0n, operationalAdditions: 0n, managementExpense: 0n })),
        projects: pnlData.slice(0, limit).map(serializeRow),
        top5: pnlData.slice(0, 5).map(serializeRow),
        bottom5: pnlData.slice(-5).reverse().map(serializeRow),
        lowMarginAlerts,
        marginByStatus,
        summary: {
          totalRevenue: fromKopecks(totalRevenue),
          totalCost: fromKopecks(totalCost),
          totalProfit: fromKopecks(totalProfit),
          avgMargin,
          projectCount: pnlData.length,
          profitableCount,
          unprofitableCount,
        },
        distribution,
      },
    })
  } catch (error) {
    console.error('Failed to compute margin:', error)
    return NextResponse.json(
      { error: 'Failed to compute margin', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
