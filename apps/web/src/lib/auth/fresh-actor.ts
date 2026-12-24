import type { Prisma } from '@prisma/client'
import type { SessionUser } from './session'
import { isRoleCode } from './roles'
import { lockUserAdministration } from './user-mutation'

/**
 * FIN-B.2 fresh authorization at command entry: U0 user-admin advisory, then
 * U1 current User row FOR UPDATE. The returned roles/active state come from the
 * database state serialized by those locks, never from the request's stale copy.
 */
export async function lockFreshActorForUpdate(
  tx: Prisma.TransactionClient,
  expectedActorId: string,
): Promise<SessionUser | null> {
  await lockUserAdministration(tx)
  const rows = await tx.$queryRaw<Array<{
    id: string
    email: string
    name: string
    isActive: boolean
    deletedAt: Date | null
  }>>`
    SELECT "id", "email", "name", "isActive", "deletedAt"
    FROM "User"
    WHERE "id" = ${expectedActorId}
    FOR UPDATE
  `
  const user = rows[0]
  if (!user || !user.isActive || user.deletedAt) return null
  const roles = await tx.userRole.findMany({
    where: { userId: user.id },
    select: { Role: { select: { code: true } } },
  })
  const roleCodes = roles.map(row => row.Role.code).filter(isRoleCode)
  if (!roleCodes.length) return null
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roleCodes,
    isActive: true,
  }
}
