import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { compactVerify, decodeJwt, importSPKI, jwtVerify, type JWTPayload } from 'jose'
import type { PrismaClient } from '@prisma/client'

type VerificationKey = Awaited<ReturnType<typeof importSPKI>>

export interface GovernanceSession {
  id: string
  email: string
  name: string
  roleCodes: string[]
  sid: string
  expiresAt: Date
}

export interface TrustedGovernanceOptions {
  db: PrismaClient
  verificationKey: VerificationKey
  issuer?: string
  audience?: string
  version?: string
}

type SessionRow = {
  user_id: string
  email: string
  name: string
  role_codes: string[] | null
  sid: string
  expires_at: Date | string
}

const digest = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')

function respond(response: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
  })
  response.end(payload)
}

function bearer(request: IncomingMessage): string | null {
  const value = request.headers.authorization
  if (typeof value !== 'string') return null
  const match = /^Bearer ([^\s]+)$/i.exec(value)
  return match && match[1].length <= 8192 ? match[1] : null
}

function audienceMatches(value: JWTPayload['aud'], expected: string) {
  return typeof value === 'string' ? value === expected : Array.isArray(value) && value.includes(expected)
}

function rowToSession(row: SessionRow): GovernanceSession {
  return {
    id: row.user_id,
    email: row.email,
    name: row.name,
    roleCodes: row.role_codes ?? [],
    sid: row.sid,
    expiresAt: new Date(row.expires_at),
  }
}

/**
 * Separate trusted governance boundary. It has only a verification public key
 * and the crm_governance_svc DB login; tokens and headers are never logged.
 * B.2 exposes only health and idempotent self-logout.
 */
export function createTrustedGovernanceService(options: TrustedGovernanceOptions) {
  const issuer = options.issuer ?? process.env.AUTH_ISSUER ?? 'pro-mebel-erp'
  const audience = options.audience ?? process.env.AUTH_AUDIENCE ?? 'pro-mebel-erp-users'
  const version = options.version ?? 'sec02b2'

  async function authenticateSession(token: string): Promise<GovernanceSession | null> {
    try {
      const { payload } = await jwtVerify(token, options.verificationKey, {
        issuer, audience, algorithms: ['ES256'], requiredClaims: ['sub', 'jti', 'iat', 'exp'],
      })
      if (!payload.sub || !payload.jti) return null
      const rows = await options.db.$queryRawUnsafe<SessionRow[]>(
        'SELECT * FROM crm_identity_guard.resolve_session($1)', digest(token),
      )
      const row = rows[0]
      if (!row || row.user_id !== payload.sub || row.sid !== payload.jti) return null
      return rowToSession(row)
    } catch {
      return null
    }
  }

  async function signedSessionForLogout(token: string): Promise<boolean> {
    try {
      // Logout is idempotent and must also clear an expired/re-visited browser
      // session. Validate signature, issuer, audience and identity claims here;
      // expiry is intentionally not a reason to deny revocation of this token.
      await compactVerify(token, options.verificationKey, { algorithms: ['ES256'] })
      const payload = decodeJwt(token)
      return payload.iss === issuer && audienceMatches(payload.aud, audience) &&
        typeof payload.sub === 'string' && payload.sub.length > 0 &&
        typeof payload.jti === 'string' && payload.jti.length > 0 &&
        typeof payload.exp === 'number' && Number.isFinite(payload.exp)
    } catch {
      return false
    }
  }

  return createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (request, response) => {
    const path = request.url ?? ''
    if (request.method === 'GET' && path === '/health') {
      try {
        await options.db.$queryRawUnsafe('SELECT 1 AS ok')
        respond(response, 200, { ok: true, service: 'trusted-governance', version })
      } catch {
        respond(response, 503, { ok: false, service: 'trusted-governance' })
      }
      return
    }
    if (path === '/session/logout') {
      if (request.method !== 'POST') {
        respond(response, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' })
        return
      }
      request.resume()
      const token = bearer(request)
      if (!token) {
        respond(response, 401, { ok: false, error: 'UNAUTHORIZED' })
        return
      }
      // Active sessions pass the common ES256 + live DB-session authority.
      // Only an already expired/revoked signed token falls back to the
      // idempotent revocation path; it cannot gain any authority from it.
      const liveSession = await authenticateSession(token)
      if (!liveSession && !await signedSessionForLogout(token)) {
        respond(response, 401, { ok: false, error: 'UNAUTHORIZED' })
        return
      }
      try {
        const rows = await options.db.$queryRawUnsafe<Array<{ changed: boolean }>>(
          'SELECT crm_governance.logout_session($1) AS changed', digest(token),
        )
        respond(response, 200, { ok: true, revoked: Boolean(rows[0]?.changed) })
      } catch {
        respond(response, 503, { ok: false, error: 'SERVICE_UNAVAILABLE' })
      }
      return
    }
    respond(response, 404, { ok: false, error: 'NOT_FOUND' })
  })
}

export { digest as governanceTokenDigest }
export type { VerificationKey }
