/**
 * Project Status History API
 *
 * GET /api/projects/[id]/history
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function GET(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const actor = await getSession()
    const denied = requireSectionAccess(actor, 'projects')
    if (denied) return denied
    if (!actor) return NextResponse.json({error:'Unauthorized'},{status:401})
    const { id } = await params
    const project = await prisma.project.findFirst({
      where: { id, deletedAt:null, ...(canViewAllProjects(actor.roleCodes)?{}:{managerId:actor.id}) },
      select: { ProjectStatusHistory: {
        orderBy: { changedAt:'desc' },
        include: { User: { select:{id:true,name:true,email:true} } },
      } },
    })
    if (!project) return NextResponse.json({error:'Not found',message:'Заказ не найден.'},{status:404})
    return NextResponse.json({data:project.ProjectStatusHistory})
  } catch (error) {
    console.error('Failed to fetch project history:', error)
    return NextResponse.json(
      { error: 'Failed to fetch history', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
