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

import { NextRequest, NextResponse } from 'next/server'
import { productions } from '@/lib/db/production'
import { createProductionIdempotent, processProductionOutbox } from '@/lib/db/production-integrity'
import { prisma } from '@/lib/db/prisma'
import { productionActionScope, permitsProductionAction } from '@/lib/auth/production-actions'
import type { SessionUser } from '@/lib/auth/session'
import { getSession } from '@/lib/auth/session'
import { getSessionForUpdate } from '@/lib/auth/session'
import { lockUserAdministration } from '@/lib/auth/user-mutation'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { productionProjectScope, productionError, objectBody, productionActor } from '@/lib/db/production-lifecycle'
import { ValidationError, NotFoundError } from '@/lib/db/errors'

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
      where: { id: projectId, ...productionProjectScope(session) },
    })

    if (!project) return NextResponse.json({error:'Not found',message:'Заказ не найден.'},{status:404})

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
      where: { id: projectId, ...productionProjectScope(session,true) },
    })

    if (!project) return NextResponse.json({error:'Not found',message:'Заказ не найден.'},{status:404})

    const raw = await request.json().catch(() => null)
    const body = objectBody(raw, ['title', 'partnerId', 'notes', 'materialMode', 'type', 'plannedStartDate', 'plannedEndDate', 'idempotencyKey'])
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
    const materialMode = body.materialMode === undefined ? 'our_materials' : typeof body.materialMode === 'string' ? body.materialMode : ''
    if (!['our_materials', 'partner_materials'].includes(materialMode)) {
      throw new ValidationError('Выберите режим материалов.')
    }
    if (body.type != null && (typeof body.type !== 'string' || !['PLATE', 'COUNTERTOP'].includes(body.type))) {
      throw new ValidationError('Выберите вид производства.')
    }
    const plannedStartDate = parsePlannedDate(body.plannedStartDate)
    const plannedEndDate = parsePlannedDate(body.plannedEndDate)
    if (plannedStartDate && plannedEndDate && plannedEndDate < plannedStartDate) {
      throw new ValidationError('Дата окончания не может быть раньше даты начала.')
    }

    if (body.idempotencyKey !== undefined && typeof body.idempotencyKey !== 'string') throw new ValidationError('idempotencyKey must be a string.')
    // A cookie may have changed in another tab since this form was opened.
    const expectedActor = request.headers.get('x-production-actor')
    if (expectedActor !== null && expectedActor !== session.id) {
      return NextResponse.json({ error: 'Conflict', message: 'Сменился пользователь. Обновите страницу.' }, { status: 409 })
    }
    const headerKey = request.headers.get('idempotency-key')
    const bodyKey = body.idempotencyKey as string | undefined
    if (bodyKey !== undefined && headerKey !== null && bodyKey !== headerKey) throw new ValidationError('Разные idempotencyKey в теле и заголовке.')
    const idempotencyKey = bodyKey ?? headerKey ?? ''
    if (!idempotencyKey) throw new ValidationError('idempotencyKey is required.')
    const command = {
      title,
      partnerId: (body.partnerId as string | null | undefined) || null,
      materialMode,
      type: (body.type as string | null | undefined) || null,
      notes: (body.notes as string | null | undefined) || null,
      plannedStartDate,
      plannedEndDate,
    }
    let currentActor: SessionUser = session
    const result = await createProductionIdempotent({
      actorId: session.id, projectId, idempotencyKey, command,
      authorizeSession: async tx => {
        await lockUserAdministration(tx)
        currentActor = productionActor(await getSessionForUpdate(tx))
        if (currentActor.id !== session.id) productionActor(null)
      },
      authorize: async (tx, targetProjectId) => {
        const scope = productionActionScope(currentActor.roleCodes,'create')
        const { AccessError } = await import('@/lib/db/production-lifecycle')
        if(scope==='none')throw new AccessError(403)
        const current = await tx.project.findFirst({where:{id:targetProjectId,deletedAt:null,...(scope==='own'?{managerId:currentActor.id}:{})},select:{managerId:true}})
        if(!current)throw new NotFoundError('Заказ не найден.')
        if((body.plannedStartDate!==undefined||body.plannedEndDate!==undefined)&&!permitsProductionAction(currentActor,'dates',current))throw new AccessError(403)
        if((body.partnerId!=null||materialMode!=='our_materials')&&!permitsProductionAction(currentActor,'materials',current))throw new AccessError(403)
      },
    })
    if (result.outboxId) {
      // Delivery is best-effort here, durability is the outbox row committed above.
      // A retry of the same idempotent request retries the pending event.
      await processProductionOutbox(result.outboxId).catch(error => console.error('[production-outbox] retry scheduled', error))
    }
    const production = result.production
    return NextResponse.json({ data: production }, {
      status: 201,
      headers: { Location: `/api/productions/${production.id}` },
    })
  } catch (error) {
    return productionError(error, 'create production order')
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
