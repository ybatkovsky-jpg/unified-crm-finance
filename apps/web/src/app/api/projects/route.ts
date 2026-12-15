import {orderResponse} from '@/lib/api/order-conversion'
/**
 * Projects Collection API Endpoint
 *
 * CRUD API for Project model:
 * - GET: List all projects (excluding soft-deleted) with optional filters
 * - POST: Create a new project
 *
 * GET /api/projects
 * POST /api/projects
 */

import { NextRequest, NextResponse } from 'next/server'
import { projects } from '../../../lib/db/projects'
import { prisma } from '../../../lib/db/prisma'
import { randomUUID } from 'node:crypto'
import { mapErrorToResponse } from '../../../lib/api/error-mapping'
import { getSession } from '../../../lib/auth/session'
import { canCreateDealsAndProjects } from '../../../lib/auth/permissions'
import { DEFAULT_PROJECT_STAGES } from '@/lib/db/project-stages'
import { nextProjectNumber } from '@/lib/db/sequence'
import { canViewAllProjects, hasSection } from '@/lib/auth/roles'
import {dealScope,canUseContact,contractScope} from '@/lib/auth/crm-scope'
import {isAdminOrDirector as leadership} from '@/lib/auth/permissions'

/**
 * GET /api/projects
 *
 * Returns all active projects (excludes soft-deleted).
 * Supports optional query parameters for filtering.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    if (!hasSection(actor.roleCodes, 'projects') && !hasSection(actor.roleCodes, 'finance')) {
      return NextResponse.json({ error: 'Forbidden', message: 'Заказы вам недоступны.' }, { status: 403 })
    }
    const searchParams = request.nextUrl.searchParams
    const status = searchParams.get('status')
    const managerId = searchParams.get('managerId')
    const contactId = searchParams.get('contactId')
    const dealId = searchParams.get('dealId')
    const search = searchParams.get('search')?.trim().slice(0, 120)

    const where: Record<string, unknown> = { deletedAt: null }
    if (status) where.status = status
    if (managerId) where.managerId = managerId
    if (contactId) where.contactId = contactId
    if (dealId) where.dealId = dealId
    if (!canViewAllProjects(actor.roleCodes)) where.AND = [{ managerId: actor.id }]
    if (search) where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { externalNumber: { contains: search, mode: 'insensitive' } },
    ]

    // Pagination
    const page = Math.max(1, parseInt(searchParams.get('page') || '1') || 1)
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get('pageSize') || '50') || 50))
    const skip = (page - 1) * pageSize
    const whereClause = Object.keys(where).length > 0 ? where : undefined

    const [allProjects, totalCount] = await Promise.all([
      projects.findMany({
        where: whereClause,
        orderBy: { createdAt: 'desc' },
        take: pageSize,
        skip,
        include: {
        ProjectStage: {
          orderBy: { order: 'asc' },
          select: { id: true, code: true, name: true, order: true, status: true, startDate: true, endDate: true, completedAt: true },
        },
        ProjectMember: {
          where: { leftAt: null },
          include: {
            User: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
        Contact: { select: { id: true, firstName: true, lastName: true, companyName: true, type: true } },
        User: { select: { id: true, name: true, email: true } },
      },
    } as const),
      prisma.project.count({ where: whereClause as any }),
    ])

    // Маппинг Prisma-связи User (managerId) → поле `manager` клиентского контракта.
    const data = allProjects.map((p) => {
      const { User: managerUser, ...rest } = p as typeof p & {
        User?: { id: string; name: string; email: string } | null
      }
      return { ...rest, manager: managerUser ?? null }
    })

    return NextResponse.json({
      data,
      count: data.length,
      totalCount,
      page,
      pageSize,
      totalPages: Math.ceil(totalCount / pageSize),
    })
  } catch (error) {
    console.error('Failed to fetch projects:', error)
    return NextResponse.json(
      { error: 'Failed to fetch projects', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/projects
 *
 * Creates a new project. Admin-only.
 * Проект создаётся только из сделки: обязательно dealId, связь со сделкой
 * устанавливается атомарно в одной транзакции.
 */
export async function POST(request:NextRequest):Promise<NextResponse>{
  return orderResponse(request,'projects')
}
