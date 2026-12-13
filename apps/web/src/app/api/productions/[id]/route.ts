/**
 * Single Production API Endpoint
 *
 * CRUD API for a single Production:
 * - GET: Fetch a production by ID with stages
 * - PATCH: Update production (status, progress, dates)
 * - DELETE: Soft delete production
 *
 * GET /api/productions/[id]
 * PATCH /api/productions/[id]
 * DELETE /api/productions/[id]
 */

import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { NextRequest, NextResponse } from 'next/server'
import { productions } from '@/lib/db/production'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { canManageProduction, canViewAllProjects } from '@/lib/auth/roles'
import { getProjectManagerId } from '@/lib/db/projects'
import { requireOrderKickoff } from '@/lib/db/order-kickoff'
import { ConflictError } from '@/lib/db/errors'

interface RouteParams {
  params: Promise<{ id: string }>
}

const STATUS_TRANSITIONS: Record<string, readonly string[]> = {
  planning: ['active'],
  active: ['paused', 'completed'],
  paused: ['active'],
  completed: [],
}

/**
 * GET /api/productions/[id]
 *
 * Returns a single production by ID (if not soft-deleted).
 * Includes production stages ordered by sequence.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const denied = requireSectionWrite(session, 'projects')
    if (denied) return denied
    const { id } = await params

    const production = await productions.findUnique(id, {
      ProductionStage: {
        orderBy: { order: 'asc' },
      },
      Counterparty: true,
    })

    if (!production) {
      return NextResponse.json(
        { error: 'Production not found', message: `Production with id ${id} not found` },
        { status: 404 }
      )
    }

    const managerId = await getProjectManagerId(production.projectId)
    if (!canViewAllProjects(session.roleCodes) && managerId !== session.id) {
      return NextResponse.json({ error: 'Forbidden', message: 'Наряд вам недоступен.' }, { status: 403 })
    }
    return NextResponse.json({ data: production })
  } catch (error) {
    console.error('Failed to fetch production:', error)
    return NextResponse.json(
      { error: 'Failed to fetch production', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * PATCH /api/productions/[id]
 *
 * Updates an existing production.
 * Allowed fields: status, progress, plannedStartDate, plannedEndDate,
 * actualStartDate, actualEndDate, material, dimensions, notes, attributes.
 */
export async function PATCH(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Укажите параметры наряда.' }, { status: 400 })
    }

    // Verify production exists
    const existing = await productions.findUnique(id)
    if (!existing) {
      return NextResponse.json(
        { error: 'Production not found', message: `Production with id ${id} not found` },
        { status: 404 }
      )
    }

    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const denied = requireSectionWrite(session, 'projects')
    if (denied) return denied
    const managerId = existing.projectId ? await getProjectManagerId(existing.projectId) : null
    if (!canManageProduction(session.roleCodes, managerId === session.id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (body.materialsReceived !== undefined && body.materialsReceived !== true) {
      return NextResponse.json({ error: 'Validation failed', message: 'Подтвердите получение материалов.' }, { status: 400 })
    }
    if (body.materialMode !== undefined && !['our_materials', 'partner_materials'].includes(body.materialMode)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Выберите режим материалов.' }, { status: 400 })
    }
    const changingStatus = body.status !== undefined && body.status !== existing.status
    if (changingStatus && !STATUS_TRANSITIONS[existing.status]?.includes(body.status)) {
      return NextResponse.json({ error: 'Invalid transition', message: 'Этот переход для наряда недоступен.' }, { status: 409 })
    }
    const materialMode = body.materialMode ?? existing.materialMode ?? 'our_materials'
    if (
      changingStatus && body.status === 'active' &&
      materialMode === 'our_materials' && !existing.materialsReceivedAt && body.materialsReceived !== true
    ) {
      return NextResponse.json(
        { error: 'Materials not received', message: 'Подтвердите доставку наших материалов партнёру.' },
        { status: 409 }
      )
    }

    // Prepare update data (only allow specific fields)
    if (changingStatus && body.status === 'active') await requireOrderKickoff(existing.projectId)
    const updateData: Record<string, unknown> = {}
    if (body.materialsReceived === true && !existing.materialsReceivedAt) updateData.materialsReceivedAt = new Date()
    if (changingStatus) {
      updateData.status = body.status
      if (body.status === 'active' && !existing.actualStartDate) updateData.actualStartDate = new Date()
      if (body.status === 'completed') {
        updateData.actualEndDate = new Date()
        updateData.progress = 100
      }
    }
    if (body.progress !== undefined && body.status !== 'completed') updateData.progress = body.progress
    if (body.plannedStartDate !== undefined) updateData.plannedStartDate = body.plannedStartDate
    if (body.plannedEndDate !== undefined) updateData.plannedEndDate = body.plannedEndDate
    if (body.partnerId !== undefined) updateData.partnerId = body.partnerId
    if (body.materialMode !== undefined) updateData.materialMode = body.materialMode
    if (body.notes !== undefined) updateData.notes = body.notes
    if (body.type !== undefined) updateData.type = body.type
    if (body.attributes !== undefined) updateData.attributes = body.attributes

    const updatedProduction = await productions.update(id, updateData)

    // Fetch with stages and partner for response
    const productionWithStages = await productions.findUnique(updatedProduction.id, {
      ProductionStage: {
        orderBy: { order: 'asc' },
      },
      Counterparty: true,
    })

    await syncDealWorkflowAfterChange({ projectId: existing.projectId }, session.id)
    return NextResponse.json({ data: productionWithStages })
  } catch (error) {
    console.error('Failed to update production:', error)
    if (error instanceof ConflictError) {
      return NextResponse.json({ error: 'Conflict', message: error.message }, { status: 409 })
    }
    return NextResponse.json(
      { error: 'Failed to update production', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * DELETE /api/productions/[id]
 *
 * Soft deletes a production by setting deletedAt timestamp.
 * Does NOT actually delete the record from database.
 */
export async function DELETE(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params

    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const denied = requireSectionWrite(session, 'projects')
    if (denied) return denied
    const existing = await productions.findUnique(id)
    if (!existing) {
      return NextResponse.json(
        { error: 'Production not found', message: `Production with id ${id} not found` },
        { status: 404 }
      )
    }
    const managerId = existing.projectId ? await getProjectManagerId(existing.projectId) : null
    if (!canManageProduction(session.roleCodes, managerId === session.id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const deletedProduction = await productions.softDelete(id)

    await syncDealWorkflowAfterChange({ projectId: existing.projectId }, session.id)
    return NextResponse.json({ data: deletedProduction })
  } catch (error) {
    console.error('Failed to delete production:', error)
    return NextResponse.json(
      { error: 'Failed to delete production', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
