import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { resolveSession } = vi.hoisted(() => ({ resolveSession: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ resolveSession }))

import { proxy } from '@/proxy'
import {
  mayRunLazyReadWrites,
  normalizeOrigin,
  stateChangingOriginDenied,
  trustedAppOrigin,
} from '@/lib/auth/trusted-origin'
import { getClientIP } from '@/lib/auth/rate-limiter'
import { getConfiguredPublicOrigin, getPublicOrigin } from '@/lib/google-calendar/config'

const ORIGIN = 'https://crm.example'
const req = (url: string, init: RequestInit = {}) => new Request(url, init)

beforeEach(() => {
  vi.resetAllMocks()
  resolveSession.mockResolvedValue({ id: 'u1', roleCodes: ['admin'], isActive: true })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('trusted origin (REL-03-FIX-03)', () => {
  it('normalizes only absolute http(s) origins without credentials', () => {
    expect(normalizeOrigin('https://crm.example/app?x=1')).toBe('https://crm.example')
    expect(normalizeOrigin('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(normalizeOrigin('ftp://crm.example')).toBeNull()
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull()
    expect(normalizeOrigin('https://user:pass@crm.example')).toBeNull()
    expect(normalizeOrigin('')).toBeNull()
    expect(normalizeOrigin(undefined)).toBeNull()
  })

  it('uses only APP_URL as the trusted origin (never forwarded headers)', () => {
    vi.stubEnv('APP_URL', 'https://crm.example/prefix')
    expect(trustedAppOrigin()).toBe(ORIGIN)
    vi.stubEnv('APP_URL', 'not a url')
    expect(trustedAppOrigin()).toBeNull()
  })

  it('accepts a state-changing request with the configured Origin and rejects foreign origins', () => {
    vi.stubEnv('APP_URL', ORIGIN)
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST', headers: { origin: ORIGIN } }))).toBeNull()
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST', headers: { origin: 'https://evil.example' } }))).toBe('untrusted-origin')
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST', headers: { origin: 'null' } }))).toBe('untrusted-origin')
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'GET', headers: { origin: 'https://evil.example' } }))).toBeNull()
  })

  it('requires an explicitly configured origin for browser-signalled mutations (fail closed)', () => {
    vi.stubEnv('APP_URL', undefined as unknown as string)
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/auth/login', { method: 'POST', headers: { origin: ORIGIN } }))).toBe('trusted-origin-not-configured')
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/auth/login', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } }))).toBe('trusted-origin-not-configured')
    // Non-browser client: no Origin and no Sec-Fetch-Site — no CSRF vector.
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST' }))).toBeNull()
  })

  it('R3-FINAL-01: cookie-authenticated mutation without Origin/Sec-Fetch-Site requires a trusted Referer', () => {
    vi.stubEnv('APP_URL', ORIGIN)
    const cookie = { cookie: 'pro_session=valid' }
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/tasks', { method: 'POST', headers: cookie }))).toBe('untrusted-referer')
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/tasks', { method: 'POST', headers: { ...cookie, referer: ORIGIN + '/tasks' } }))).toBeNull()
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/tasks', { method: 'POST', headers: { ...cookie, referer: 'https://evil.example/tasks' } }))).toBe('untrusted-referer')
    // No session cookie: non-browser server integration without Origin/Site still allowed.
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/tasks', { method: 'POST', headers: { cookie: 'other=1' } }))).toBeNull()
    // Without APP_URL even a Referer cannot be verified.
    vi.stubEnv('APP_URL', undefined as unknown as string)
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/tasks', { method: 'POST', headers: { ...cookie, referer: ORIGIN + '/tasks' } }))).toBe('untrusted-referer')
  })

  it('rejects cross-site/same-site fetch metadata and allows same-origin/none', () => {
    vi.stubEnv('APP_URL', ORIGIN)
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }))).toBe('untrusted-site')
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST', headers: { 'sec-fetch-site': 'same-site' } }))).toBe('untrusted-site')
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } }))).toBeNull()
    expect(stateChangingOriginDenied(req(ORIGIN + '/api/deals', { method: 'POST', headers: { 'sec-fetch-site': 'none' } }))).toBeNull()
  })

  describe('proxy enforcement', () => {
    beforeEach(() => {
      vi.stubEnv('APP_URL', ORIGIN)
    })

    it('checks Origin on login and logout (public endpoints included)', async () => {
      const badLogin = new NextRequest(ORIGIN + '/api/auth/login', { method: 'POST', headers: { origin: 'https://evil.example' } })
      expect((await proxy(badLogin)).status).toBe(403)
      const badLogout = new NextRequest(ORIGIN + '/api/auth/logout', { method: 'POST', headers: { origin: 'https://evil.example' } })
      expect((await proxy(badLogout)).status).toBe(403)
      const goodLogin = new NextRequest(ORIGIN + '/api/auth/login', { method: 'POST', headers: { origin: ORIGIN } })
      expect((await proxy(goodLogin)).status).toBe(200)
      const goodLogout = new NextRequest(ORIGIN + '/api/auth/logout', { method: 'POST', headers: { origin: ORIGIN } })
      expect((await proxy(goodLogout)).status).toBe(200)
    })

    it('rejects cross-site state-changing API calls but allows safe GET', async () => {
      resolveSession.mockResolvedValue({ id: 'u1', roleCodes: ['admin'], isActive: true })
      const evil = new NextRequest(ORIGIN + '/api/tasks', { method: 'POST', headers: { origin: 'https://evil.example', cookie: 'pro_session=valid' } })
      expect((await proxy(evil)).status).toBe(403)
      const get = new NextRequest(ORIGIN + '/api/tasks', { headers: { cookie: 'pro_session=valid' } })
      expect((await proxy(get)).status).toBe(200)
    })

    it('R3-FINAL-01: enforces Referer for cookie mutations without Origin/Sec-Fetch-Site, including logout', async () => {
      const noHeaders = new NextRequest(ORIGIN + '/api/auth/logout', { method: 'POST', headers: { cookie: 'pro_session=valid' } })
      expect((await proxy(noHeaders)).status).toBe(403)
      const foreignRef = new NextRequest(ORIGIN + '/api/auth/logout', { method: 'POST', headers: { cookie: 'pro_session=valid', referer: 'https://evil.example/' } })
      expect((await proxy(foreignRef)).status).toBe(403)
      const trustedRef = new NextRequest(ORIGIN + '/api/auth/logout', { method: 'POST', headers: { cookie: 'pro_session=valid', referer: ORIGIN + '/deals' } })
      expect((await proxy(trustedRef)).status).toBe(200)
    })
  })

  it('allows lazy GET writes only for ordinary same-origin / non-browser reads', () => {
    vi.stubEnv('APP_URL', ORIGIN)
    vi.stubEnv('NODE_ENV', 'production')
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks', { headers: { 'sec-fetch-site': 'cross-site' } }))).toBe(false)
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks', { headers: { 'sec-fetch-site': 'same-site' } }))).toBe(false)
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks', { headers: { 'sec-fetch-site': 'same-origin', origin: ORIGIN } }))).toBe(true)
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks'))).toBe(true)
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks', { headers: { origin: 'https://evil.example' } }))).toBe(false)
    vi.stubEnv('APP_URL', undefined as unknown as string)
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks', { headers: { 'sec-fetch-site': 'same-origin' } }))).toBe(false)
  })

  it('R3-FINAL-02: HEAD never triggers lazy writes (GET only)', () => {
    vi.stubEnv('APP_URL', ORIGIN)
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks', { method: 'HEAD' }))).toBe(false)
    expect(mayRunLazyReadWrites(req(ORIGIN + '/api/tasks', { method: 'GET' }))).toBe(true)
  })
})

