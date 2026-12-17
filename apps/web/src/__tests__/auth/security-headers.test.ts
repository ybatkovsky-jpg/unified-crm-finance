import {afterEach,describe,expect,it,vi} from 'vitest'

afterEach(()=>{vi.unstubAllEnvs();vi.resetModules()})

describe('release security configuration',()=>{
 it('requires Secure, HttpOnly and SameSite=Lax in production by default',async()=>{
  vi.stubEnv('NODE_ENV','production');vi.stubEnv('SESSION_COOKIE_SECURE',undefined)
  vi.resetModules()
  const {SESSION_COOKIE,sessionCookieOptions}=await import('@/lib/auth/cookies')
  expect(SESSION_COOKIE).toBe('pro_session')
  expect(sessionCookieOptions).toMatchObject({secure:true,httpOnly:true,sameSite:'lax',path:'/',maxAge:604800})
  expect(sessionCookieOptions).not.toHaveProperty('domain')
 })
 it('keeps the existing explicit local HTTP testing exception',async()=>{
  vi.stubEnv('NODE_ENV','production');vi.stubEnv('SESSION_COOKIE_SECURE','false')
  vi.resetModules()
  const {sessionCookieOptions}=await import('@/lib/auth/cookies')
  expect(sessionCookieOptions).toMatchObject({secure:false,httpOnly:true,sameSite:'lax',path:'/'})
 })
 it('disables server branding and unsafe-eval in production CSP',async()=>{
  vi.stubEnv('NODE_ENV','production');vi.resetModules()
  const {default:config}=await import('../../../next.config')
  expect(config.poweredByHeader).toBe(false)
  const headers=(await config.headers!())[0].headers
  const get=(key:string)=>headers.find(h=>h.key===key)?.value
  expect(get('X-Content-Type-Options')).toBe('nosniff')
  expect(get('X-Frame-Options')).toBe('DENY')
  expect(get('Content-Security-Policy')).toContain("script-src 'self' 'unsafe-inline';")
  expect(get('Content-Security-Policy')).not.toContain('unsafe-eval')
  expect(get('Content-Security-Policy')).toContain("object-src 'none'")
  expect(get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  expect(get('Strict-Transport-Security')).toBeUndefined() // HTTPS edge only
 })
 it('keeps eval only in the development policy',async()=>{
  vi.stubEnv('NODE_ENV','development');vi.resetModules()
  const {default:config}=await import('../../../next.config')
  const headers=(await config.headers!())[0].headers
  expect(headers.find(h=>h.key==='Content-Security-Policy')?.value).toContain("'unsafe-eval'")
 })
})
