import type { ReceiptOperation, ReceiptOperationGrant } from '@/lib/finance/receipt-grant-contract'
import type { ClaimExecutionGrant, ClaimExecutionOperation } from '@/lib/finance/claim-execution-grant-contract'
import type { SessionUser } from './session'

export class TrustedBrokerUnavailable extends Error {
  readonly statusCode = 503
  constructor() { super('Служба защищённой авторизации недоступна.') }
}

async function brokerRequest<T>(path: string, body: unknown): Promise<T | null> {
  const url = process.env.AUTH_BROKER_URL
  if (!process.env.AUTH_TRUSTED_PUBLIC_KEY || !url) throw new TrustedBrokerUnavailable()
  try {
    const target = new URL(path, url)
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('BROKER_URL')
    const response = await fetch(target, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000), cache: 'no-store',
    })
    if (response.status === 401 || response.status === 403 || response.status === 429) return null
    if (!response.ok) throw new Error('BROKER_UNAVAILABLE')
    return await response.json() as T
  } catch {
    throw new TrustedBrokerUnavailable()
  }
}

export function trustedBrokerLogin(email: string, password: string) {
  return brokerRequest<{ token: string; user: SessionUser }>('/session/login', { email, password })
}

export function trustedBrokerReceiptGrant(sessionToken: string, operation: ReceiptOperation) {
  return brokerRequest<ReceiptOperationGrant>('/receipt/grant', { sessionToken, operation })
}

export function trustedBrokerClaimExecutionGrant(sessionToken: string, operation: ClaimExecutionOperation) {
  return brokerRequest<ClaimExecutionGrant>('/claim/grant', { sessionToken, operation })
}
