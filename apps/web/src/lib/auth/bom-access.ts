import type { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { canModify } from './permissions'
import { canViewAllProjects, canWriteBom, hasSection } from './roles'
import { getSession } from './session'

type BomResource = { projectId: string } | { bomId: string } | { itemId: string }
type BomAction = 'read' | 'write' | 'delete'

export async function requireBomAccess(resource: BomResource, action: BomAction = 'read', tx: Prisma.TransactionClient = prisma as unknown as Prisma.TransactionClient) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })

  const { id, roleCodes } = session
  const forbidden = () => NextResponse.json({ error: 'Forbidden', message: 'Спецификация вам недоступна.' }, { status: 403 })
  if (!hasSection(roleCodes, 'projects') && (action !== 'read' || !hasSection(roleCodes, 'procurement'))) return forbidden()

  const target = 'projectId' in resource ? { id: resource.projectId }
    : 'bomId' in resource ? { BOM: { id: resource.bomId } }
    : { BOM: { BOMItem: { some: { id: resource.itemId } } } }
  const project = await tx.project.findFirst({ where: { ...target, deletedAt: null }, select: { managerId: true } })
  if (!project) return NextResponse.json({ error: 'Not found', message: 'Заказ или спецификация не найдены.' }, { status: 404 })

  const owner = project.managerId === id
  if (action === 'delete' && !canModify(session, owner)) return forbidden()
  if (action === 'write' && !canWriteBom(roleCodes, owner)) return forbidden()
  if (action === 'read' && !owner && !canViewAllProjects(roleCodes)) return forbidden()
  return null
}
