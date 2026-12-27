export class TrustedGovernanceUnavailable extends Error {
  readonly statusCode = 503
  constructor() { super('Служба защищённого управления недоступна.') }
}

/** Rollout switch: off by default, so pre-cutover/local flows remain unchanged. */
export function governanceLogoutEnabled() {
  return process.env.GOVERNANCE_ENABLED === '1'
}

export async function trustedGovernanceLogout(sessionToken: string): Promise<{ revoked: boolean }> {
  const url = process.env.GOVERNANCE_SERVICE_URL
  if (!url) throw new TrustedGovernanceUnavailable()
  try {
    const target = new URL('/session/logout', url)
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('GOVERNANCE_URL')
    const response = await fetch(target, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    })
    if (response.status === 401 || response.status === 403) return { revoked: false }
    if (!response.ok) throw new Error('GOVERNANCE_UNAVAILABLE')
    const body = await response.json() as { ok?: unknown; revoked?: unknown }
    if (body.ok !== true || typeof body.revoked !== 'boolean') throw new Error('GOVERNANCE_RESPONSE')
    return { revoked: body.revoked }
  } catch {
    throw new TrustedGovernanceUnavailable()
  }
}
