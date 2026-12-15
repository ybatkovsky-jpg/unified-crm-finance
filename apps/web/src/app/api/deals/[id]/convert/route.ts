/**
 * Convert Deal to Contract API Endpoint
 *
 * Converts a deal into a contract:
 * - POST: Convert deal to contract
 *
 * POST /api/deals/[id]/convert
 */

import { NextRequest, NextResponse } from 'next/server'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { contracts } from '@/lib/db/contracts'
import { prisma } from '@/lib/db/prisma'
import { getSession } from '@/lib/auth/session'
import { canCreateDealsAndProjects,isAdminOrDirector } from '@/lib/auth/permissions'
import {dealScope,canUseContact} from '@/lib/auth/crm-scope'

interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * POST /api/deals/[id]/convert
 *
 * Converts a deal to a contract.
 * Creates a contract from deal data and links them.
 */
export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    // Конвертация сделки в договор — администратор или директор.
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!canCreateDealsAndProjects(session)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { id: dealId } = await params
    const body = await request.json()

    // Verify deal exists
    const deal = await prisma.deal.findFirst({
      where: { id: dealId,...dealScope(session) },
      include: { Contact: true },
    })

    if (!deal) {
      return NextResponse.json(
        { error: 'Deal not found', message: `Deal with id ${dealId} not found` },
        { status: 404 }
      )
    }

    if (!deal.contactId) {
      return NextResponse.json(
        { error: 'No contact', message: 'Назначьте контакт на сделку перед конвертацией в контракт' },
        { status: 400 }
      )
    }

    // Check if contract already exists
    const existingContract = await contracts.findByDeal(dealId)
    if (existingContract) {
      return NextResponse.json(
        { error: 'Conflict', message: 'Contract already exists for this deal' },
        { status: 409 }
      )
    }

    // Create contract from deal
    const contract = await contracts.convertFromDeal(dealId, {
      title: body.title,
      amount: body.amount,
      currency: body.currency,
      startDate: body.startDate,
      endDate: body.endDate,
      notes: body.notes,
    })

    // Fetch updated deal with contract link
    const updatedDeal = await prisma.deal.findUnique({
      where: { id: dealId },
      include: {
        DealStage: true,
        Pipeline: true,
        Contact: true,
        User: {select:{id:true,name:true,email:true}},
      },
    })

    // Map Prisma PascalCase to API lowercase shape
    let mappedDeal: Record<string, unknown> | null = null
    if (updatedDeal) {
      const { DealStage, Pipeline, Contact, User, ...rest } =
        updatedDeal as Record<string, unknown> & { DealStage?: unknown; Pipeline?: unknown; Contact?: unknown; User?: unknown }
      mappedDeal = {
        ...rest,
        stage: DealStage ?? null,
        pipeline: Pipeline ?? null,
        contact: Contact ?? null,
        manager: User ?? null,
      }
    }

    await syncDealWorkflowAfterChange({ contractId: contract.id }, session.id)
    return NextResponse.json({
      data: {
        contract,
        deal: mappedDeal,
      },
    }, { status: 201 })
  } catch (error) {
    console.error('Failed to convert deal to contract:', error)
    return NextResponse.json(
      { error: 'Failed to convert deal to contract', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
