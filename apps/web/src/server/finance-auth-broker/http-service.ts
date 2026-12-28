import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { checkRateLimit } from '@/lib/auth/rate-limiter'
import type { ReceiptOperation } from '@/lib/finance/receipt-grant-contract'
import type { ClaimExecutionOperation } from '@/lib/finance/claim-execution-grant-contract'
import { issueClaimExecutionGrant, issueReceiptGrant, type TrustedGrantAuthority } from './issue-grant'
import type { createTrustedSessionIssuer } from './trusted-session-issuer'

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    length += bytes.length
    if (length > 65536) throw new Error('BROKER_BODY_LIMIT')
    chunks.push(bytes)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('BROKER_BODY_INVALID')
  return value
}

function respond(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

/** Separate internal service; request bodies, tokens, credentials and keys are never logged. */
export function createTrustedAuthService(
  login: ReturnType<typeof createTrustedSessionIssuer>,
  authority: TrustedGrantAuthority,
) {
  return createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (request, response) => {
    if (request.method !== 'POST' || !['/session/login', '/receipt/grant', '/claim/grant'].includes(request.url ?? '')) {
      respond(response, 404, { error: 'NOT_FOUND' })
      return
    }
    let body: Record<string, unknown>
    try { body = await readJson(request) }
    catch {
      respond(response, 400, { error: 'INVALID_REQUEST' })
      return
    }
    try {
      if (request.url === '/session/login') {
        if (typeof body.email !== 'string' || typeof body.password !== 'string' ||
          body.email.length > 320 || body.password.length > 1024) {
          respond(response, 400, { error: 'INVALID_REQUEST' })
          return
        }
        const accountLimit = checkRateLimit('trusted-login:' + body.email.trim().toLowerCase(), 5)
        const networkLimit = checkRateLimit('trusted-login-peer:' + (request.socket.remoteAddress ?? 'unknown'), 120)
        if (!accountLimit.allowed || !networkLimit.allowed) {
          respond(response, 429, { error: 'RATE_LIMITED' })
          return
        }
        const session = await login(body.email, body.password)
        respond(response, session ? 200 : 401, session ?? { error: 'UNAUTHORIZED' })
        return
      }
      if (typeof body.sessionToken !== 'string' || body.sessionToken.length > 8192) {
        respond(response, 401, { error: 'UNAUTHORIZED' })
        return
      }
      const grant = request.url === '/claim/grant'
        ? await issueClaimExecutionGrant(authority, body.sessionToken, body.operation as ClaimExecutionOperation)
        : await issueReceiptGrant(authority, body.sessionToken, body.operation as ReceiptOperation)
      respond(response, 200, grant)
    } catch (error) {
      // Only a fixed classification leaves the service boundary.
      const forbidden = error instanceof Error && ['GRANT_UNAUTHORIZED', 'GRANT_FORBIDDEN'].includes(error.message)
      respond(response, forbidden ? 403 : 503, { error: forbidden ? 'GRANT_DENIED' : 'BROKER_UNAVAILABLE' })
    }
  })
}
