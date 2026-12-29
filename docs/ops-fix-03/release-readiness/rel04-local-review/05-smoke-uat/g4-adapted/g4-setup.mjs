import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const W = 'D:/CLAUDE/Project/unified-crm-finance/apps/web';
const S = 'D:/CLAUDE/Project/unified-crm-finance/.session/rel04';
const require = createRequire(W + '/package.json');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const DB = 'unified_crm_g4_01a_verify';
const psql = 'D:/CLAUDE/tools/pgsql/bin/psql.exe';
const envFile = fs.readFileSync(path.join(W, '.env'), 'utf8');
const baseEnv = { ...process.env };
for (const line of envFile.split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/); if (m) baseEnv[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
const u = new URL(baseEnv.DATABASE_URL); u.pathname = '/' + DB; u.search = ''; u.hash = ''; u.hostname = '127.0.0.1'; const dsn = u.toString();
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'pipe', maxBuffer: 100 * 1024 * 1024, ...opts });
run(psql, ['-U', 'postgres', '-h', '127.0.0.1', '-p', '5432', '-d', 'postgres', '-c', 'DROP DATABASE IF EXISTS ' + DB + ' WITH (FORCE);']);
run(psql, ['-U', 'postgres', '-h', '127.0.0.1', '-p', '5432', '-d', 'postgres', '-c', 'CREATE DATABASE ' + DB + ';']);
run(process.execPath, [path.join(W, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], { cwd: W, env: { ...baseEnv, DATABASE_URL: dsn } });
const creds = {};
for (const prefix of ['ADMIN','OPS03E_D','OPS03E_M','OPS03E_S','OPS03E_B']) {
  creds[prefix] = { email: 'rel04-' + prefix.toLowerCase() + '-' + randomBytes(3).toString('hex') + '@example.test', password: randomBytes(24).toString('hex') };
}
const seedEnv = { ...baseEnv, DATABASE_URL: dsn, CRM_BOOTSTRAP_ADMIN_EMAIL: creds.ADMIN.email, CRM_BOOTSTRAP_ADMIN_PASSWORD: creds.ADMIN.password };
const seedOut = run(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'prisma/seed.ts', '--pilot'], { cwd: W, env: seedEnv }).toString();
console.log('canonical seed:', seedOut.split(/\r?\n/).slice(-1)[0]);
const prisma = new PrismaClient({ datasourceUrl: dsn });
const roles = { OPS03E_D: 'director', OPS03E_M: 'manager_designer', OPS03E_S: 'supply', OPS03E_B: 'accountant' };
try {
  if (!(await prisma.user.findUnique({ where: { email: creds.ADMIN.email } }))) throw new Error('canonical admin missing');
  for (const [prefix, roleCode] of Object.entries(roles)) {
    const role = await prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
    const user = await prisma.user.create({ data: { id: randomUUID(), email: creds[prefix].email, name: 'REL04 ' + prefix, passwordHash: await bcrypt.hash(creds[prefix].password, 12), isActive: true, updatedAt: new Date() } });
    await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  }
} finally { await prisma.$disconnect(); }
fs.writeFileSync(path.join(S, 'g4.env.json'), JSON.stringify({ dsn, creds }, null, 2) + '\n', 'utf8');
console.log('G4_SEED_OK', Object.keys(creds).join(','));
