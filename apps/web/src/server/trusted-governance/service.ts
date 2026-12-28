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

export type AuthenticationResult =
  | { state: 'ACTIVE'; session: GovernanceSession }
  | { state: 'EXPIRED' }
  | { state: 'INVALID' }
  | { state: 'IDENTITY_MISMATCH' }
  | { state: 'NOT_ACTIVE' }
  | { state: 'DB_ERROR' }

type SignedIdentity =
  | { state: 'VALID' | 'EXPIRED'; sub: string; sid: string }
  | { state: 'INVALID' }

const digest = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')

function respond(response: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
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

function jwtErrorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code) : ''
}

/**
 * Common authority for future privileged commands. It is deliberately
 * fail-closed: only ACTIVE with matching identity is usable; expired invalid,
 * inactive/mismatched and DB failures are distinct, never a successful actor.
 * The HTTP logout path uses verifySignedIdentity only to reach the atomic DB
 * state machine in crm_governance.logout_session; it never gains authority.
 */
export function createGovernanceAuthority(options: TrustedGovernanceOptions) {
  const issuer = options.issuer ?? process.env.AUTH_ISSUER ?? 'pro-mebel-erp'
  const audience = options.audience ?? process.env.AUTH_AUDIENCE ?? 'pro-mebel-erp-users'

  async function authenticate(token: string): Promise<AuthenticationResult> {
    let payload: JWTPayload
    try {
      const verified = await jwtVerify(token, options.verificationKey, {
        issuer, audience, algorithms: ['ES256'], requiredClaims: ['sub', 'jti', 'iat', 'exp'],
      })
      payload = verified.payload
    } catch (error) {
      return { state: jwtErrorCode(error) === 'ERR_JWT_EXPIRED' ? 'EXPIRED' : 'INVALID' }
    }
    if (!payload.sub || !payload.jti) return { state: 'INVALID' }
    let row: SessionRow | undefined
    try {
      const rows = await options.db.$queryRawUnsafe<SessionRow[]>(
        'SELECT * FROM crm_identity_guard.resolve_session($1)', digest(token),
      )
      row = rows[0]
    } catch {
      return { state: 'DB_ERROR' }
    }
    if (!row) return { state: 'NOT_ACTIVE' }
    if (row.user_id !== payload.sub || row.sid !== payload.jti) return { state: 'IDENTITY_MISMATCH' }
    return { state: 'ACTIVE', session: rowToSession(row) }
  }

  async function verifySignedIdentity(token: string): Promise<SignedIdentity> {
    try {
      // The destructive/idempotent path may revoke an already expired browser
      // session. Signature and claims are still checked; DB compares ownership.
      await compactVerify(token, options.verificationKey, { algorithms: ['ES256'] })
      const payload = decodeJwt(token)
      if (payload.iss !== issuer || !audienceMatches(payload.aud, audience)) return { state: 'INVALID' }
      if (typeof payload.sub !== 'string' || !payload.sub ||
          typeof payload.jti !== 'string' || !payload.jti ||
          typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) ||
          typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) return { state: 'INVALID' }
      if (typeof payload.nbf === 'number' && payload.nbf > Math.floor(Date.now() / 1000) + 5) return { state: 'INVALID' }
      return {
        state: payload.exp <= Math.floor(Date.now() / 1000) ? 'EXPIRED' : 'VALID',
        sub: payload.sub, sid: payload.jti,
      }
    } catch {
      return { state: 'INVALID' }
    }
  }

  return { issuer, audience, authenticate, verifySignedIdentity }
}

/**
 * Separate trusted governance boundary. It has only a verification public key
 * and the crm_governance_svc DB login; tokens and headers are never logged.
 * B.2 exposes only health and idempotent self-logout.
 */
export function createTrustedGovernanceService(options: TrustedGovernanceOptions) {
  const version = options.version ?? 'sec02b2'
  const authority = createGovernanceAuthority(options)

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
        respond(response, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST' })
        return
      }
      request.resume()
      const token = bearer(request)
      if (!token) {
        respond(response, 401, { ok: false, error: 'UNAUTHORIZED' })
        return
      }
      const identity = await authority.verifySignedIdentity(token)
      if (identity.state === 'INVALID') {
        respond(response, 401, { ok: false, error: 'UNAUTHORIZED' })
        return
      }
      try {
        // B2-R02: ownership is decided inside the same locked DB transaction
        // that performs the conditional UPDATE of revokedAt. The result is an
        // explicit state, never a bare "not active => allow".
        const rows = await options.db.$queryRawUnsafe<Array<{ state: string }>>(
          'SELECT crm_governance.logout_session($1,$2,$3) AS state',
          digest(token), identity.sub, identity.sid,
        )
        const state = rows[0]?.state
        if (state === 'ACTIVE_REVOKED' || state === 'EXPIRED_REVOKED') {
          respond(response, 200, { ok: true, revoked: true })
        } else if (state === 'ALREADY_REVOKED') {
          respond(response, 200, { ok: true, revoked: false })
        } else if (state === 'INVALID' || state === 'IDENTITY_MISMATCH' || state === 'INACTIVE') {
          respond(response, 401, { ok: false, error: 'UNAUTHORIZED' })
        } else {
          respond(response, 503, { ok: false, error: 'SERVICE_UNAVAILABLE' })
        }
      } catch {
        respond(response, 503, { ok: false, error: 'SERVICE_UNAVAILABLE' })
      }
      return
    }
    if (path === '/health') {
      respond(response, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET' })
      return
    }
    respond(response, 404, { ok: false, error: 'NOT_FOUND' })
  })
}

export { digest as governanceTokenDigest }
export type { VerificationKey }
