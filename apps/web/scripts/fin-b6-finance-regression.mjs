#!/usr/bin/env node
/**
 * FIN-B.6 unified finance regression on disposable PostgreSQL databases.
 * Run from apps/web after npx prisma generate:
 *   node scripts/fin-b6-finance-regression.mjs --out ../../evidence/fin-b6-logs
 * Requirements: PostgreSQL tools (psql), explicit FIN_B6_DATABASE_URL for a disposable test server
 * with CREATEDB-capable user, .env secrets for app/runtime verification. The normal DATABASE_URL
 * is never used as the runner/admin connection. Never prints URL/password. Each script gets a
 * fresh database; only databases successfully created by this run are dropped.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPTS = [
  'fin-a-lock-matrix-db-verify.ts',
  'fin-a-lock07-period-close-db-verify.ts',
  'fin-a-lock09-delete-qualification-db-verify.ts',
  'fin-b1-inventory-valuation-db-verify.ts',
  'fin-b1-inventory-concurrency-db-verify.ts',
  'fin-b2-partial-receipt-db-verify.ts',
  'fin-b2-delivery-db-verify.ts',
  'fin-r01-cost-recognition-db-verify.ts',
  'fin-r01-designer-bonus-db-verify.ts',
  'fin-r01-revenue-recognition-db-verify.ts',
  'fin-r03-auto-earn-concurrency-db-verify.ts',
  'fin-r03-installation-concurrency-db-verify.ts',
  'fin-b3-wip-db-verify.ts',
  'fin-b5-release-db-verify.ts',
]
const SCRIPT_LABELS = {
  'fin-a-lock-matrix-db-verify.ts': 'FIN-A lock matrix',
  'fin-a-lock07-period-close-db-verify.ts': 'FIN-A LOCK-07',
  'fin-a-lock09-delete-qualification-db-verify.ts': 'FIN-A LOCK-09',
  'fin-b1-inventory-valuation-db-verify.ts': 'FIN-B.1 valuation',
  'fin-b1-inventory-concurrency-db-verify.ts': 'FIN-B.1 concurrency',
  'fin-b2-partial-receipt-db-verify.ts': 'FIN-B.2 partial receipt',
  'fin-b2-delivery-db-verify.ts': 'FIN-B.2 delivery',
  'fin-r01-cost-recognition-db-verify.ts': 'FIN-A/R01 cost recognition',
  'fin-r01-designer-bonus-db-verify.ts': 'FIN-A/R01 designer bonus',
  'fin-r01-revenue-recognition-db-verify.ts': 'FIN-A/R01 revenue recognition',
  'fin-r03-auto-earn-concurrency-db-verify.ts': 'FIN-A/R03 auto earn concurrency',
  'fin-r03-installation-concurrency-db-verify.ts': 'FIN-A/R03 installation concurrency',
  'fin-b3-wip-db-verify.ts': 'FIN-B.3 + FIN-B.4 + FIN-B.5.2 WIP release',
  'fin-b5-release-db-verify.ts': 'FIN-B.5.2 act release/oracle',
}
const args = process.argv.slice(2)
const outIndex = args.indexOf('--out')
const outDir = outIndex >= 0 ? resolve(args[outIndex + 1]) : join(WEB, '.fin-b6-logs')
const onlyIndex = args.indexOf('--only')
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : null
const selected = only ? SCRIPTS.filter(s => s === only) : SCRIPTS
if (!selected.length) throw new Error('--only must name one registered finance script')
mkdirSync(outDir, { recursive: true })

// Load .env into child processes without logging any value. Existing environment wins.
const envText = readFileSync(join(WEB, '.env'), 'utf8')
for (const line of envText.split(/\r?\n/)) {
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
  if (!m || process.env[m[1]] !== undefined) continue
  let v = m[2].trim()
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1)
  process.env[m[1]] = v
}
if (!process.env.FIN_B6_DATABASE_URL) throw new Error('FIN_B6_DATABASE_URL is required: provide a separate disposable test-server connection (normal DATABASE_URL is never used)')
const baseUrl = new URL(process.env.FIN_B6_DATABASE_URL)
if (!['localhost', '127.0.0.1', '::1'].includes(baseUrl.hostname)) throw new Error('FIN-B.6 runner refuses non-local PostgreSQL host')
const adminUrl = new URL(baseUrl); adminUrl.pathname = '/postgres'
const psql = process.env.FIN_B6_PSQL || (process.platform === 'win32' && existsSync('D:\\CLAUDE\\tools\\pgsql\\bin\\psql.exe') ? 'D:\\CLAUDE\\tools\\pgsql\\bin\\psql.exe' : 'psql')
const prismaCli = join(WEB, 'node_modules', 'prisma', 'build', 'index.js')
const tsxCli = join(WEB, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const pgEnv = { ...process.env, PGPASSWORD: decodeURIComponent(baseUrl.password), PGCONNECT_TIMEOUT: '10' }
const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)

function run(cmd, argv, env, maxBuffer = 32 * 1024 * 1024) {
  return spawnSync(cmd, argv, { cwd: WEB, env, encoding: 'utf8', maxBuffer, windowsHide: true })
}
function sql(dbName, statement) {
  const r = run(psql, ['-h', baseUrl.hostname.replace(/^\[|\]$/g, ''), '-p', baseUrl.port || '5432', '-U', decodeURIComponent(baseUrl.username), '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-q', '-c', statement], pgEnv)
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${(r.stderr || '').trim().slice(0, 500)}`)
}
function urlFor(dbName) {
  const u = new URL(baseUrl); u.pathname = '/' + dbName; return u.toString()
}
const results = []
let failed = 0
console.log(`FIN-B.6 finance regression: ${selected.length} isolated PostgreSQL databases, output=${outDir}`)
for (const script of selected) {
  const name = script.replace(/\.ts$/, '')
  const db = `unified_crm_fin_b6_${stamp}_${results.length + 1}`.toLowerCase()
  const log = []
  let status = 'FAIL', detail = ''
  let created = false
  const started = Date.now()
  try {
    sql('postgres', `CREATE DATABASE "${db}"`)
    created = true
    const env = { ...process.env, DATABASE_URL: urlFor(db), PGVAR: name, PRCRUN: `${name}_${stamp}`, COST_RUN_ID: `b6cost-${stamp}`, BONUS_RUN_ID: `b6bonus-${stamp}`, R01_RUN_ID: `b6r01-${stamp}`, LOCK07_RUN_ID: `b6lock07-${stamp}`, B5_RUN_ID: `b6b5-${stamp}`, SESSION_COOKIE_SECURE: 'false' }
    const migrate = run(process.execPath, [prismaCli, 'migrate', 'deploy'], env)
    log.push(`$ npx prisma migrate deploy\n${migrate.stdout || ''}${migrate.stderr || ''}`)
    if (migrate.status !== 0) throw new Error('prisma migrate deploy failed')
    const test = run(process.execPath, [tsxCli, `scripts/${script}`], env)
    log.push(`$ npx tsx scripts/${script}\n${test.stdout || ''}${test.stderr || ''}`)
    if (test.status !== 0) throw new Error(`script exit ${test.status}`)
    status = 'PASS'
    detail = `${SCRIPT_LABELS[script] || 'tests'} exit0`
  } catch (e) {
    detail = String(e?.message || e).slice(0, 240)
    failed++
  } finally {
    if (created) {
      try { sql('postgres', `DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`) } catch (e) { log.push(`cleanup failed: ${String(e?.message || e)}`); if (status === 'PASS') { status = 'FAIL'; failed++ } }
    }
  }
  const ms = Date.now() - started
  const fileName = `fin-b6-${String(results.length + 1).padStart(2, '0')}-${name}.log`
  writeFileSync(join(outDir, fileName), log.join('\n') + `\n[${status}] ${name} exit=${status === 'PASS' ? 0 : 1} duration_ms=${ms}\n`, 'utf8')
  results.push({ script, status, detail, durationMs: ms, log: fileName })
  console.log(`[${status}] ${name} (${ms}ms) ${detail}`)
}
const summary = { productBaseline: '8ee594e24806a0d0c9d14b86549a198bc5f23fb3', generatedAt: new Date().toISOString(), total: results.length, passed: results.filter(r => r.status === 'PASS').length, failed, results }
writeFileSync(join(outDir, 'fin-b6-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
console.log(`FIN_B6_DB SUMMARY pass=${summary.passed} fail=${failed} total=${results.length}`)
process.exitCode = failed ? 1 : 0
