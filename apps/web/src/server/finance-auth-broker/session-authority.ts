import { createHash } from 'node:crypto'
import { jwtVerify } from 'jose'
import type { Prisma } from '@prisma/client'
import { canViewAllProjects, isRoleCode } from '@/lib/auth/roles'
import type { GrantSigningKey, TrustedGrantAuthority } from './issue-grant'
import type { ReceiptOperationGrant } from '@/lib/finance/receipt-grant-contract'
import type { ClaimExecutionGrant } from '@/lib/finance/claim-execution-grant-contract'

type BrokerDatabase = Pick<Prisma.TransactionClient, 'refreshToken' | 'project' | '$queryRaw'>

interface AuthorityOptions {
  db: BrokerDatabase
  sessionVerificationKey: Uint8Array | CryptoKey
  sessionAlgorithm?: 'HS256' | 'ES256'
  issuer: string
  audience: string
  activeSigningKey(): Promise<GrantSigningKey | null>
  clock?: () => number
}

/**
 * The database connection and trusted session verification key must be
 * provisioned outside web runtime authority. Session issuance must be
 * protected separately before this authority can be used in production.
 */
export function createTrustedSessionAuthority(options: AuthorityOptions): TrustedGrantAuthority {
  const clock = options.clock ?? Date.now
  return {
    async authenticateSession(token) {
      try {
        const now = new Date(clock())
        const { payload } = await jwtVerify(token, options.sessionVerificationKey, {
          issuer: options.issuer,
          audience: options.audience,
          algorithms: [options.sessionAlgorithm ?? 'HS256'],
          requiredClaims: ['sub', 'jti', 'iat', 'exp'],
          currentDate: now,
        })
        if (!payload.sub || !payload.jti || typeof payload.exp !== 'number') return null
        const session = await options.db.refreshToken.findFirst({
          where: {
            id: payload.jti, userId: payload.sub, token: createHash('sha256').update(token, 'utf8').digest('hex'),
            revokedAt: null, expiresAt: { gt: now },
          },
          select: {
            expiresAt: true,
            User: { select: {
              id: true, name: true, email: true, isActive: true, deletedAt: true,
              UserRole: { select: { Role: { select: { code: true } } } },
            } },
          },
        })
        if (!session?.User.isActive || session.User.deletedAt) return null
        const user = session.User
        const roleCodes = user.UserRole.map(({ Role }) => Role.code).filter(isRoleCode)
        if (!roleCodes.length) return null
        return {
          id: user.id, name: user.name, email: user.email, isActive: user.isActive, roleCodes,
          expiresAtSeconds: Math.min(payload.exp, Math.floor(session.expiresAt.getTime() / 1000)),
        }
      } catch {
        return null
      }
    },
    async isProjectAuthorized(actor, projectId) {
      const project = await options.db.project.findFirst({
        where: { id: projectId, deletedAt: null, ...(canViewAllProjects(actor.roleCodes) ? {} : { managerId: actor.id }) },
        select: { id: true },
      })
      return project !== null
    },
    activeSigningKey: options.activeSigningKey,
    async registerGrant(grant: ReceiptOperationGrant) {
      try {
        await options.db.$queryRaw`SELECT crm_finance_guard.register_grant(${grant.payload}, ${grant.mac})`
      } catch {
        throw new Error('GRANT_REGISTRATION_DENIED')
      }
    },
    async registerClaimExecutionGrant(grant: ClaimExecutionGrant) {
      try {
        await options.db.$queryRaw`SELECT crm_finance_guard.register_claim_execution_grant(${grant.payload}, ${grant.mac})`
      } catch {
        throw new Error('GRANT_REGISTRATION_DENIED')
      }
    },
  }
}
