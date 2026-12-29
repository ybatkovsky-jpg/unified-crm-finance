process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
const R = 'D:/CLAUDE/Project/unified-crm-finance';
const W = R + '/apps/web';
const S = R + '/.session/rel04';
const NODE = 'C:/Program Files/nodejs/node.exe';
const PSQL = 'D:/CLAUDE/tools/pgsql/bin/psql.exe';
const DB = process.env.REL04_STAGE_DB || 'crm_rel04_stage';
const envFile = fs.readFileSync(path.join(W, '.env'), 'utf8');
const baseEnv = {};
for (const line of envFile.split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/); if (m) baseEnv[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
const dbUrl = (user, password) => { const u = new URL(baseEnv.DATABASE_URL); u.pathname = '/' + DB; u.search = ''; u.hash = ''; if (user) { u.username = user; u.password = password; } return u.toString(); };
const rootUrl = dbUrl();
const sql = (q) => execFileSync(PSQL, ['-U','postgres','-h','127.0.0.1','-p','5432','-d',DB,'-v','ON_ERROR_STOP=1','-tA','-c',q], { timeout: 60000, maxBuffer: 20*1024*1024 }).toString().trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const procs = [];
const result = { startedAt: new Date().toISOString(), db: DB, sha: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: R, encoding: 'utf8' }).stdout.trim(), checks: {} };
function start(name, args, env, logName, cwd) {
  const fd = fs.openSync(path.join(S, logName), 'w');
  const p = spawn(NODE, args, { cwd: cwd || W, env, stdio: ['ignore', fd, fd], windowsHide: true });
  procs.push({ name, p, fd });
  return p;
}
async function waitForText(logName, needle, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = fs.readFileSync(path.join(S, logName), 'utf8');
    if (t.includes(needle)) return true;
    await sleep(300);
  }
  return false;
}
async function waitHealth(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); if (r.status === 200) return true; } catch {}
    await sleep(500);
  }
  return false;
}
let nextProc = null;
try {
  const active = sql('SELECT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover)');
  if (active !== 't') { sql('SELECT crm_finance_guard.activate_receipt_cutover()'); }
  result.checks.cutoverActive = sql('SELECT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover)') === 't';
  const rolePasswords = {};
  const roleDefs = [['rel04_app','crm_finance_runtime'],['rel04_issuer','crm_trusted_session_issuer'],['rel04_broker','crm_finance_auth_broker']];
  for (const [role, group] of roleDefs) {
    const pw = randomBytes(24).toString('hex'); rolePasswords[role] = pw;
    sql("DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='" + role + "') THEN CREATE ROLE " + role + " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS PASSWORD '" + pw + "'; END IF; END $$;");
    sql("ALTER ROLE " + role + " WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS PASSWORD '" + pw + "';");
    sql("GRANT " + group + ' TO ' + role);
  }
  const govPw = randomBytes(24).toString('hex');
  sql("ALTER ROLE crm_governance_svc WITH PASSWORD '" + govPw + "';");
  // keys
  const CERT = path.join(S, 'certs');
  const privPath = path.join(CERT, 'auth-private.pem'), pubPath = path.join(CERT, 'auth-public.pem');
  if (!fs.existsSync(privPath) || !fs.existsSync(pubPath)) {
    const ec = path.join(CERT, 'ec-key.pem');
    execFileSync('C:/Program Files/Git/usr/bin/openssl.exe', ['ecparam','-name','prime256v1','-genkey','-noout','-out',ec]);
    execFileSync('C:/Program Files/Git/usr/bin/openssl.exe', ['pkcs8','-topk8','-nocrypt','-in',ec,'-out',privPath]);
    execFileSync('C:/Program Files/Git/usr/bin/openssl.exe', ['ec','-in',ec,'-pubout','-out',pubPath]);
  }
  const privPem = fs.readFileSync(privPath, 'utf8'), pubPem = fs.readFileSync(pubPath, 'utf8');
  const hmac = randomBytes(32).toString('hex');
  const version = 'rel04-' + Date.now().toString(36);
  const from = Math.floor(Date.now() / 1000) - 60, until = from + 86400;
  sql("UPDATE crm_finance_guard.auth_keyver SET status='RETIRING', retire_at=COALESCE(retire_at, now()) WHERE status='ACTIVE'");
  sql("INSERT INTO crm_finance_guard.auth_keyver (version, material, status, valid_from, valid_until) VALUES ('" + version + "', decode('" + hmac + "','hex'), 'ACTIVE', to_timestamp(" + from + "), to_timestamp(" + until + "))");
  const issuer = 'pro-mebel-erp', audience = 'pro-mebel-erp-users';
  const brokerEnv = { ...process.env, NODE_ENV: 'production', AUTH_ISSUER_DATABASE_URL: dbUrl('rel04_issuer', rolePasswords.rel04_issuer), AUTH_BROKER_DATABASE_URL: dbUrl('rel04_broker', rolePasswords.rel04_broker), AUTH_TRUSTED_PRIVATE_KEY: privPem, AUTH_TRUSTED_PUBLIC_KEY: pubPem, AUTH_ISSUER: issuer, AUTH_AUDIENCE: audience, AUTH_BROKER_PORT: '3101', AUTH_BROKER_LISTEN_HOST: '127.0.0.1', FIN_BROKER_HMAC_KEY: hmac, FIN_BROKER_KEY_VERSION: version, FIN_BROKER_KEY_VALID_FROM: String(from), FIN_BROKER_KEY_VALID_UNTIL: String(until) };
  start('broker', ['--import','tsx','scripts/trusted-auth-service.ts'], brokerEnv, 'broker.log');
  result.checks.brokerReady = await waitForText('broker.log', 'Trusted auth service ready 3101');
  const govEnv = { ...process.env, NODE_ENV: 'production', GOVERNANCE_DATABASE_URL: dbUrl('crm_governance_svc', govPw), AUTH_TRUSTED_PUBLIC_KEY: pubPem, GOVERNANCE_SERVICE_PORT: '3200', GOVERNANCE_LISTEN_HOST: '127.0.0.1' };
  start('governance', ['--import','tsx','scripts/trusted-governance-service.ts'], govEnv, 'governance.log');
  result.checks.governanceReady = await waitForText('governance.log', 'Trusted governance service ready 3200');
  const nextEnv = { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', DATABASE_URL: dbUrl('rel04_app', rolePasswords.rel04_app), AUTH_SECRET: randomBytes(32).toString('hex'), SESSION_COOKIE_SECURE: 'true', APP_URL: 'https://localhost:3443', TRUSTED_PROXY_CLIENT_IP_HEADER: 'x-real-ip', AUTH_TRUSTED_PUBLIC_KEY: pubPem, AUTH_BROKER_URL: 'http://127.0.0.1:3101', GOVERNANCE_ENABLED: '1', GOVERNANCE_SERVICE_URL: 'http://127.0.0.1:3200', AUTH_ISSUER: issuer, AUTH_AUDIENCE: audience };
  for (const k of ['CRM_PILOT_CLAIMS_ENABLED','CRM_PILOT_LEARNING_ENABLED']) delete nextEnv[k];
  nextProc = start('next', ['node_modules/next/dist/bin/next','start','-p','3018','-H','127.0.0.1'], nextEnv, 'stage-next.log');
  const proxyEnv = { ...process.env, BACKEND_PORT: '3018', HTTPS_PORT: '3443', HTTP_PORT: '3080', PUBLIC_HOST: 'localhost:3443' };
  start('proxy', ['https-proxy.mjs'], proxyEnv, 'proxy.log', S);
  result.checks.httpsHealth = await waitHealth('https://127.0.0.1:3443/api/health', 60000);
  if (!result.checks.httpsHealth) throw new Error('HTTPS health not ready');
  // security tests
  const sec = spawnSync(NODE, ['security-test.mjs'], { cwd: S, env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, encoding: 'utf8', timeout: 240000 });
  fs.writeFileSync(path.join(S, 'security-test.log'), (sec.stdout || '') + (sec.stderr || ''), 'utf8');
  result.checks.securityExit = sec.status;
  result.checks.securitySummary = (sec.stdout || '').split(/\r?\n/).filter(l => l.startsWith('SECURITY_TESTS')).slice(-1)[0] || null;
  // restricted role checks
  const appUrl = dbUrl('rel04_app', rolePasswords.rel04_app);
  const qRole = (q, expectFail = false) => {
    try { return { ok: true, out: execFileSync(PSQL, ['-X', '-v', 'ON_ERROR_STOP=1', '-tA', '-c', q, appUrl], { timeout: 30000, maxBuffer: 10 * 1024 * 1024 }).toString().trim() }; }
    catch (e) { return { ok: false, err: String(e.stderr || e.message || e).slice(-300), expectedFail: expectFail }; }
  };
  result.checks.restricted = {
    identity: qRole("SELECT current_user || '|super=' || rolsuper || '|bypassrls=' || rolbypassrls FROM pg_roles WHERE rolname=current_user"),
    memberships: qRole("SELECT string_agg(granted.rolname, ',') FROM pg_auth_members am JOIN pg_roles granted ON granted.oid=am.roleid WHERE am.member=(SELECT oid FROM pg_roles WHERE rolname=current_user)"),
    createTableDenied: qRole('CREATE TABLE rel04_forbidden_table (x int)', true),
    closedAuthorityDenied: qRole('SELECT count(*) FROM crm_finance_guard.claim_settlement_authority', true),
    auditUpdateDenied: qRole('UPDATE "AuditLog" SET action=action WHERE false', true),
    selectPayments: qRole('SELECT count(*) FROM "ProjectPayment"'),
  };
  // monitoring: detect DOWN after stopping Next
  const monLog = path.join(S, 'monitor.log'); try { fs.unlinkSync(monLog); } catch {}
  const mon = spawn(NODE, ['monitor-health.mjs', 'https://127.0.0.1:3443/api/health', monLog], { cwd: S, env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, stdio: 'ignore', windowsHide: true });
  let monitorUp = false; for (let i = 0; i < 40; i++) { if (fs.existsSync(monLog) && fs.readFileSync(monLog, 'utf8').includes('UP')) { monitorUp = true; break; } await sleep(500); }
  try { execFileSync('taskkill', ['/PID', String(nextProc.pid), '/T', '/F'], { windowsHide: true, timeout: 15000, stdio: 'ignore' }); } catch {}
  let monitorDown = false; for (let i = 0; i < 60; i++) { if (fs.existsSync(monLog) && fs.readFileSync(monLog, 'utf8').includes('DOWN')) { monitorDown = true; break; } await sleep(500); }
  const monExit = await new Promise(r => { if (mon.exitCode !== null) r(mon.exitCode); else { const t = setTimeout(() => { try { execFileSync('taskkill', ['/PID', String(mon.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {} r(124); }, 15000); mon.once('exit', c => { clearTimeout(t); r(c); }); } });
  result.checks.monitoring = { monitorUp, monitorDown, monitorExit: monExit, log: fs.readFileSync(monLog, 'utf8') };
  result.checks.serverLogTail = fs.readFileSync(path.join(S, 'stage-next.log'), 'utf8').slice(-1500);
  // secrets not in server log
  result.checks.serverLogNoSecrets = !/rel04_app|rel04_issuer|rel04_broker|BEGIN PRIVATE KEY|pro_session=[A-Za-z0-9_-]{20,}/.test(fs.readFileSync(path.join(S, 'stage-next.log'), 'utf8'));
} catch (e) {
  result.error = e instanceof Error ? e.message : String(e);
} finally {
  for (const { name, p, fd } of procs) {
    try { if (p.exitCode === null) execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, timeout: 15000, stdio: 'ignore' }); } catch {}
    try { fs.closeSync(fd); } catch {}
  }
  await sleep(1000);
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(S, 'trusted-stand-result.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(result, null, 2));
}
process.exit(result.error || (result.checks.securityExit && result.checks.securityExit !== 0) || result.checks.restrictedAllPass === false || result.checks.monitoring?.monitorExit !== 0 ? 1 : 0);
