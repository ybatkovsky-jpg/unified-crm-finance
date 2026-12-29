import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const R = 'D:/CLAUDE/Project/unified-crm-finance';
const W = R + '/apps/web';
const S = R + '/.session/rel04';
const { dsn, creds } = JSON.parse(fs.readFileSync(path.join(S, 'g4.env.json'), 'utf8'));
const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: R, encoding: 'utf8' }).stdout.trim();
const sha = process.argv[2] || head;
const runId = process.argv[3] || ('adapt' + Date.now().toString(36));
const outRoot = path.join(S, 'g4-adapted-out');
fs.mkdirSync(outRoot, { recursive: true });
const logFile = path.join(S, 'g4-adapted-run.log'), errFile = path.join(S, 'g4-adapted-run.err.log');
const env = { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', DATABASE_URL: dsn, AUTH_SECRET: randomBytes(32).toString('hex'), SESSION_COOKIE_SECURE: 'false', RATE_LIMIT_AUTH_PER_MIN: '100', APP_URL: 'http://127.0.0.1:3177' };
for (const k of ['CRM_PILOT_CLAIMS_ENABLED','CRM_PILOT_LEARNING_ENABLED','AUTH_TRUSTED_PUBLIC_KEY','AUTH_BROKER_URL']) delete env[k];
const logFd = fs.openSync(logFile, 'w'), errFd = fs.openSync(errFile, 'w');
const t0 = Date.now();
const server = spawn('C:/Program Files/nodejs/node.exe', ['node_modules/next/dist/bin/next', 'start', '-p', '3173', '-H', '127.0.0.1'], { cwd: W, env: { ...env, APP_URL: 'http://127.0.0.1:3173' }, stdio: ['ignore', logFd, errFd], windowsHide: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let exitCode = -1; let killed = false;
try {
  let up = false;
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) break;
    try { const r = await fetch('http://127.0.0.1:3173/api/health', { signal: AbortSignal.timeout(1500) }); if (r.status === 200) { up = true; break; } } catch {}
    await sleep(500);
  }
  if (!up) throw new Error('server not healthy');
  console.log('G4 adapted server healthy in', Date.now() - t0, 'ms');
  // REL04-OBS-01 controlled bootstrap: category via standard API, reference Setting via Prisma (as accepted CI smoke-pilot).
  {
    const origin = 'http://127.0.0.1:3173';
    const lr = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ email: creds.ADMIN.email, password: creds.ADMIN.password }) });
    if (lr.status !== 200) throw new Error('bootstrap admin login failed ' + lr.status);
    const cookie = lr.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const catRes = await fetch(origin + '/api/categories', { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'REL04 Выплаты исполнителям ' + runId, type: 'expense', isActive: true }) });
    const catJson = await catRes.json().catch(() => null);
    if (catRes.status !== 201 || !catJson?.data?.id) throw new Error('bootstrap category create failed ' + catRes.status + ' ' + JSON.stringify(catJson).slice(0, 200));
    const category = catJson.data;
    const require = createRequire(W + '/package.json');
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient({ datasourceUrl: dsn });
    try {
      const before = await prisma.setting.findUnique({ where: { key: 'finance.performerPayoutCategoryId' } });
      await prisma.setting.upsert({ where: { key: 'finance.performerPayoutCategoryId' }, update: { value: category.id }, create: { id: randomUUID(), key: 'finance.performerPayoutCategoryId', value: category.id, type: 'string' } });
      const after = await prisma.setting.findUnique({ where: { key: 'finance.performerPayoutCategoryId' } });
      const catCheck = await prisma.category.findUnique({ where: { id: category.id } });
      const snapshot = { observation: 'REL04-OBS-01', createdAt: new Date().toISOString(), projectSha: sha, runId, method: { category: 'POST /api/categories (standard API, admin session)', setting: 'Prisma setting.upsert (controlled bootstrap, same as accepted CI smoke-pilot)' }, category: { id: category.id, name: catCheck?.name, type: catCheck?.type, isActive: catCheck?.isActive }, settingKey: 'finance.performerPayoutCategoryId', before: before ? { value: before.value } : null, after: after ? { value: after.value } : null, activeExpenseCategory: catCheck?.type === 'expense' && catCheck?.isActive === true };
      fs.writeFileSync(path.join(S, 't04b-bootstrap-result.json'), JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
      console.log('T04B_BOOTSTRAP', JSON.stringify({ categoryId: category.id, settingBefore: before ? before.value : null, settingAfter: after?.value, active: snapshot.activeExpenseCategory }));
    } finally { await prisma.$disconnect(); }
  }
  const pyEnv = { ...process.env, ...Object.fromEntries(Object.entries(creds).flatMap(([p, c]) => [[p + '_EMAIL', c.email], [p + '_PASSWORD', c.password]])),
    OPS03G_G4_DSN: dsn, OPS03G_G4_ORIGIN: 'http://127.0.0.1:3173', OPS03G_G4_SHA: sha, OPS03G_G4_OUT: outRoot, OPS03G_G4_RUN: runId };
  const py = spawn('python.exe', ['-u', path.join(S, 'g4-adapted', 'opsfix03g-g4-01-standard.py')], { cwd: W, env: pyEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const pyLog = fs.openSync(path.join(S, 'g4-adapted-harness.log'), 'w');
  py.stdout.on('data', d => fs.writeSync(pyLog, d));
  py.stderr.on('data', d => fs.writeSync(pyLog, d));
  exitCode = await new Promise((resolve) => { const t = setTimeout(() => { killed = true; try { spawnSync('taskkill', ['/PID', String(py.pid), '/T', '/F'], { windowsHide: true }); } catch {} resolve(124); }, 540000); py.once('exit', (c) => { clearTimeout(t); resolve(c ?? 1); }); });
  fs.closeSync(pyLog);
} catch (e) { console.error('G4_ADAPTED_RUN_ERROR', e instanceof Error ? e.message : String(e)); exitCode = exitCode === -1 ? 2 : exitCode; }
finally {
  try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }); } catch {}
  await sleep(1000);
  try { fs.closeSync(logFd); fs.closeSync(errFd); } catch {}
}
console.log(JSON.stringify({ exitCode, killed, sha, runId, elapsedMs: Date.now() - t0, outDir: path.join(outRoot, sha.slice(0, 8) + '-' + runId) }));
process.exit(exitCode === 0 ? 0 : 1);
