/**
 * Single Project API Endpoint
 *
 * CRUD API for a single Project:
 * - GET: Fetch a project by ID
 * - PATCH: Update a project
 * - DELETE: Soft delete a project
 *
 * GET /api/projects/[id]
 * PATCH /api/projects/[id]
 * DELETE /api/projects/[id]
 */

import { NextRequest, NextResponse } from 'next/server'
import { projects } from '@/lib/db/projects'
import { requireSession } from '@/lib/auth/session'
import { mayRunLazyReadWrites } from '@/lib/auth/trusted-origin'
import { canModify, isAdmin, isAdminOrDirector } from '@/lib/auth/permissions'
import {canUseContact,canAttachFile,dealScope,contractScope} from '@/lib/auth/crm-scope'
import { canViewAllProjects, hasSection, canReadDesignerBonus } from '@/lib/auth/roles'
import { getOrderKickoff, requireOrderKickoff } from '@/lib/db/order-kickoff'
import { ConflictError } from '@/lib/db/errors'
import { prisma } from '@/lib/db/prisma'

interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * GET /api/projects/[id]
 *
 * Returns a single project by ID (if not soft-deleted).
 * Includes stages, members, and relations.
 * Also manually fetches Deal and Contract since Prisma schema lacks proper relations.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params

    // IDOR-fix: проверка сессии и прав доступа
    const session = await requireSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    // Authorize before the legacy read-repair creates missing project stages.
    if(!hasSection(session.roleCodes,'projects'))return NextResponse.json({error:'Forbidden'},{status:403})
    const accessible=await prisma.project.findFirst({where:{id,deletedAt:null,...(canViewAllProjects(session.roleCodes)?{}:{managerId:session.id})},select:{status:true}})
    if(!accessible)return NextResponse.json({error:'Not found',message:'Заказ не найден.'},{status:404})
    // Do not repair completed historical orders on a read.
    // REL-03-FIX-03: repair only for ordinary same-origin/non-browser reads.
    if(accessible.status!=='completed'&&mayRunLazyReadWrites(request))await projects.ensureDefaultStages(id)

    const project = await projects.findUnique(
      id,
      {
        ProjectStage: {
          orderBy: { order: 'asc' },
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
        Contact: true,
        User: { select: { id: true, name: true, email: true } },
        SpecFile: true,
        AcceptanceAct: {
          orderBy: { number: 'asc' },
          include: {
            SignedBy: { select: { id: true, name: true, email: true } },
            ActFile: true,
          },
        },
        DesignerBonus: {
          include: {
            Designer: { select: { id: true, name: true, email: true } },
          },
        },
      } as const,
    )

    if (!project || (!canViewAllProjects(session.roleCodes)&&project.managerId!==session.id)) {
      return NextResponse.json({error:'Not found',message:'Заказ не найден.'},{status:404})
    }

    // Manually fetch Deal if dealId exists (no @relation back to Project in schema)
    // Project roles may see link metadata, not bypass the CRM object policy
    // through a nested relation. Contract amount/margin on the project itself
    // remain existing operational fields.
    const crm=hasSection(session.roleCodes,'crm')
    let deal = null
    if (project.dealId) {
      deal = crm?await prisma.deal.findFirst({
        where:{id:project.dealId,...dealScope(session)},include:{Contact:true,Pipeline:true}
      }):null
      if(!deal)deal=await prisma.deal.findFirst({where:{id:project.dealId,deletedAt:null},select:{id:true,title:true}})
    }
    let contract = null
    if (project.contractId) {
      contract = crm?await prisma.contract.findFirst({
        where:{id:project.contractId,...contractScope(session)},include:{Contact:true,Deal:true}
      }):null
      if(!contract)contract=await prisma.contract.findFirst({where:{id:project.contractId,deletedAt:null},select:{id:true,title:true,status:true}})
    }

    // Маппинг Prisma-связи User (managerId) → поле `manager` клиентского контракта.
    const { User: managerUser, DesignerBonus: designerBonus, ...projectRest } = project as typeof project & {
      User?: { id: string; name: string; email: string } | null
    }

    const kickoff = project.status === 'lead' ? await getOrderKickoff(id) : null
    return NextResponse.json({
      data: {
        ...projectRest,
        AcceptanceAct: project.AcceptanceAct[0] ?? null,
        AcceptanceActs: project.AcceptanceAct,
        // Keep the existing Prisma relation for API consumers and expose the typed UI contract.
        stages: project.ProjectStage,
        ...(canReadDesignerBonus(session.roleCodes, project.managerId === session.id) ? { DesignerBonus: designerBonus } : {}),
        kickoff,
        manager: managerUser ?? null,
        deal,
        contract,
      },
    })
  } catch (error) {
    console.error('Failed to fetch project:', error)
    return NextResponse.json(
      { error: 'Failed to fetch project', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * PATCH /api/projects/[id]
 *
 * Updates an existing project.
 */
export async function PATCH(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const body = await request.json()

    const session = await requireSession()
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401})
    if(!hasSection(session.roleCodes,'projects'))return NextResponse.json({error:'Forbidden'},{status:403})
    const managerScope=isAdminOrDirector(session)?undefined:session.id
    const existing=await prisma.project.findFirst({where:{id,deletedAt:null,...(managerScope===undefined?{}:{managerId:managerScope})}})
    if(!existing)return NextResponse.json({error:'Not found',message:'Заказ не найден.'},{status:404})
    if(existing.status==='completed')return NextResponse.json({error:'Conflict',message:'Заказ уже закрыт.'},{status:409})
    if(!isAdminOrDirector(session)&&body.managerId!==undefined&&body.managerId!==existing.managerId)return NextResponse.json({error:'Forbidden'},{status:403})
    if(body.dealId!==undefined&&body.dealId!==existing.dealId)return NextResponse.json({error:'Conflict',message:'Связь проекта со сделкой изменяется только через оформление заказа.'},{status:409})
    if(body.contactId&&body.contactId!==existing.contactId&&!await canUseContact(session,body.contactId))return NextResponse.json({error:'Not found'},{status:404})
    if(body.specFileId&&body.specFileId!==existing.specFileId&&!await canAttachFile(session,body.specFileId))return NextResponse.json({error:'Not found'},{status:404})
    // Prepare update data (only allow specific fields)
    const updateData: Record<string, unknown> = {}
    if (body.name !== undefined) updateData.name = body.name
    if (body.externalNumber !== undefined && body.externalNumber !== existing.externalNumber) return NextResponse.json({error:'Conflict',message:'Номер заказа неизменяем.'},{status:409})
    if (body.description !== undefined) updateData.description = body.description
    if (body.status !== undefined && body.status !== existing.status) {
      if (['completed', 'closed'].includes(body.status)) {
        return NextResponse.json({ error: 'Conflict', message: 'Закройте заказ после проверки условий.' }, { status: 409 })
      }
      if (body.status === 'active' && existing.status === 'lead') await requireOrderKickoff(id)
      updateData.status = body.status
    }
    if (body.managerId !== undefined) updateData.managerId = body.managerId
    if (body.contactId !== undefined) updateData.contactId = body.contactId
    if (body.dealId !== undefined) updateData.dealId = body.dealId
    if (body.startDate !== undefined) updateData.startDate = body.startDate ? new Date(body.startDate) : null
    if (body.endDate !== undefined) updateData.endDate = body.endDate ? new Date(body.endDate) : null
    if (body.contractAmount !== undefined) updateData.contractAmount = body.contractAmount
    if (body.currency !== undefined) updateData.currency = body.currency
    if (body.marginTarget !== undefined) updateData.marginTarget = body.marginTarget
    if (body.qualityRating !== undefined) updateData.qualityRating = body.qualityRating
    if (body.deadlineStatus !== undefined) updateData.deadlineStatus = body.deadlineStatus
    if (body.attributes !== undefined) updateData.attributes = body.attributes
    if (body.specFileId !== undefined) updateData.specFileId = body.specFileId

    const updatedProject = await projects.update(id, updateData, session.id, managerScope)

    // Ответственный менеджер — резолвим связь для клиента (поле `manager`).
    const manager = updatedProject.managerId
      ? await prisma.user.findUnique({
          where: { id: updatedProject.managerId },
          select: { id: true, name: true, email: true },
        })
      : null

    return NextResponse.json({ data: { ...updatedProject, manager } })
  } catch (error) {
    if((error as {statusCode?:number})?.statusCode===404)return NextResponse.json({error:'Not found',message:'Заказ не найден.'},{status:404})
    console.error('Failed to update project:', error)
    if (error instanceof ConflictError) {
      return NextResponse.json({ error: 'Conflict', message: error.message }, { status: 409 })
    }
    return NextResponse.json(
      { error: 'Failed to update project', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * DELETE /api/projects/[id]
 *
 * Soft deletes a project by setting deletedAt timestamp.
 */
export async function DELETE(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params

    // Удаление проектов — только администратор.
    const session = await requireSession()
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!isAdmin(session)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const existing = await projects.findUnique(id)
    if (!existing) {
      return NextResponse.json(
        { error: 'Project not found', message: `Project with id ${id} not found` },
        { status: 404 }
      )
    }

  const deletedProject = await projects.softDelete(id, session.id)

    return NextResponse.json({ data: deletedProject })
  } catch (error) {
    if (error instanceof ConflictError && error.message.startsWith('Финансовый период ')) return NextResponse.json({error:'Conflict',message:error.message},{status:409})
    if (error instanceof ConflictError || (error as { code?: string }).code === 'P2003') return NextResponse.json({ error: 'Conflict', message: 'Проект связан с финансовыми документами и не может быть удалён.' }, { status: 409 })
    if ((error as { statusCode?: number }).statusCode === 404) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if ((error as { statusCode?: number }).statusCode === 401) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if ((error as { statusCode?: number }).statusCode === 403) return NextResponse.json({ error: 'Forbidden', message: error instanceof Error ? error.message : undefined }, { status: 403 })
    console.error('Failed to delete project:', error)
    return NextResponse.json(
      { error: 'Failed to delete project', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
