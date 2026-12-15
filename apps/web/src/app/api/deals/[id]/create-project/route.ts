/**
 * Convert Deal to Project API Endpoint
 *
 * Creates a project from a deal, linking them bidirectionally.
 *
 * POST /api/deals/[id]/create-project
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { getSession } from '@/lib/auth/session'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { canCreateDealsAndProjects,isAdminOrDirector } from '@/lib/auth/permissions'
import {dealScope,canUseContact} from '@/lib/auth/crm-scope'
import { randomUUID } from 'node:crypto'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    // Создание проекта из сделки — администратор или директор.
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!canCreateDealsAndProjects(session)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { id: dealId } = await params
    const body = await request.json()

    // Verify deal exists and not already linked to a project
    const deal = await prisma.deal.findFirst({
      where: { id: dealId,...dealScope(session) },
      include: { Contact: true },
    })

    if (!deal) {
      return NextResponse.json(
        { error: 'Deal not found', message: `Deal ${dealId} not found` },
        { status: 404 }
      )
    }

    if(!isAdminOrDirector(session)&&body.managerId!==undefined&&body.managerId!==session.id)return NextResponse.json({error:'Forbidden'},{status:403})
    if(body.contactId&&body.contactId!==deal.contactId&&!await canUseContact(session,body.contactId))return NextResponse.json({error:'Not found'},{status:404})
    if (deal.projectId) {
      return NextResponse.json(
        { error: 'Conflict', message: 'Deal already linked to a project', projectId: deal.projectId },
        { status: 409 }
      )
    }

    // Generate project number
    const now = new Date()
    const year = now.getFullYear()
    const count = await prisma.project.count({
      where: { externalNumber: { startsWith: `ПМ-${year}` } },
    })
    const externalNumber = `ПМ-${year}-${String(count + 1).padStart(5, '0')}`

    // Create project in a transaction (atomic: project + deal link)
    const result = await prisma.$transaction(async (tx) => {
      const project = await tx.project.create({
        data: {
          id: randomUUID(),
          externalNumber,
          name: body.name || deal.title,
          description: body.description || deal.description || null,
          dealId: deal.id,
          contactId: body.contactId || deal.contactId || null,
          managerId: body.managerId || deal.managerId || null,
          contractAmount: body.contractAmount ?? deal.amount,
          currency: body.currency ?? deal.currency,
          startDate: body.startDate ? new Date(body.startDate) : new Date(),
          endDate: body.endDate ? new Date(body.endDate) : null,
          status: 'lead',
          updatedAt: now,
        },
      })

      // Update deal with projectId
      await tx.deal.update({
        where: { id: dealId },
        data: { projectId: project.id, updatedAt: now },
      })

      return project
    })

    await syncDealWorkflowAfterChange({ dealId }, session.id)
    return NextResponse.json({ data: result }, { status: 201 })
  } catch (error) {
    console.error('Failed to create project from deal:', error)
    return NextResponse.json(
      { error: 'Failed to create project from deal', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
