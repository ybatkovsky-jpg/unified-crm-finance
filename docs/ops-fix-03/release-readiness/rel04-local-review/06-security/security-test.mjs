process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
const S = 'D:/CLAUDE/Project/unified-crm-finance/.session/rel04';
const stand = JSON.parse(fs.readFileSync(path.join(S, 'stand.env.json'), 'utf8'));
const APP = 'https://localhost:3443';
const BASE = 'https://127.0.0.1:3443';
const ALT = 'https://127.0.0.2:3443';
const results = [];
function check(name, cond, detail) { results.push({ name, pass: !!cond, detail: detail === undefined ? null : detail }); }
async function req(url, opts = {}) { return await fetch(url, { redirect: 'manual', ...opts }); }
const originHeaders = (extra = {}) => ({ origin: APP, ...extra });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// 1. health + headers
{
  const r = await req(BASE + '/api/health');
  let j = null; try { j = await r.json(); } catch {}
  check('health_200', r.status === 200 && j?.status === 'UP' && j?.services?.db === 'OK', { status: r.status, body: j });
  const hs = JSON.stringify(j || {});
  check('health_no_secrets', !/secret|password|token|postgresql/i.test(hs), null);
  const l = await req(BASE + '/login');
  const h = l.headers;
  const csp = h.get('content-security-policy') || '';
  check('security_headers', l.status === 200 && !h.get('x-powered-by') && h.get('x-frame-options') === 'DENY' && h.get('x-content-type-options') === 'nosniff', { status: l.status, xPoweredBy: h.get('x-powered-by'), xfo: h.get('x-frame-options'), xcto: h.get('x-content-type-options') });
  check('csp_prod_no_unsafe_eval', csp.includes("default-src 'self'") && !csp.includes("unsafe-eval") && csp.includes("object-src 'none'"), { csp });
  check('hsts_at_proxy', (h.get('strict-transport-security') || '').includes('max-age=300'), { hsts: h.get('strict-transport-security') });
}
// 2. HTTP -> HTTPS redirect
{
  const r = await req('http://127.0.0.1:3080/login?x=1');
  check('http_redirect_https', [301,302,307,308].includes(r.status) && (r.headers.get('location') || '') === 'https://localhost:3443/login?x=1', { status: r.status, location: r.headers.get('location') });
}
// 3. login trusted origin + cookie attrs
let cookie = ''; let rawSetCookie = '';
{
  const r = await req(BASE + '/api/auth/login', { method: 'POST', headers: originHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ email: stand.adminEmail, password: stand.adminPassword }) });
  const setCookies = r.headers.getSetCookie();
  rawSetCookie = setCookies.find(c => c.startsWith('pro_session=')) || '';
  const cookiePart = rawSetCookie.split(';')[0] || '';
  cookie = cookiePart;
  check('login_trusted_origin_200', r.status === 200 && cookie.startsWith('pro_session='), { status: r.status });
  const lc = rawSetCookie.toLowerCase();
  check('cookie_secure', /;\s*secure\b/.test(lc), { hasSecure: /;\s*secure\b/.test(lc) });
  check('cookie_httponly', /;\s*httponly\b/.test(lc), null);
  check('cookie_samesite_lax', /;\s*samesite=lax\b/.test(lc), null);
  check('cookie_path_root', /;\s*path=\//.test(lc), null);
  check('cookie_no_domain', !/;\s*domain=/.test(lc), null);
  check('cookie_max_age', /;\s*max-age=604800\b/.test(lc), null);
}
// 4. flags OFF routes
for (const p of ['/api/claims', '/api/learning', '/learning']) {
  const r = await req(BASE + p, { headers: { cookie } });
  check('module_off_404 ' + p, r.status === 404, { status: r.status });
}
// 5. CSRF matrix on mutating route POST /api/deals with invalid body (CSRF pass => 400)
async function csrf(name, headers, expectStatus, body = {}) {
  const r = await req(BASE + '/api/deals', { method: 'POST', headers: { cookie, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  check(name, r.status === expectStatus, { status: r.status });
}
await csrf('csrf_evil_origin_403', { origin: 'https://evil.example' }, 403);
await csrf('csrf_missing_origin_no_referer_403', {}, 403);
await csrf('csrf_evil_referer_403', { referer: 'https://evil.example/x' }, 403);
await csrf('csrf_origin_null_403', { origin: 'null' }, 403);
await csrf('csrf_sec_fetch_cross_site_403', { origin: APP, 'sec-fetch-site': 'cross-site' }, 403);
await csrf('csrf_sec_fetch_same_site_403', { origin: APP, 'sec-fetch-site': 'same-site' }, 403);
await csrf('csrf_trusted_origin_pass_400', { origin: APP }, 400);
await csrf('csrf_trusted_referer_pass_400', { referer: APP + '/deals' }, 400);
await csrf('csrf_trusted_origin_same_origin_pass_400', { origin: APP, 'sec-fetch-site': 'same-origin' }, 400);
// 6. tampered cookie -> 401
{
  const r = await req(BASE + '/api/deals', { headers: { cookie: 'pro_session=abc.def.ghi' } });
  check('tampered_cookie_401', r.status === 401, { status: r.status });
}
// 7. logout revokes cookie
{
  const r = await req(BASE + '/api/auth/logout', { method: 'POST', headers: { ...originHeaders(), cookie } });
  check('logout_200', r.status === 200, { status: r.status });
  const after = await req(BASE + '/api/deals', { headers: { cookie } });
  check('logged_out_session_401', after.status === 401, { status: after.status });
}
// 8. rate limit per real source IP: bind client localAddress=127.0.0.2 -> proxy sets x-real-ip=127.0.0.2
function loginFrom(localAddress, email, password, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ email, password });
    const r = https.request({ host: '127.0.0.1', port: 3443, path: '/api/auth/login', method: 'POST', localAddress, rejectUnauthorized: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), origin: APP, ...extraHeaders } }, (res) => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, retryAfter: res.headers['retry-after'], body: d.slice(0, 200) })); });
    r.on('error', reject); r.end(body);
  });
}
{
  const statuses = [];
  for (let i = 0; i < 5; i++) {
    const r = await loginFrom('127.0.0.2', 'nobody-rel04@example.test', 'WrongPassword-123456');
    statuses.push(r.status);
  }
  const sixth = await loginFrom('127.0.0.2', stand.adminEmail, stand.adminPassword);
  check('login_rate_limit_5_per_minute', statuses.every(s => s === 401) && sixth.status === 429, { firstFive: statuses, sixth: sixth.status, retryAfter: sixth.retryAfter });
  const spoof = await loginFrom('127.0.0.2', stand.adminEmail, stand.adminPassword, { 'x-real-ip': '10.9.9.9', 'x-forwarded-for': '10.9.9.9' });
  check('spoofed_client_ip_header_ignored', spoof.status === 429, { status: spoof.status });
  const other = await loginFrom('127.0.0.1', stand.adminEmail, stand.adminPassword);
  check('rate_limit_independent_bucket', other.status === 200, { status: other.status });
}
// 9. forged proxy host / proto do not affect trusted origin on login CSRF
{
  const r = await req(BASE + '/api/auth/login', { method: 'POST', headers: { origin: 'https://evil.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'http', 'content-type': 'application/json' }, body: JSON.stringify({ email: stand.adminEmail, password: stand.adminPassword }) });
  check('forged_forwarded_headers_no_trust', r.status === 403, { status: r.status });
}
const out = { app: APP, passed: results.filter(r => r.pass).length, total: results.length, results };
fs.writeFileSync(path.join(S, 'security-test-results.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
for (const r of results) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.name + (r.pass ? '' : ' ' + JSON.stringify(r.detail)));
console.log('SECURITY_TESTS ' + out.passed + '/' + out.total);
process.exit(out.passed === out.total ? 0 : 1);
