/**
 * GET /api/analytics/funnel
 *
 * Sales funnel analytics: deal counts, sums, and conversion rates per pipeline stage.
 * Query params: pipelineId (optional), period (optional: "3m", "6m", "12m", "all")
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import {toKopecks,fromKopecks,sumKopecks} from '@/lib/finance/money'
import { parsePeriodToDateRange,validReportPeriod } from '@/lib/periods'
import { percent,isWon,nextSuccessStage,firstStage } from '@/lib/analytics/conversion'
import { LOSS_REASONS } from '@/lib/loss-reasons'
import { getSession } from '@/lib/auth/session'
import { analyticsManagerScope } from '@/lib/auth/analytics-rbac'
import { hasSection } from '@/lib/auth/roles'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if(!hasSection(session.roleCodes,'analytics')||!hasSection(session.roleCodes,'crm'))return NextResponse.json({error:'Forbidden'},{status:403})
    const searchParams = request.nextUrl.searchParams
    const pipelineId = searchParams.get('pipelineId')
    const period = searchParams.get('period') ?? 'all'

    // Parse period to date filter (через общий util).
    if(!validReportPeriod(period,true))return NextResponse.json({error:'Validation failed'},{status:400})
    const range = parsePeriodToDateRange(period)

    // RBAC-fix: не-viewAllProjects видят только свои сделки.
    const managerScope = analyticsManagerScope(session)
    const dealWhere: Record<string, unknown> = {deletedAt:null}
    if (range) dealWhere.createdAt = { gte: range.start, lte: range.end }
    if (managerScope) dealWhere.managerId = managerScope

    // Fetch pipeline stages with deal counts
    const stages = await prisma.dealStage.findMany({
      where: pipelineId ? { pipelineId } : {},
      include: {
        Deal: {
          where: dealWhere,
          select: { id: true, amount: true, createdAt: true },
        },
      },
      orderBy: [{ order: 'asc' },{id:'asc'}],
    })

    // Stage counts are a snapshot. Preserve the existing first-stage ratio
    // per pipeline; never interpret terminal loss as a next successful stage.
    const funnelData = stages.map(stage => {
      const dealCount=stage.Deal.length
      const totalAmount=fromKopecks(sumKopecks(stage.Deal,d=>toKopecks(d.amount??0)))
      const avgAmount=dealCount>0?totalAmount/dealCount:0
      const conversionRate=percent(dealCount,firstStage(stage,stages)?.Deal.length??0)
      const next=nextSuccessStage(stage,stages)
      const stageToStageConversion=next?percent(next.Deal.length,dealCount):null

      return {
        stageId: stage.id,
        stageName: stage.name,
        order: stage.order,
        dealCount,
        totalAmount,
        avgAmount,
        conversionRate,
        stageToStageConversion,
        nextStageName:next?.name??null,
      }
    })

    // Totals
    const totalDeals = funnelData.reduce((s, f) => s + f.dealCount, 0)
    const totalAmount = fromKopecks(sumKopecks(funnelData,f=>toKopecks(f.totalAmount)))
    // Same definition as team performance: won / all visible deals.
    const wonCount=stages.filter(isWon).reduce((sum,s)=>sum+s.Deal.length,0)
    const overallConversion=percent(wonCount,totalDeals)

    // PLAT-03: разбивка причин отказов. Сделки на lost-стадиях, сгруппированные
    // по lossReason через словарь LOSS_REASONS.
    const lostStageIds = stages.filter((s) => s.isLostStage).map((s) => s.id)
    let lossReasonBreakdown: Array<{ reason: string; label: string; count: number; amount: number }> = []
    let totalLost = 0
    if (lostStageIds.length > 0) {
      const lostDeals = await prisma.deal.findMany({
        where: {
          stageId: { in: lostStageIds },
          deletedAt: null,
          ...dealWhere, // RBAC + period
        },
        select: { amount: true, lossReason: true },
      })
      totalLost = lostDeals.length
      const byReason = new Map<string, { count: number; amount: bigint }>()
      for (const d of lostDeals) {
        const key = d.lossReason ?? 'unknown'
        const e = byReason.get(key) ?? { count: 0, amount: 0n }
        e.count += 1
        e.amount += toKopecks(d.amount??0)
        byReason.set(key, e)
      }
      lossReasonBreakdown = LOSS_REASONS
        .map((r) => {
          const e = byReason.get(r.code)
          return e ? { reason: r.code, label: r.label, count: e.count, amount: fromKopecks(e.amount) } : null
        })
        .filter((x): x is { reason: string; label: string; count: number; amount: number } => x !== null)
        .sort((a, b) => b.count - a.count)
      // Неизвестные причины (если есть).
      const unknown = byReason.get('unknown')
      if (unknown) {
        lossReasonBreakdown.push({ reason: 'unknown', label: 'Не указана', count: unknown.count, amount: fromKopecks(unknown.amount) })
      }
    }

    return NextResponse.json({
      data: {
        stages: funnelData,
        summary: {
          totalDeals,
          totalAmount,
          overallConversion,
          firstStage: stages[0]?.name ?? 'N/A',
          lastStage: stages[stages.length - 1]?.name ?? 'N/A',
          pipelineName: pipelineId ? (await getPipelineName(pipelineId)) : 'All Pipelines',
          totalLost,
        },
        lossReasonBreakdown,
      },
    })
  } catch (error) {
    console.error('Failed to compute funnel:', error)
    return NextResponse.json(
      { error: 'Failed to compute funnel', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

async function getPipelineName(id: string): Promise<string> {
  const p = await prisma.pipeline.findUnique({ where: { id }, select: { name: true } })
  return p?.name ?? id
}
