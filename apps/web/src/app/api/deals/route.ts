/**
 * Deals Collection API Endpoint
 *
 * CRUD API for Deal model:
 * - GET: List all deals (excluding soft-deleted) with optional filters
 * - POST: Create a new deal
 *
 * GET /api/deals
 * POST /api/deals
 */

import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { NextRequest, NextResponse } from 'next/server'
import { deals } from '../../../lib/db/deals'
import { mapErrorToResponse } from '../../../lib/api/error-mapping'
import { notifyNewLead } from '@/lib/notifications/events'
import { prisma } from '../../../lib/db/prisma'
import { getSession } from '../../../lib/auth/session'
import {crmActor,dealScope,canUseContact} from '@/lib/auth/crm-scope'
import { canCreateDealsAndProjects, isAdminOrDirector } from '../../../lib/auth/permissions'

/**
 * GET /api/deals
 *
 * Returns all active deals (excludes soft-deleted).
 * Supports optional query parameters for filtering.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const {actor,denied}=await crmActor();if(denied)return denied
    const searchParams = request.nextUrl.searchParams
    const pipelineId = searchParams.get('pipelineId')
    const stageId = searchParams.get('stageId')
    const managerId = searchParams.get('managerId')
    const contactId = searchParams.get('contactId')
    const status = searchParams.get('status') // For filtering open/closed deals

    const where: Record<string, unknown> = {...dealScope(actor)}
    if (pipelineId) where.pipelineId = pipelineId
    if (stageId) where.stageId = stageId
    if(managerId&&!isAdminOrDirector(actor)&&managerId!==actor.id)return NextResponse.json({error:'Forbidden'},{status:403})
    if (managerId) where.managerId = managerId
    if (contactId) where.contactId = contactId

    // Pagination
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get('pageSize') || '50')))
    const skip = (page - 1) * pageSize

    // Filter by open/closed status
    if (status === 'open') {
      where.closedAt = null
    } else if (status === 'closed') {
      where.closedAt = { not: null }
    }

    const whereClause = Object.keys(where).length > 0 ? where : undefined

    const [allDeals, totalCount] = await Promise.all([
      deals.findMany({
        where: whereClause,
        orderBy: { createdAt: 'desc' },
        take: pageSize,
        skip,
        include: {
          DealStage: { select: { id: true, name: true, code: true, color: true, order: true, isWonStage: true, isLostStage: true, probability: true } },
          Pipeline: { select: { id: true, name: true, code: true } },
          Contact: { select: { id: true, firstName: true, lastName: true, companyName: true, type: true } },
          User: { select: { id: true, name: true, email: true } },
          LeadSource: { select: { id: true, code: true, name: true } },
          Project: { select: { id: true, endDate: true, externalNumber: true } },
        },
      }),
      prisma.deal.count({ where: whereClause as any }),
    ])

    // Map Prisma PascalCase relations to API lowercase shape
    const mapped = allDeals.map((deal) => {
      const { DealStage, Pipeline, Contact, User, LeadSource, Project, ...rest } = deal as Record<string, unknown> & { DealStage?: unknown; Pipeline?: unknown; Contact?: unknown; User?: unknown; LeadSource?: unknown; Project?: unknown }
      return {
        ...rest,
        stage: DealStage ?? null,
        pipeline: Pipeline ?? null,
        contact: Contact ?? null,
        manager: User ?? null,
        source: LeadSource ?? null,
        project: Project ?? null,
      }
    })

    return NextResponse.json({
      data: mapped,
      count: mapped.length,
      totalCount,
      page,
      pageSize,
      totalPages: Math.ceil(totalCount / pageSize),
    })
  } catch (error) {
    console.error('Failed to fetch deals:', error)
    return NextResponse.json(
      { error: 'Failed to fetch deals', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/deals
 *
 * Creates a new deal.
 * Validates required fields.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canCreateDealsAndProjects(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const body = await request.json()

    // Validate required fields
    if (!body.title) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'title is required' },
        { status: 400 }
      )
    }

    if (!body.pipelineId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'pipelineId is required' },
        { status: 400 }
      )
    }

    if (!body.stageId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'stageId is required' },
        { status: 400 }
      )
    }

    if(body.contactId&&!await canUseContact(session,body.contactId))return NextResponse.json({error:'Not found'},{status:404})
    // Prepare creation data
    const createData = {
      title: body.title,
      pipelineId: body.pipelineId,
      stageId: body.stageId,
      contactId: body.contactId || null,
      sourceId: body.sourceId || null,
      amount: body.amount ?? 0,
      currency: body.currency ?? 'RUB',
      expectedCloseDate: body.expectedCloseDate ? new Date(body.expectedCloseDate) : null,
      managerId: (isAdminOrDirector(session) && body.managerId) || session.id,
      description: body.description || null,
      lossReason: body.lossReason || null,
      attributes: body.attributes || null,
      objectAddress: body.objectAddress || null,
    }

    const newDeal = await deals.create(createData)

    // PLAT-02: уведомить менеджера о новом лиде (побочный эффект).
    if (newDeal.managerId) {
      void notifyNewLead(newDeal.managerId, newDeal.title, newDeal.id).catch((err) =>
        console.error('[deals POST] notifyNewLead failed:', err)
      )
    }

    await syncDealWorkflowAfterChange({ dealId: newDeal.id }, session.id)
    return NextResponse.json({ data: newDeal }, { status: 201 })
  } catch (error) {
    return mapErrorToResponse(error, 'create deal')
  }
}
