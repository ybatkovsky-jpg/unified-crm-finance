/**
 * Productions Collection API Endpoint
 *
 * API for managing productions within a project:
 * - GET: List all productions for a project (with stages)
 * - POST: Create a production order and its default stages
 *
 * GET /api/projects/[id]/productions
 * POST /api/projects/[id]/productions
 */

import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { NextRequest, NextResponse } from 'next/server'
import { productions } from '@/lib/db/production'
import { prisma } from '@/lib/db/prisma'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { canManageProduction, canViewAllProjects } from '@/lib/auth/roles'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { ValidationError } from '@/lib/db/errors'

interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * GET /api/projects/[id]/productions
 *
 * Returns all productions for a specific project (if not soft-deleted).
 * Includes production stages ordered by sequence.
 */
export async function GET(
  _request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'projects')
    if (denied || !session) return denied!
    const { id: projectId } = await params

    // Verify project exists
    const project = await prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
    })

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found', message: `Project with id ${projectId} not found` },
        { status: 404 }
      )
    }
    if (!canViewAllProjects(session.roleCodes) && project.managerId !== session.id) {
      return NextResponse.json({ error: 'Forbidden', message: 'Заказ вам недоступен.' }, { status: 403 })
    }

    const projectProductions = await productions.findMany({
      where: { projectId },
      include: {
        ProductionStage: {
          orderBy: { order: 'asc' },
        },
        Counterparty: true,
      },
      orderBy: { createdAt: 'desc' },
    })

    return NextResponse.json({ data: projectProductions })
  } catch (error) {
    console.error('Failed to fetch productions:', error)
    return NextResponse.json(
      { error: 'Failed to fetch productions', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/projects/[id]/productions
 *
 * Creates a new production for a project.
 * Validates that the project exists and is not soft-deleted.
 */
export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'projects')
    if (denied || !session) return denied!
    const { id: projectId } = await params

    // Verify project exists
    const project = await prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
    })

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found', message: `Project with id ${projectId} not found` },
        { status: 404 }
      )
    }

    if (!canManageProduction(session.roleCodes, project.managerId === session.id)) {
      return NextResponse.json(
        { error: 'Forbidden', message: 'У вас нет права добавлять наряды по этому заказу.' },
        { status: 403 }
      )
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('Укажите параметры наряда.')
    }
    const title = body.title == null ? null : typeof body.title === 'string' ? body.title.trim() : ''
    if (body.title != null && (!title || title.length > 120)) {
      throw new ValidationError('Название наряда должно содержать от 1 до 120 символов.')
    }
    if (body.partnerId != null && typeof body.partnerId !== 'string') {
      throw new ValidationError('Выберите партнёра.')
    }
    if (body.notes != null && typeof body.notes !== 'string') {
      throw new ValidationError('Заметки должны быть текстом.')
    }
    const materialMode = body.materialMode ?? 'our_materials'
    if (!['our_materials', 'partner_materials'].includes(materialMode)) {
      throw new ValidationError('Выберите режим материалов.')
    }
    if (body.type != null && !['PLATE', 'COUNTERTOP'].includes(body.type)) {
      throw new ValidationError('Выберите вид производства.')
    }
    const plannedStartDate = parsePlannedDate(body.plannedStartDate)
    const plannedEndDate = parsePlannedDate(body.plannedEndDate)
    if (plannedStartDate && plannedEndDate && plannedEndDate < plannedStartDate) {
      throw new ValidationError('Дата окончания не может быть раньше даты начала.')
    }

    const production = await productions.create({
      projectId,
      title,
      status: 'planning',
      partnerId: body.partnerId || null,
      materialMode,
      type: body.type || null,
      notes: body.notes || null,
      plannedStartDate,
      plannedEndDate,
    })

    await syncDealWorkflowAfterChange({ projectId }, session.id)
    return NextResponse.json({ data: production }, {
      status: 201,
      headers: { Location: `/api/productions/${production.id}` },
    })
  } catch (error) {
    return mapErrorToResponse(error, 'create production order')
  }
}

function parsePlannedDate(value: unknown): Date | null {
  if (value == null || value === '') return null
  if (typeof value !== 'string') throw new ValidationError('Укажите дату в формате ГГГГ-ММ-ДД.')
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new ValidationError('Укажите корректную дату в формате ГГГГ-ММ-ДД.')
  }
  return date
}
