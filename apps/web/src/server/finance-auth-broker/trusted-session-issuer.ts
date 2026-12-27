import { createHash, randomUUID } from 'node:crypto'
import { SignJWT } from 'jose'
import type { PrismaClient } from '@prisma/client'
import { verifyPassword } from '@/lib/auth/password'
import { isRoleCode } from '@/lib/auth/roles'
import { sessionCookieOptions } from '@/lib/auth/cookies'

interface TrustedSessionIssuerOptions {
  db: Pick<PrismaClient, 'user' | '$transaction'>
  privateKey: CryptoKey
  issuer: string
  audience: string
  clock?: () => number
}

/**
 * Runs in the trusted issuer, with the signing private key and session-writing
 * DB login absent from the web runtime. The transport must apply rate limiting.
 */
export function createTrustedSessionIssuer(options: TrustedSessionIssuerOptions) {
  if (options.privateKey.type !== 'private' || options.privateKey.algorithm.name !== 'ECDSA') {
    throw new Error('SESSION_SIGNING_CONFIGURATION')
  }
  const clock = options.clock ?? Date.now
  return async (email: string, password: string) => {
    if (typeof email !== 'string' || typeof password !== 'string' ||
      !email.trim() || !password || email.length > 320 || password.length > 1024) return null
    const candidate = await options.db.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: { id: true, passwordHash: true, isActive: true, deletedAt: true },
    })
    if (!candidate?.isActive || candidate.deletedAt || !await verifyPassword(password, candidate.passwordHash)) return null
    return options.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${candidate.id} FOR UPDATE`
      const user = await tx.user.findUnique({
        where: { id: candidate.id },
        select: {
          id: true, email: true, name: true, passwordHash: true, isActive: true, deletedAt: true,
          UserRole: { select: { Role: { select: { code: true } } } },
        },
      })
      if (!user?.isActive || user.deletedAt || user.passwordHash !== candidate.passwordHash) return null
      const roleCodes = user.UserRole.map(({ Role }) => Role.code).filter(isRoleCode)
      if (!roleCodes.length) return null
      const epoch = Math.floor(clock() / 1000)
      const expiresAt = epoch + sessionCookieOptions.maxAge
      const sid = randomUUID()
      const token = await new SignJWT({ email: user.email, name: user.name, roleCodes })
        .setProtectedHeader({ alg: 'ES256' }).setSubject(user.id).setJti(sid)
        .setIssuer(options.issuer).setAudience(options.audience).setIssuedAt(epoch).setExpirationTime(expiresAt)
        .sign(options.privateKey)
      await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(epoch * 1000) }, select: { id: true } })
      await tx.refreshToken.create({ data: {
        id: sid, userId: user.id, token: createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(expiresAt * 1000),
      }, select: { id: true } })
      return { token, user: { id: user.id, name: user.name, email: user.email, roleCodes, isActive: true } }
    })
  }
}
