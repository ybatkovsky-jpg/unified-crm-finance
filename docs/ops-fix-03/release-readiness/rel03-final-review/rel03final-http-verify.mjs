/**
 * REL-03-FIX HTTP verification (local production build, isolated SQLite-free).
 * Usage: node rel03fix-http-verify.mjs <off|on>
 * Prints PASS/FAIL lines; writes JSON to .session/rel03fix-http-<mode>.json
 */
import { writeFileSync } from 'node:fs'

const base = process.env.TEST_BASE || 'http://127.0.0.1:3100'
const mode = process.argv[2]
const email = process.env.TEST_ADMIN_EMAIL
const password = process.env.TEST_ADMIN_PASSWORD
const origin = base
const results = []
const add = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`)
}
const request = async (path, { method = 'GET', headers = {}, body, cookie } = {}) => {
  const h = { ...headers }
  if (body !== undefined) h['content-type'] = 'application/json'
  if (cookie) h.cookie = cookie
  const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' })
  const text = await res.text()
  return { status: res.status, headers: res.headers, text }
}

async function main() {
  if (!['off', 'on'].includes(mode)) throw new Error('mode must be off|on')
  if (!email || !password) throw new Error('TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD required')

  // --- public endpoints / security headers ---
  const health = await request('/api/health')
  add('GET /api/health -> 200', health.status === 200, `status=${health.status}`)
  add('security header nosniff', health.headers.get('x-content-type-options') === 'nosniff')
  add('security header X-Frame-Options DENY', health.headers.get('x-frame-options') === 'DENY')
  add('no X-Powered-By', health.headers.get('x-powered-by') === null)
  const csp = health.headers.get('content-security-policy') || ''
  add('CSP without unsafe-eval', csp.includes("script-src 'self' 'unsafe-inline'") && !csp.includes('unsafe-eval'))
  const anonDeals = await request('/api/deals')
  add('GET /api/deals without cookie -> 401', anonDeals.status === 401, `status=${anonDeals.status}`)
  const anonPage = await request('/deals')
  add('GET /deals without cookie -> 307 to login', anonPage.status === 307 && (anonPage.headers.get('location') || '').startsWith('/login'), `status=${anonPage.status} location=${anonPage.headers.get('location')}`)

  // --- unauthenticated module responses (OFF -> 404; ON -> 401 / login redirect) ---
  const anonClaims = await request('/api/claims')
  const anonLearning = await request('/api/learning')
  const anonLearningPage = await request('/learning')
  if (mode === 'off') {
    add('OFF: unauth /api/claims -> 404', anonClaims.status === 404, `status=${anonClaims.status}`)
    add('OFF: unauth /api/learning -> 404', anonLearning.status === 404, `status=${anonLearning.status}`)
    add('OFF: unauth /learning -> 404', anonLearningPage.status === 404, `status=${anonLearningPage.status}`)
  } else {
    add('ON: unauth /api/claims -> 401', anonClaims.status === 401, `status=${anonClaims.status}`)
    add('ON: unauth /api/learning -> 401', anonLearning.status === 401, `status=${anonLearning.status}`)
    add('ON: unauth /learning -> redirect login', anonLearningPage.status === 307 && (anonLearningPage.headers.get('location') || '').startsWith('/login'), `status=${anonLearningPage.status}`)
  }

  // --- CSRF on login (public endpoint) ---
  const badOriginLogin = await request('/api/auth/login', { method: 'POST', headers: { origin: 'https://evil.example' }, body: { email, password } })
  add('login with foreign Origin -> 403', badOriginLogin.status === 403, `status=${badOriginLogin.status}`)
  add('login with foreign Origin sets no cookie', (badOriginLogin.headers.getSetCookie?.() || []).length === 0)
  const login = await request('/api/auth/login', { method: 'POST', headers: { origin }, body: { email, password } })
  add('login with trusted Origin -> 200', login.status === 200, `status=${login.status}`)
  const setCookies = login.headers.getSetCookie?.() || []
  const sessionSet = setCookies.find((c) => c.startsWith('pro_session='))
  add('login sets pro_session cookie', !!sessionSet)
  if (!sessionSet) throw new Error('no session cookie')
  add('cookie HttpOnly', /;\s*HttpOnly/i.test(sessionSet))
  add('cookie SameSite=Lax', /;\s*SameSite=Lax/i.test(sessionSet))
  add('cookie Secure in production', /;\s*Secure/i.test(sessionSet))
  add('cookie Path=/', /;\s*Path=\//i.test(sessionSet))
  add('cookie no Domain', !/;\s*Domain=/i.test(sessionSet))
  const cookie = sessionSet.split(';')[0]
  const me = await request('/api/auth/me', { cookie })
  add('GET /api/auth/me with cookie -> 200', me.status === 200 && me.text.includes(email.split('@')[0]), `status=${me.status}`)

  // --- authenticated module responses (OFF -> 404; ON -> 200) ---
  const claims = await request('/api/claims', { cookie })
  const learning = await request('/api/learning', { cookie })
  const learningPage = await request('/learning', { cookie })
  const deals = await request('/api/deals', { cookie })
  if (mode === 'off') {
    add('OFF: authenticated /api/claims -> 404', claims.status === 404, `status=${claims.status}`)
    add('OFF: authenticated /api/learning -> 404', learning.status === 404, `status=${learning.status}`)
    add('OFF: authenticated /learning -> 404', learningPage.status === 404, `status=${learningPage.status}`)
  } else {
    add('ON: authenticated /api/claims -> 200', claims.status === 200, `status=${claims.status}`)
    add('ON: authenticated /api/learning -> 200', learning.status === 200, `status=${learning.status}`)
    add('ON: authenticated /learning -> 200', learningPage.status === 200, `status=${learningPage.status}`)
  }
  add(`authenticated /api/deals -> 200 (${mode})`, deals.status === 200, `status=${deals.status}`)

  // --- password policy via API (server-side; enforced in both modes) ---
  const suffix = Date.now()
  const userEmail = `rel03-fix-${suffix}@example.invalid`
  const validPassword = 'Rel03-Fix-User-Pass-2026'
  const longName = 'Очень длинный тестовый пароль'
  const createShort = await request('/api/users', { method: 'POST', headers: { origin }, cookie, body: { email: userEmail, name: 'REL03 Test', password: 'short-14-chars', roleCodes: ['manager_designer'] } })
  add('POST /api/users short password -> 400', createShort.status === 400, `status=${createShort.status}`)
  const createOversize = await request('/api/users', { method: 'POST', headers: { origin }, cookie, body: { email: userEmail, name: 'REL03 Test', password: 'я'.repeat(40), roleCodes: ['manager_designer'] } })
  add('POST /api/users >72-byte password -> 400', createOversize.status === 400, `status=${createOversize.status}`)
  const csrfCreate = await request('/api/users', { method: 'POST', headers: { origin: 'https://evil.example' }, cookie, body: { email: userEmail, name: 'REL03 Test', password: validPassword, roleCodes: ['manager_designer'] } })
  add('POST /api/users foreign Origin -> 403', csrfCreate.status === 403, `status=${csrfCreate.status}`)
  const createOk = await request('/api/users', { method: 'POST', headers: { origin }, cookie, body: { email: userEmail, name: 'REL03 Test', password: validPassword, roleCodes: ['manager_designer'] } })
  add('POST /api/users 15+ char password -> 201', createOk.status === 201, `status=${createOk.status} body=${createOk.text.slice(0, 120)}`)
  let createdId = null
  try { createdId = JSON.parse(createOk.text).user?.id ?? null } catch { /* ignore */ }
  add('created user has id', !!createdId)
  if (createdId) {
    const patchShort = await request(`/api/users/${createdId}`, { method: 'PATCH', headers: { origin }, cookie, body: { password: 'short-14-chars' } })
    add('PATCH /api/users/[id] short password -> 400', patchShort.status === 400, `status=${patchShort.status}`)
    const patchOversize = await request(`/api/users/${createdId}`, { method: 'PATCH', headers: { origin }, cookie, body: { password: 'a'.repeat(73) } })
    add('PATCH /api/users/[id] >72-byte password -> 400', patchOversize.status === 400, `status=${patchOversize.status}`)
    const patchOk = await request(`/api/users/${createdId}`, { method: 'PATCH', headers: { origin }, cookie, body: { password: validPassword + 'b' } })
    add('PATCH /api/users/[id] valid password -> 200', patchOk.status === 200, `status=${patchOk.status}`)
  }

  // R3-FINAL-01: cookie-authenticated mutation without Origin/Sec-Fetch-Site must prove trusted Referer.
  const noProvenance = await request('/api/users', { method: 'POST', cookie, body: { email: userEmail + '.x', name: 'REL03 NoProv', password: 'short', roleCodes: ['manager_designer'] } })
  add('cookie mutation without Origin/Sec-Fetch-Site/Referer -> 403', noProvenance.status === 403, `status=${noProvenance.status}`)
  const refererOnly = await request('/api/users', { method: 'POST', headers: { referer: origin + '/' }, cookie, body: { email: userEmail + '.x', name: 'REL03 Ref', password: 'short', roleCodes: ['manager_designer'] } })
  add('cookie mutation with trusted Referer (no Origin) reaches route -> 400', refererOnly.status === 400, `status=${refererOnly.status}`)
  const foreignReferer = await request('/api/users', { method: 'POST', headers: { referer: 'https://evil.example/' }, cookie, body: { email: userEmail + '.x', name: 'REL03 Ref', password: 'short', roleCodes: ['manager_designer'] } })
  add('cookie mutation with foreign Referer (no Origin) -> 403', foreignReferer.status === 403, `status=${foreignReferer.status}`)
  const logoutNoProvenance = await request('/api/auth/logout', { method: 'POST', cookie })
  add('logout with cookie and no provenance -> 403', logoutNoProvenance.status === 403, `status=${logoutNoProvenance.status}`)

  // --- CSRF on logout + session revocation ---
  const logoutEvil = await request('/api/auth/logout', { method: 'POST', headers: { origin: 'https://evil.example' }, cookie })
  add('logout with foreign Origin -> 403', logoutEvil.status === 403, `status=${logoutEvil.status}`)
  const meAfterEvil = await request('/api/auth/me', { cookie })
  add('session still valid after foreign-origin logout', meAfterEvil.status === 200, `status=${meAfterEvil.status}`)
  const logout = await request('/api/auth/logout', { method: 'POST', headers: { origin }, cookie })
  add('logout with trusted Origin -> 200', logout.status === 200, `status=${logout.status}`)
  const meAfter = await request('/api/auth/me', { cookie })
  add('session revoked after logout (me -> 401)', meAfter.status === 401, `status=${meAfter.status}`)
  const claimsAfter = await request('/api/claims', { cookie })
  if (mode === 'off') add('OFF: revoked session /api/claims -> 404 (module off)', claimsAfter.status === 404, `status=${claimsAfter.status}`)
  else add('ON: revoked session /api/claims -> 401', claimsAfter.status === 401, `status=${claimsAfter.status}`)

  const failed = results.filter((r) => !r.pass)
  const summary = { mode, productBase: base, tests: results.length, passed: results.length - failed.length, failed: failed.length, results }
  writeFileSync(new URL(`./rel03fix-http-${mode}.json`, import.meta.url), JSON.stringify(summary, null, 2))
  console.log(`REL03_FIX_HTTP_${mode.toUpperCase()}_${failed.length === 0 ? 'ALL_PASS' : 'FAIL'} tests=${results.length} failed=${failed.length}`)
  process.exitCode = failed.length === 0 ? 0 : 1
}

main().catch((e) => { console.error('REL03_FIX_HTTP_ERROR', e?.stack || e); process.exitCode = 1 })
