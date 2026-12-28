/**
 * BOM Collection API Endpoint
 *
 * CRUD API for BOM (Bill of Materials) model:
 * - GET: Fetch BOM by projectId query param, includes items
 * - POST: Create a new BOM with optional items array
 *
 * GET /api/bom?projectId=X
 * POST /api/bom
 */

import { NextRequest, NextResponse } from 'next/server'
import { bom } from '../../../lib/db/bom'
import type { BOMCreateInput } from '../../../lib/db/bom'
import { requireBomAccess } from '@/lib/auth/bom-access'
import { getSession } from '@/lib/auth/session'

/**
 * GET /api/bom?projectId=X
 *
 * Returns a single BOM for the given project (projectId is unique on BOM).
 * Includes nested BOMItem array.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const searchParams = request.nextUrl.searchParams
    const projectId = searchParams.get('projectId')

    if (!projectId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'projectId query parameter is required' },
        { status: 400 }
      )
    }

    const denied = await requireBomAccess({ projectId })
    if (denied) return denied
    const result = await bom.findByProjectId(projectId, true)

    if (!result) {
      return NextResponse.json(
        { error: 'Not found', message: `BOM for project ${projectId} not found` },
        { status: 404 }
      )
    }

    return NextResponse.json({ data: { ...result, items: result.BOMItem ?? [] } })
  } catch (error) {
    if ((error as {statusCode?:number})?.statusCode===409) return NextResponse.json({error:'Conflict',message:error instanceof Error?error.message:'Операция запрещена'},{status:409})
    console.error('Failed to fetch BOM:', error)
    return NextResponse.json(
      {
        error: 'Failed to fetch BOM',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    )
  }
}

/**
 * POST /api/bom
 *
 * Creates a new BOM with auto-generated id, status='draft', version=1.
 * Optionally creates nested BOMItems via the `items` field.
 * Validates: projectId is required.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const body = await request.json()

    if (typeof body?.projectId !== 'string' || !body.projectId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'projectId is required' },
        { status: 400 }
      )
    }

    const denied = await requireBomAccess({ projectId: body.projectId }, 'write')
    if (denied) return denied
    const createData: BOMCreateInput = {
      projectId: body.projectId,
      sourceFileId: body.sourceFileId ?? undefined,
      items: body.items ?? undefined,
    }

    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const newBOM = await bom.create(createData, actor)

    return NextResponse.json({ data: { ...newBOM, items: newBOM.BOMItem ?? [] } }, { status: 201 })
  } catch (error) {
    const statusCode=(error as {statusCode?:number})?.statusCode
    if (statusCode===404) return NextResponse.json({error:'Not found',message:error instanceof Error?error.message:'Файл не найден.'},{status:404})
    if (statusCode===400) return NextResponse.json({error:'Validation failed',message:error instanceof Error?error.message:'Операция запрещена'},{status:400})
    if (statusCode===409 || (error as {code?:string})?.code==='P2002') return NextResponse.json({error:'Conflict',message:error instanceof Error?error.message:'Операция запрещена'},{status:409})
    console.error('Failed to create BOM:', error)
    return NextResponse.json(
      {
        error: 'Failed to create BOM',
        message: 'Не удалось сохранить спецификацию. Попробуйте снова.',
      },
      { status: 500 }
    )
  }
}
