import type { Prisma } from '@prisma/client'
import type { SessionUser } from '@/lib/auth/session'
import { isAdminOrDirector } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'

export type ActAccessMode = 'read' | 'create' | 'edit' | 'sign'

export function actProjectScope(actor: SessionUser, mode: ActAccessMode): Prisma.ProjectWhereInput {
  const all = mode === 'read' ? canViewAllProjects(actor.roleCodes)
    : mode === 'sign' || mode === 'create' ? isAdminOrDirector(actor)
    : actor.roleCodes.includes('admin')
  if (all) return { deletedAt: null }
  const own: Prisma.ProjectWhereInput = { managerId: actor.id }
  const assigned: Prisma.ProjectWhereInput = {
    Contact: { is: { type: 'person' } },
    Installation: { some: { InstallationWorker: { some: { userId: actor.id } } } },
  }
  return { deletedAt: null, OR: [own, ...(mode !== 'edit' && actor.roleCodes.includes('installer') ? [assigned] : [])] }
}