describe('client IP trust (REL-03-FIX-05)', () => {
  it('ignores spoofable X-Forwarded-For/X-Real-IP unless a trusted proxy header is configured', () => {
    vi.stubEnv('TRUSTED_PROXY_CLIENT_IP_HEADER', undefined as unknown as string)
    expect(getClientIP(req(ORIGIN + '/', { headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' } }))).toBe('untrusted')
    vi.stubEnv('TRUSTED_PROXY_CLIENT_IP_HEADER', 'x-real-ip')
    expect(getClientIP(req(ORIGIN + '/', { headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' } }))).toBe('5.6.7.8')
    expect(getClientIP(req(ORIGIN + '/', { headers: { 'x-real-ip': 'not an ip' } }))).toBe('untrusted')
    expect(getClientIP(req(ORIGIN + '/'))).toBe('untrusted')
  })

  it('uses the right-most XFF entry only when XFF is explicitly the trusted proxy header', () => {
    vi.stubEnv('TRUSTED_PROXY_CLIENT_IP_HEADER', 'x-forwarded-for')
    expect(getClientIP(req(ORIGIN + '/', { headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.7' } }))).toBe('10.0.0.7')
  })
})

describe('OAuth public origin (REL-03-FIX-03)', () => {
  it('uses APP_URL and ignores attacker-controlled forwarded headers', () => {
    vi.stubEnv('APP_URL', 'https://crm.example/')
    vi.stubEnv('GOOGLE_REDIRECT_URI', undefined as unknown as string)
    expect(getConfiguredPublicOrigin()).toBe(ORIGIN)
    const r = req('http://internal:3000/api/integrations/google/connect', {
      headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https', host: 'evil.example' },
    })
    expect(getPublicOrigin(r)).toBe(ORIGIN)
    expect(getPublicOrigin()).toBe(ORIGIN)
  })

  it('falls back to the origin of GOOGLE_REDIRECT_URI and fails closed when neither is configured', () => {
    vi.stubEnv('APP_URL', undefined as unknown as string)
    vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://crm.example/api/integrations/google/callback')
    expect(getConfiguredPublicOrigin()).toBe(ORIGIN)
    vi.stubEnv('GOOGLE_REDIRECT_URI', undefined as unknown as string)
    expect(getConfiguredPublicOrigin()).toBeNull()
    expect(() => getPublicOrigin(req(ORIGIN + '/', { headers: { 'x-forwarded-host': 'evil.example' } }))).toThrow()
  })
})
