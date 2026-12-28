/**
 * REL-02BC / C6-PERF-02 stabilization load harness.
 *
 * Modes (REL02_MODE):
 *   setup     - create isolated fixtures + manifest for the following measured process(es).
 *   rounds    - fire N concurrent mixed financial commands per round (cold = first round of a
 *               fresh process/pool, warm = following rounds in the same process/pool with new
 *               independent documents), measure per-operation monotonic latency, U0 wait,
 *               active transaction age, throughput, oracle and a separate replay pass.
 *   sustained - PERF-20: fire mixed commands at REL02_RATE ops/s for REL02_DURATION seconds,
 *               record queue/lag/throughput per minute, then oracle + separate sequential replay.
 *
 * The measured commands are the product repositories (projectPayments.recordPayment,
 * financeCredits.refundClientAdvance, acceptanceActs.sign). Fixtures for receipts are single
 * ProjectPayment rows; refund fixtures use product recordPayment for the prepayment and the
 * product approval request/decision; sign fixtures insert the same prerequisite rows that
 * acceptanceActs.createAdditional + financeRecognition.createObligation/createAllocation +
 * financeCost.recordCost produce (AcceptanceAct, ContractObligation, AcceptanceAllocation,
 * FinancialCommand RECORD_COST, CostEvent, CostRecognition WIP 400000), so the measured sign
 * operation starts from a valid draft act with WIP cost.
 *
 * This is a test-only script: it refuses any database other than local fin_dl_test_* and never
 * changes product code, authorization or lock order.
 */
import { Prisma, PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { cpus, totalmem, platform, release, arch } from 'node:os'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeCredits } from '@/lib/db/finance-credits'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { disconnectPrisma } from '@/lib/db/prisma'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const requireCjs = createRequire(import.meta.url)
const root = new PrismaClient()
const sampler = new PrismaClient()
const HR0 = process.hrtime.bigint()
const mono = (): number => Number(process.hrtime.bigint() - HR0) / 1e6
const MODE = process.env.REL02_MODE ?? 'rounds'
const RUN = process.env.REL02_RUN ?? `rel02-${Date.now()}`
const KEYBASE = RUN.length >= 10 ? RUN : `rel02-${RUN}`
const MANIFEST = process.env.REL02_MANIFEST ?? `../../.session/rel02-manifest-${RUN}.json`
const OUT = process.env.REL02_OUT ?? ''
const now = new Date()
const period = vladivostokBusinessPeriod(now)
const adminId = `${RUN}-admin`
const dirId = `${RUN}-director`
const projectId = `${RUN}-project`
const contractId = `${RUN}-contract`
const contactId = `${RUN}-contact`
const actor: any = { id: adminId, email: `${adminId}@invalid`, name: 'REL02 admin', roleCodes: ['admin'], isActive: true }
const CHUNK = 400

type Op =
  | { kind: 'receipt'; stageId: string; key: string }
  | { kind: 'refund'; stageId: string; approvalId: string; description: string; amountKopecks: number; key: string }
  | { kind: 'sign'; actId: string }
type Round = { label: string; ops: Op[] }
type Manifest = {
  run: string; projectId: string; adminId: string; dirId: string; contractId: string; contactId: string
  createdAt: string; rounds: Round[]
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`REL02_ASSERT: ${msg}`)
}
function errText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 1000)
}
function classify(e: unknown): string {
  const x: any = e
  const code = String(x?.code ?? '')
  const status = String(x?.statusCode ?? x?.status ?? '')
  const msg = errText(e)
  if (code === '40P01' || /40P01|deadlock detected/i.test(msg)) return '40P01_DEADLOCK'
  if (code === 'P2028' || /P2028|Transaction already closed|Transaction API error|Unable to start a transaction/i.test(msg)) return 'P2028'
  if (code === 'P2034') return 'P2034_WRITE_CONFLICT'
  if (/timeout|timed out|expired/i.test(msg)) return 'TIMEOUT'
  if (status === '409' || code === '409' || /statusCode: 409|Conflict|уже использован|уже использовано|недействительна|изменились|не совпадают/i.test(msg)) return 'CONFLICT_409'
  if (status === '403' || status === '401' || code === '403' || code === '401' || /Недостаточно|Нет прав|полномочий|вне области|Доступ запрещён/i.test(msg)) return 'AUTH_DENIED'
  return `OTHER:${code || 'none'}`
}
/** Only these failures are treated as controlled temporary failures eligible for a safe same-key retry. */
function controllable(e: unknown): boolean {
  const c = classify(e)
  return c === '40P01_DEADLOCK' || c === 'P2028' || c === 'P2034_WRITE_CONFLICT' || c === 'TIMEOUT'
}
function summarize(xs: number[]) {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const r = (v: number) => Number(v.toFixed(2))
  const at = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]
  const sum = s.reduce((a, b) => a + b, 0)
  return { n: s.length, min: r(s[0]), p50: r(at(0.5)), p95: r(at(0.95)), p99: r(at(0.99)), max: r(s[s.length - 1]), avg: r(sum / s.length) }
}
async function chunks<T>(items: T[], size: number, fn: (part: T[]) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await fn(items.slice(i, i + size))
}
function validateDb() {
  const raw = process.env.DATABASE_URL ?? ''
  const url = new URL(raw)
  assert(['127.0.0.1', 'localhost'].includes(url.hostname), 'requires local 127.0.0.1/localhost database')
  assert(/^\/fin_dl_test_[a-z0-9_]+$/.test(url.pathname), 'requires isolated fin_dl_test_* database')
  assert(!url.search && !url.hash, 'DATABASE_URL must not contain query/hash parameters')
  return url
}
function publicDbTarget(raw: string) {
  const u = new URL(raw)
  return { host: u.hostname, port: u.port || '5432', database: u.pathname.slice(1), queryParams: u.search ? [...u.searchParams.keys()] : [] }
}
function signIds(actId: string) {
  return {
    obligationId: `${actId}-ob`,
    allocationId: `${actId}-alloc`,
    wipCommandKey: `finance-cost:${actId}-wip`,
    wipEventId: `${actId}-wip-ev`,
    wipRecognitionId: `${actId}-wip-rec`,
  }
}
function opId(op: Op): string {
  return op.kind === 'sign' ? `sign:${op.actId}` : `${op.kind}:${op.key}`
}
function mixCounts(n: number) {
  const base = Math.floor(n / 3), rem = n % 3
  return { receipt: base + (rem > 0 ? 1 : 0), sign: base + (rem > 1 ? 1 : 0), refund: base }
}
function key(round: number, tag: string, index: number): string {
  const k = `${KEYBASE}-r${round}-${tag}-${String(index).padStart(3, '0')}`
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(k)) throw new Error(`invalid idempotency key: ${k} (${k.length})`)
  return k
}

function buildRoundsSetup(): Round[] {
  const total = Number(process.env.REL02_TOTAL || '')
  if (Number.isFinite(total) && total > 0) {
    const ops: Op[] = []
    const order: Array<Op['kind']> = ['receipt', 'refund', 'sign']
    const idx = { receipt: 0, refund: 0, sign: 0 }
    for (let i = 0; i < total; i++) {
      const kind = order[i % 3]
      const n = idx[kind]++
      const round = 0
      if (kind === 'receipt') ops.push({ kind, stageId: `${RUN}-r0-rcpt-${String(n).padStart(3, '0')}`, key: key(0, `rcpt-${String(n).padStart(3, '0')}`, 0) })
      else if (kind === 'refund') ops.push({ kind, stageId: `${RUN}-r0-rfnd-${String(n).padStart(3, '0')}`, approvalId: '', description: `C6 REL02 refund ${RUN} r0 #${n}`, amountKopecks: 100000, key: key(0, `rfnd-${String(n).padStart(3, '0')}`, 0) })
      else ops.push({ kind, actId: `${RUN}-r0-act-${String(n).padStart(3, '0')}` })
    }
    return [{ label: 'sustained', ops }]
  }
  const n = Number(process.env.REL02_N)
  assert([12, 25, 50].includes(n), 'REL02_N must be 12, 25 or 50 (or set REL02_TOTAL for sustained fixtures)')
  const roundCount = Number(process.env.REL02_ROUNDS ?? '2')
  assert(Number.isInteger(roundCount) && roundCount >= 1 && roundCount <= 10, 'REL02_ROUNDS must be 1..10')
  const counts = mixCounts(n)
  const rounds: Round[] = []
  for (let r = 0; r < roundCount; r++) {
    const left = { ...counts }
    const seq: Array<Op['kind']> = []
    while (seq.length < n) {
      for (const kind of ['receipt', 'sign', 'refund'] as const) {
        if (left[kind] > 0) { seq.push(kind); left[kind]-- }
      }
    }
    const used = { receipt: 0, refund: 0, sign: 0 }
    const ops: Op[] = seq.map(kind => {
      const i = used[kind]++
      if (kind === 'receipt') {
        const tag = `rcpt-${r}-${i}`
        return { kind, stageId: `${RUN}-r${r}-rcpt-${i}`, key: key(r, `rcpt-${i}`, i) }
      }
      if (kind === 'refund') {
        return { kind, stageId: `${RUN}-r${r}-rfnd-${i}`, approvalId: '', description: `C6 REL02 refund ${RUN} r${r} #${i}`, amountKopecks: 100000, key: key(r, `rfnd-${i}`, i) }
      }
      return { kind, actId: `${RUN}-r${r}-act-${i}` }
    })
    rounds.push({ label: r === 0 ? 'cold' : `warm${r}`, ops })
  }
  return rounds
}

// ---------------------------------------------------------------- setup

async function setup() {
  const dbUrl = validateDb()
  assert(process.env.REL02_MANIFEST, 'REL02_MANIFEST is required for setup')
  const st = Date.now()
  assert(await root.project.count() === 0, 'setup requires empty isolated database (no projects)')
  console.log(`REL02_SETUP_START run=${RUN} db=${dbUrl.pathname.slice(1)} mode=${process.env.REL02_TOTAL ? 'sustained' : 'rounds'}`)
  for (const [id, code] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `REL02 ${code}`, updatedAt: now } })
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `REL02 ${code}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${code}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income`, name: `REL02 income`, type: 'income', isActive: true, updatedAt: now } })
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'REL02', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `REL02-${RUN}`.slice(0, 120), contactId, title: 'REL02', amount: '10000000000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `REL02-${RUN}`.slice(0, 120), name: 'REL02', contractId, contactId, contractAmount: '10000000000.00', managerId: adminId, updatedAt: now } })
  const rounds = buildRoundsSetup()
  const manifest: Manifest = { run: RUN, projectId, adminId, dirId, contractId, contactId, createdAt: now.toISOString(), rounds }
  let actNumber = 0
  let setupRefunds = 0
  const allOps = rounds.flatMap(r => r.ops)
  // Bulk stages for receipts and refunds first.
  for (const r of rounds) {
    const stageRows = r.ops.filter(o => o.kind !== 'sign').map(o => ({
      id: o.stageId, projectId, paymentType: 'other', plannedPercent: 0,
      plannedAmount: new Prisma.Decimal('100000.00'), receivedAmount: new Prisma.Decimal('0.00'),
      status: 'planned', updatedAt: now,
    }))
    await chunks(stageRows, 1000, async rows => { if (rows.length) await root.projectPayment.createMany({ data: rows }) })
  }
  for (const r of rounds) {
    const signOps = r.ops.filter((o): o is Extract<Op, { kind: 'sign' }> => o.kind === 'sign')
    // Deferred DB contract FIN_B1_COMMAND_UNFINISHED requires the command to be POSTED at commit;
    // each chunk therefore inserts IN_PROGRESS + prerequisite rows and posts the commands in ONE transaction.
    await chunks(signOps, 100, async signChunk => {
      await root.$transaction(async tx => {
        const acts: any[] = [], obs: any[] = [], allocs: any[] = [], cmds: any[] = [], events: any[] = [], recs: any[] = []
        for (const op of signChunk) {
          actNumber++
          const ids = signIds(op.actId)
          const cmdKey = ids.wipCommandKey
          const hash = createHash('sha256').update(JSON.stringify({ fixture: 'WIP', actId: op.actId, amount: '400000' })).digest('hex')
          acts.push({ id: op.actId, projectId, number: actNumber, status: 'draft', signerType: 'legal', updatedAt: now })
          obs.push({ id: ids.obligationId, contractId, projectId, code: `REL02-${op.actId}`.slice(0, 100), title: 'REL02 fixture obligation', amountKopecks: 1000000n, currency: 'RUB', status: 'OPEN' })
          allocs.push({ id: ids.allocationId, acceptanceActId: op.actId, obligationId: ids.obligationId, amountKopecks: 1000000n })
          cmds.push({
            idempotencyKey: cmdKey, commandType: 'RECORD_COST', actorId: adminId, scopeKind: 'PROJECT', scopeId: op.actId,
            projectId, requestHash: hash, status: 'IN_PROGRESS',
          })
          events.push({
            id: ids.wipEventId, projectId, allocationId: ids.allocationId, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED',
            sourceId: `${op.actId}-wip`, sourceRevision: 1, amountKopecks: 400000n, entryType: 'ORIGINAL', occurredAt: now,
            businessDate: period.businessDate, periodKey: period.periodKey, commandKey: cmdKey, entryKey: `${cmdKey}:event`,
          })
          recs.push({
            id: ids.wipRecognitionId, costEventId: ids.wipEventId, projectId, allocationId: ids.allocationId,
            costClass: 'MATERIALS', location: 'WIP', amountKopecks: 400000n, entryType: 'ORIGINAL',
            businessDate: period.businessDate, periodKey: period.periodKey, commandKey: cmdKey, entryKey: `${cmdKey}:recognition`,
          })
        }
        await tx.acceptanceAct.createMany({ data: acts as any })
        await tx.contractObligation.createMany({ data: obs as any })
        await tx.acceptanceAllocation.createMany({ data: allocs as any })
        await tx.financialCommand.createMany({ data: cmds as any })
        await tx.costEvent.createMany({ data: events as any })
        await tx.costRecognition.createMany({ data: recs as any })
        for (const op of signChunk) {
          const ids2 = signIds(op.actId)
          await tx.financialCommand.update({
            where: { idempotencyKey: ids2.wipCommandKey },
            data: {
              status: 'POSTED', completedAt: now, resultKind: 'COST_RECOGNITION', resultId: ids2.wipRecognitionId,
              resultJson: { costEventId: ids2.wipEventId, costRecognitionIds: [ids2.wipRecognitionId] },
            },
          })
        }
      }, { timeout: 120000, maxWait: 15000 })
    })
    // Refund fixtures: real product prepayment + approval request/decision.
    const refundOps = r.ops.filter((o): o is Extract<Op, { kind: 'refund' }> => o.kind === 'refund')
    for (const op of refundOps) {
      const prepayKey = key(0, `prepay-${op.stageId.slice(-10)}`, 0)
      await projectPayments.recordPayment(op.stageId, { amount: 1000, paymentMethod: 'bank', idempotencyKey: prepayKey, description: 'C6 REL02 refund prepay' }, adminId)
      const req = await requestClientRefundApproval({
        projectId, amount: 1000, creditRefund: 0,
        directRefunds: [{ stageId: op.stageId, amountKopecks: op.amountKopecks }], description: op.description,
      }, adminId)
      await decideFinancialApproval(req.id, 'approved', dirId)
      op.approvalId = req.id
      setupRefunds++
      if (setupRefunds % 100 === 0) console.log(`REL02_SETUP_PROGRESS refundsReady=${setupRefunds}/${allOps.filter(o => o.kind === 'refund').length} elapsedMs=${Date.now() - st}`)
    }
    console.log(`REL02_SETUP_ROUND round=${r.label} ops=${r.ops.length} signs=${signOps.length} refunds=${refundOps.length} elapsedMs=${Date.now() - st}`)
  }
  assert(allOps.filter(o => o.kind === 'refund').every(o => o.approvalId), 'every refund fixture must have approvalId')
  writeFileSync(MANIFEST, JSON.stringify(manifest), 'utf8')
  console.log(`REL02_SETUP_COMPLETE run=${RUN} rounds=${rounds.length} totalOps=${allOps.length} signs=${allOps.filter(o => o.kind === 'sign').length} refunds=${setupRefunds} elapsedMs=${Date.now() - st} manifest=${MANIFEST}`)
}

// ---------------------------------------------------------------- env / db stats

async function envInfo() {
  let prismaClient = 'unknown'
  try { prismaClient = requireCjs('@prisma/client/package.json').version } catch {}
  const settingsRows = await root.$queryRaw<Array<{ name: string; setting: string }>>`
    SELECT name, setting FROM pg_settings WHERE name IN
    ('server_version','shared_buffers','max_connections','work_mem','fsync','synchronous_commit','deadlock_timeout',
     'effective_cache_size','wal_level','track_activities','max_prepared_transactions','hnsw.ef_search')
    ORDER BY name`
  const [ver] = await root.$queryRaw<Array<{ version: string }>>`SELECT version() AS version`
  const [db] = await root.$queryRaw<Array<{ bytes: string; connections: number }>>`
    SELECT pg_database_size(current_database())::text AS bytes,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS connections`
  const settings: Record<string, string> = {}
  for (const r of settingsRows) settings[r.name] = r.setting
  return {
    node: process.version, platform: platform(), release: release(), arch: arch(),
    cpu: cpus()[0]?.model ?? 'unknown', cpus: cpus().length, memTotalMiB: Math.round(totalmem() / 1048576),
    prismaClient, postgresVersion: ver.version, settings,
    dbBytes: db.bytes, connections: db.connections,
    dbTarget: publicDbTarget(process.env.DATABASE_URL ?? ''), prismaPool: 'Prisma default (no connection_limit parameter)',
  }
}
async function dbStats() {
  const [r] = await root.$queryRaw<Array<{ deadlocks: number; rollback: string; commit: string }>>`
    SELECT deadlocks::int AS deadlocks, xact_rollback::text AS rollback, xact_commit::text AS commit
    FROM pg_stat_database WHERE datname = current_database()`
  return { deadlocks: Number(r?.deadlocks ?? 0), rollback: Number(r?.rollback ?? 0), commit: Number(r?.commit ?? 0) }
}

// ---------------------------------------------------------------- sampler

type U0Sample = {
  u0Waiters: number; f3Waiters: number; otherWaiters: number; u0Granted: number; f3Granted: number
  waitMs: number[]; waitXactMs: number[]; waitPids: Set<number>; blockers: Set<number>; xactAges: number[]
  snaps: number; busySkips: number; errors: number
}
function startSampler(intervalMs: number) {
  const s: U0Sample = { u0Waiters: 0, f3Waiters: 0, otherWaiters: 0, u0Granted: 0, f3Granted: 0, waitMs: [], waitXactMs: [], waitPids: new Set(), blockers: new Set(), xactAges: [], snaps: 0, busySkips: 0, errors: 0 }
  if (process.env.REL02_SAMPLER === '0') {
    return { stop() { return {
      intervalMs, snaps: 0, busySkips: 0, samplerErrors: 0, disabled: true,
      u0WaitObservations: 0, u0DistinctWaiters: 0, u0Blockers: 0, u0WaitMs: null, u0WaitXactMs: null,
      u0GrantedObservations: 0, f3WaitObservations: 0, f3GrantedObservations: 0, otherAdvisoryWaitObservations: 0, activeXactAgeMs: null,
    } } }
  }
  let busy = false
  const timer = setInterval(async () => {
    if (busy) { s.busySkips++; return }
    busy = true
    try {
      const rows = await sampler.$queryRaw<Array<any>>`
        SELECT a.pid, l.classid::text AS classid, l.objid::text AS objid, l.objsubid::int AS objsubid, l.granted,
          COALESCE(EXTRACT(EPOCH FROM (clock_timestamp()-a.query_start))*1000,0)::float8 AS query_ms,
          COALESCE(EXTRACT(EPOCH FROM (clock_timestamp()-a.xact_start))*1000,0)::float8 AS xact_ms
        FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid AND l.locktype='advisory'
        WHERE a.datname=current_database() AND a.pid<>pg_backend_pid()`
      s.snaps++
      let u0w = 0, f3w = 0, otherw = 0
      for (const r of rows) {
        const isU0 = r.classid === '4294967295' && r.objid === '3704559948' && Number(r.objsubid) === 1
        const isF3 = r.classid === '19261216' && r.objid === '45' && Number(r.objsubid) === 2
        if (isU0) { if (r.granted) s.u0Granted++; }
        else if (isF3) { if (r.granted) s.f3Granted++; }
        if (!r.granted) {
          if (isU0) { u0w++; s.waitPids.add(Number(r.pid)); s.waitMs.push(Math.max(0, Number(r.query_ms))); s.waitXactMs.push(Math.max(0, Number(r.xact_ms))) }
          else if (isF3) f3w++
          else { otherw++ }
        }
      }
      s.u0Waiters += u0w; s.f3Waiters += f3w; s.otherWaiters += otherw
      const tx = await sampler.$queryRaw<Array<{ xact_ms: number }>>`
        SELECT COALESCE(EXTRACT(EPOCH FROM (clock_timestamp()-xact_start))*1000,0)::float8 AS xact_ms
        FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND xact_start IS NOT NULL AND state='active'`
      for (const t of tx) s.xactAges.push(Math.max(0, Number(t.xact_ms)))
    } catch { s.errors++ } finally { busy = false }
  }, intervalMs)
  return {
    stop() {
      clearInterval(timer)
      return {
        intervalMs, snaps: s.snaps, busySkips: s.busySkips, samplerErrors: s.errors,
        u0WaitObservations: s.u0Waiters, u0DistinctWaiters: s.waitPids.size, u0Blockers: s.blockers.size,
        u0WaitMs: summarize(s.waitMs), u0WaitXactMs: summarize(s.waitXactMs),
        u0GrantedObservations: s.u0Granted,
        f3WaitObservations: s.f3Waiters, f3GrantedObservations: s.f3Granted, otherAdvisoryWaitObservations: s.otherWaiters,
        activeXactAgeMs: summarize(s.xactAges),
      }
    },
  }
}

// ---------------------------------------------------------------- measured commands

async function invoke(op: Op): Promise<unknown> {
  if (op.kind === 'receipt') {
    return projectPayments.recordPayment(op.stageId, { amount: 1000, paymentMethod: 'bank', idempotencyKey: op.key, description: `C6 REL02 receipt ${op.key}` }, adminId)
  }
  if (op.kind === 'refund') {
    return financeCredits.refundClientAdvance({
      amount: 1000, directRefunds: [{ stageId: op.stageId, amountKopecks: op.amountKopecks }],
      idempotencyKey: op.key, approvalId: op.approvalId, description: op.description,
    }, adminId)
  }
  return acceptanceActs.sign(op.actId, {}, actor)
}
async function replayOp(op: Op): Promise<unknown> {
  if (op.kind === 'sign') return acceptanceActs.sign(op.actId, {}, actor)
  return invoke(op)
}

// ---------------------------------------------------------------- independent oracle

async function sumCounts(ids: string[], fn: (part: string[]) => Promise<number>): Promise<number> {
  let total = 0
  await chunks(ids, CHUNK, async part => { total += await fn(part) })
  return total
}

async function verifyState(manifest: Manifest, roundIdx: number, doneSet: Set<string>) {
  const allRounds = manifest.rounds
  const totalSigns = allRounds.flatMap(r => r.ops).filter(o => o.kind === 'sign').length
  const totalRefunds = allRounds.flatMap(r => r.ops).filter(o => o.kind === 'refund').length
  const ops = allRounds.slice(0, roundIdx + 1).flatMap(r => r.ops)
  const done = ops.filter(o => doneSet.has(opId(o)))
  const undone = ops.filter(o => !doneSet.has(opId(o)))
  const doneReceipts = done.filter((o): o is Extract<Op, { kind: 'receipt' }> => o.kind === 'receipt')
  const undoneReceipts = undone.filter((o): o is Extract<Op, { kind: 'receipt' }> => o.kind === 'receipt')
  const doneRefunds = done.filter((o): o is Extract<Op, { kind: 'refund' }> => o.kind === 'refund')
  const undoneRefunds = undone.filter((o): o is Extract<Op, { kind: 'refund' }> => o.kind === 'refund')
  const doneSigns = done.filter((o): o is Extract<Op, { kind: 'sign' }> => o.kind === 'sign')
  const undoneSigns = undone.filter((o): o is Extract<Op, { kind: 'sign' }> => o.kind === 'sign')

  // ---- receipts
  const rAll = [...doneReceipts, ...undoneReceipts]
  const rStageIds = rAll.map(o => o.stageId)
  const rKeys = rAll.map(o => o.key)
  const rCmd = new Map<string, string>()
  for (const o of rAll) rCmd.set(`client-payment:${o.stageId}:${o.key}`, o.stageId)
  const rCmdKeys = [...rCmd.keys()]
  const rStages = new Map<string, any>()
  await chunks(rStageIds, CHUNK, async part => { for (const s of await root.projectPayment.findMany({ where: { id: { in: part } } })) rStages.set(s.id, s) })
  await chunks(rKeys, CHUNK, async part => {
    const docs = await root.financeCashDocument.findMany({ where: { commandKey: { in: part.map(k => `client-payment:${(rAll.find(o => o.key === k) as any).stageId}:${k}`) } } })
    const byStage = new Map(docs.map(d => [d.id, d]))
    const docByCommandKey = new Map(docs.map(d => [d.commandKey, d]))
    const txs = await root.transaction.findMany({ where: { externalId: { in: part.map(k => { const st = (rAll.find(o => o.key === k) as any).stageId; return `client-payment:${st}:${k}` }) } } })
    const txByKey = new Map(txs.map(t => [t.externalId!, t]))
    const cmds = await root.financialCommand.findMany({ where: { idempotencyKey: { in: part.map(k => { const st = (rAll.find(o => o.key === k) as any).stageId; return `client-payment:${st}:${k}` }) } } })
    const cmdByKey = new Map(cmds.map(c => [c.idempotencyKey, c]))
    const audits = await root.auditLog.findMany({ where: { entityType: 'project_payment', action: 'record', entityId: { in: rAll.filter(o => part.includes(o.key)).map(o => o.stageId) } } })
    const auditByStage = new Map<string, number>()
    for (const a of audits) auditByStage.set(a.entityId, (auditByStage.get(a.entityId) ?? 0) + 1)
    for (const o of doneReceipts.filter(x => part.includes(x.key))) {
      const ck = `client-payment:${o.stageId}:${o.key}`
      assert(rStages.get(o.stageId), `receipt stage exists ${o.stageId}`)
      const cmd = cmdByKey.get(ck); assert(cmd, `receipt FinancialCommand missing ${ck}`)
      assert(cmd.commandType === 'CLIENT_RECEIPT' && cmd.status === 'POSTED' && cmd.actorId === manifest.adminId && cmd.projectId === manifest.projectId, `receipt command fields ${ck}`)
      assert(cmd.requestHash && cmd.resultKind === 'CLIENT_RECEIPT', `receipt command result kind ${ck}`)
      const rj: any = cmd.resultJson
      assert(rj && rj.stageId === o.stageId && rj.appliedKopecks === 100000 && rj.creditKopecks === 0, `receipt resultJson ${ck}`)
      const doc = byStage.get(rj.cashDocumentId); assert(doc, `receipt cash document ${ck}`)
      assert(doc.kind === 'CLIENT_RECEIPT' && doc.amountKopecks === 100000n && doc.projectId === manifest.projectId && doc.transactionId === rj.transactionId && doc.commandKey === ck && doc.createdBy === manifest.adminId, `receipt cash doc fields ${ck}`)
      const tx = txByKey.get(ck); assert(tx, `receipt transaction ${ck}`)
      assert(tx.id === rj.transactionId && tx.type === 'income' && tx.status === 'confirmed' && tx.source === 'client_receipt' && Number(tx.amount) === 1000 && tx.projectId === manifest.projectId && tx.deletedAt === null && tx.categoryId, `receipt transaction fields ${ck}`)
      const st = rStages.get(o.stageId)
      assert(Number(st.receivedAmount) === 1000 && st.status === 'partial' && st.projectId === manifest.projectId && st.transactionId === tx.id, `receipt stage state ${o.stageId}`)
      assert(auditByStage.get(o.stageId) === 1, `receipt audit count ${o.stageId} got=${auditByStage.get(o.stageId)}`)
    }
    for (const o of undoneReceipts.filter(x => part.includes(x.key))) {
      const ck = `client-payment:${o.stageId}:${o.key}`
      assert(!cmdByKey.has(ck) && !txByKey.has(ck) && !docByCommandKey.has(ck), `failed receipt left command/transaction/cash doc ${ck}`)
      assert((auditByStage.get(o.stageId) ?? 0) === 0, `failed receipt left audit ${o.stageId}`)
      const st = rStages.get(o.stageId)
      assert(Number(st.receivedAmount) === 0 && st.status === 'planned' && st.transactionId === null, `failed receipt changed stage ${o.stageId}`)
    }
  })

  // ---- refunds
  const fAll = [...doneRefunds, ...undoneRefunds]
  const approvalIds = fAll.map(o => o.approvalId)
  const fCmdKey = (o: Extract<Op, { kind: 'refund' }>) => `client-refund-advance:${manifest.projectId}:${o.key}`
  const fStages = new Map<string, any>()
  await chunks(fAll.map(o => o.stageId), CHUNK, async part => { for (const s of await root.projectPayment.findMany({ where: { id: { in: part } } })) fStages.set(s.id, s) })
  const approvals = new Map<string, any>()
  await chunks(approvalIds, CHUNK, async part => { for (const a of await root.approvalRequest.findMany({ where: { id: { in: part } } })) approvals.set(a.id, a) })
  const fAudits = await root.auditLog.findMany({ where: { entityType: 'finance_credit', entityId: manifest.projectId, action: 'client_advance_refund' } })
  const fAuditKeys = new Map<string, number>()
  for (const a of fAudits) { const k = String((a.metadata as any)?.commandKey ?? ''); fAuditKeys.set(k, (fAuditKeys.get(k) ?? 0) + 1) }
  const fApprovalAudits = new Map<string, Record<string, number>>()
  await chunks(approvalIds, CHUNK, async part => {
    for (const a of await root.auditLog.findMany({ where: { entityType: 'approval_request', entityId: { in: part } } })) {
      const m = fApprovalAudits.get(a.entityId) ?? {}; m[a.action] = (m[a.action] ?? 0) + 1; fApprovalAudits.set(a.entityId, m)
    }
  })
  await chunks(fAll.map(o => fCmdKey(o)), CHUNK, async part => {
    const cmds = await root.financialCommand.findMany({ where: { idempotencyKey: { in: part } } }); const cmdByKey = new Map(cmds.map(c => [c.idempotencyKey, c]))
    const docs = await root.financeCashDocument.findMany({ where: { commandKey: { in: part } } }); const docByKey = new Map(docs.map(d => [d.commandKey, d]))
    const txs = await root.transaction.findMany({ where: { externalId: { in: part } } }); const txByKey = new Map(txs.map(t => [t.externalId!, t]))
    const links = await root.projectPaymentRefund.findMany({ where: { commandKey: { in: part } } }); const linkByKey = new Map<string, any[]>(); for (const l of links) { const arr = linkByKey.get(l.commandKey) ?? []; arr.push(l); linkByKey.set(l.commandKey, arr) }
    const donePart = doneRefunds.filter(o => part.includes(fCmdKey(o))); const undonePart = undoneRefunds.filter(o => part.includes(fCmdKey(o)))
    for (const o of donePart) {
      const ck = fCmdKey(o); const cmd = cmdByKey.get(ck); assert(cmd, `refund FinancialCommand missing ${ck}`)
      assert(cmd.commandType === 'CLIENT_REFUND' && cmd.status === 'POSTED' && cmd.actorId === manifest.adminId && cmd.projectId === manifest.projectId && cmd.requestHash && cmd.resultKind === 'CLIENT_REFUND', `refund command fields ${ck}`)
      const rj: any = cmd.resultJson; assert(rj && rj.approvalId === o.approvalId && Number(rj.amountKopecks) === 100000, `refund resultJson ${ck}`)
      const doc = docByKey.get(ck); assert(doc, `refund cash doc missing ${ck}`)
      assert(doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 100000n && doc.projectId === manifest.projectId && doc.createdBy === manifest.adminId && doc.transactionId === rj.transactionId, `refund cash doc fields ${ck}`)
      const tx = txByKey.get(ck); assert(tx, `refund transaction missing ${ck}`)
      assert(tx.id === doc.transactionId && tx.type === 'expense' && tx.status === 'confirmed' && tx.source === 'client_refund' && Number(tx.amount) === 1000 && tx.projectId === manifest.projectId && tx.deletedAt === null && tx.categoryId, `refund transaction fields ${ck}`)
      const gl = linkByKey.get(ck) ?? []; assert(gl.length === 1, `refund link count ${ck} got=${gl.length}`)
      assert(gl[0].cashDocumentId === doc.id && gl[0].targetPaymentId === o.stageId && gl[0].projectId === manifest.projectId && gl[0].amountKopecks === 100000n && gl[0].createdBy === manifest.adminId, `refund link fields ${ck}`)
      const st = fStages.get(o.stageId); assert(st && Number(st.receivedAmount) === 0 && st.status === 'planned', `refund stage state ${o.stageId}`)
      const ap = approvals.get(o.approvalId); assert(ap, `refund approval exists ${o.approvalId}`)
      assert(ap.status === 'consumed' && ap.consumedAt !== null && ap.consumedBy === manifest.adminId && ap.consumedCommandKey === ck, `refund approval consumed ${o.approvalId}`)
      assert(fAuditKeys.get(ck) === 1, `refund audit count ${ck} got=${fAuditKeys.get(ck)}`)
    }
    for (const o of undonePart) {
      const ck = fCmdKey(o)
      assert(!cmdByKey.has(ck) && !docByKey.has(ck) && !txByKey.has(ck) && !(linkByKey.get(ck)?.length), `failed refund left command/cash/tx/link ${ck}`)
      assert((fAuditKeys.get(ck) ?? 0) === 0, `failed refund left audit ${ck}`)
      const st = fStages.get(o.stageId); assert(st && Number(st.receivedAmount) === 1000 && st.status === 'partial', `failed refund changed stage ${o.stageId}`)
      const ap = approvals.get(o.approvalId); assert(ap && ap.status === 'approved' && ap.consumedAt === null && ap.consumedBy === null && ap.consumedCommandKey === null, `failed refund consumed approval ${o.approvalId}`)
    }
  })
  for (const o of fAll) {
    const ap = approvals.get(o.approvalId); assert(ap, `approval exists ${o.approvalId}`)
    assert(ap.type === 'client_refund' && ap.projectId === manifest.projectId && ap.entityId === manifest.projectId && ap.counterpartyId === null, `approval binding scope ${o.approvalId}`)
    assert(ap.requestedBy === manifest.adminId && ap.decidedBy === manifest.dirId && ap.paymentFingerprint && ap.binding, `approval request/decision fields ${o.approvalId}`)
    assert(Number(ap.amount) === 1000, `approval amount ${o.approvalId}`)
    const audits = fApprovalAudits.get(o.approvalId) ?? {}
    assert(audits['client_refund_plan_requested'] === 1 && audits['approved'] === 1, `approval audit history ${o.approvalId}`)
  }

  // ---- signs
  const sAll = [...doneSigns, ...undoneSigns]
  const allActIds = sAll.map(o => o.actId)
  const allAllocIds = allActIds.map(actId => signIds(actId).allocationId)
  const acts = new Map<string, any>()
  await chunks(allActIds, CHUNK, async part => { for (const a of await root.acceptanceAct.findMany({ where: { id: { in: part } } })) acts.set(a.id, a) })
  const revByAct = new Map<string, any[]>()
  await chunks(doneSigns.map(o => o.actId), CHUNK, async part => { for (const r of await root.revenueRecognition.findMany({ where: { acceptanceActId: { in: part } } })) { const arr = revByAct.get(r.acceptanceActId) ?? []; arr.push(r); revByAct.set(r.acceptanceActId, arr) } })
  const revUndoneCount = await sumCounts(undoneSigns.map(o => o.actId), part => root.revenueRecognition.count({ where: { acceptanceActId: { in: part } } }))
  assert(revUndoneCount === 0, `failed sign created revenue rows: ${revUndoneCount}`)
  const costByAlloc = new Map<string, any[]>()
  await chunks(allAllocIds, CHUNK, async part => { for (const c of await root.costRecognition.findMany({ where: { allocationId: { in: part } } })) { const arr = costByAlloc.get(c.allocationId!) ?? []; arr.push(c); costByAlloc.set(c.allocationId!, arr) } })
  const signCmdKeys = sAll.flatMap(o => [`acceptance-act-sign:${o.actId}`, `wip-release:${o.actId}`])
  const signCmds = new Map<string, any>()
  await chunks(signCmdKeys, CHUNK, async part => { for (const c of await root.financialCommand.findMany({ where: { idempotencyKey: { in: part } } })) signCmds.set(c.idempotencyKey, c) })
  const signOutboxCount = await sumCounts(sAll.map(o => `designer-bonus-reconcile:acceptance-sign:${o.actId}`), part => root.financeOutbox.count({ where: { dedupeKey: { in: part } } }))
  assert(signOutboxCount === 0, `unexpected outbox rows: ${signOutboxCount}`)
  const actAuditCount = await sumCounts(allActIds, part => root.auditLog.count({ where: { entityType: 'acceptance_act', entityId: { in: part } } }))
  assert(actAuditCount === 0, `unexpected acceptance_act audit rows: ${actAuditCount}`)
  for (const o of sAll) {
    const a = acts.get(o.actId); assert(a, `act exists ${o.actId}`)
    const ids2 = signIds(o.actId); const done2 = doneSet.has(opId(o))
    if (done2) {
      assert(a.status === 'signed' && a.signedById === manifest.adminId && a.signedAt !== null && a.projectId === manifest.projectId, `signed act fields ${o.actId}`)
      const revs = revByAct.get(o.actId) ?? []; assert(revs.length === 1, `signed act revenue count ${o.actId} got=${revs.length}`)
      const rv = revs[0]
      assert(rv.entryType === 'ORIGINAL' && rv.amountKopecks === 1000000n && rv.allocationId === ids2.allocationId && rv.projectId === manifest.projectId && rv.commandKey === `acceptance-act-sign:${o.actId}`, `revenue row fields ${o.actId}`)
      const costs = (costByAlloc.get(ids2.allocationId) ?? []).map((c: any) => `${c.location}:${c.amountKopecks}:${c.entryType}`).sort()
      assert(JSON.stringify(costs) === JSON.stringify(['COGS:400000:ORIGINAL', 'WIP:-400000:ORIGINAL', 'WIP:400000:ORIGINAL']), `signed act cost rows ${o.actId} got=${JSON.stringify(costs)}`)
      const releaseRows = (costByAlloc.get(ids2.allocationId) ?? []).filter((c: any) => c.revenueRecognitionId !== null)
      assert(releaseRows.length === 2 && releaseRows.every((c: any) => c.revenueRecognitionId === rv.id && c.commandKey === `wip-release:${o.actId}`), `WIP release linkage ${o.actId}`)
      const revCmd = signCmds.get(`acceptance-act-sign:${o.actId}`); assert(revCmd, `revenue command missing ${o.actId}`)
      assert(revCmd.commandType === 'RECOGNIZE_REVENUE' && revCmd.status === 'POSTED' && revCmd.actorId === manifest.adminId && revCmd.projectId === manifest.projectId && revCmd.resultKind === 'REVENUE_RECOGNITION', `revenue command fields ${o.actId}`)
      const rr: any = revCmd.resultJson; assert(rr && rr.acceptanceActId === o.actId && Array.isArray(rr.revenueRecognitionIds) && rr.revenueRecognitionIds.length === 1 && rr.revenueRecognitionIds[0] === rv.id && revCmd.resultId === rv.id, `revenue command result ${o.actId}`)
      const relCmd = signCmds.get(`wip-release:${o.actId}`); assert(relCmd, `release command missing ${o.actId}`)
      assert(relCmd.commandType === 'RELEASE_WIP' && relCmd.status === 'POSTED' && relCmd.actorId === manifest.adminId && relCmd.projectId === manifest.projectId && relCmd.resultKind === 'WIP_RELEASE', `release command fields ${o.actId}`)
      const lr: any = relCmd.resultJson; assert(lr && lr.acceptanceActId === o.actId && Array.isArray(lr.recognitionIds) && lr.recognitionIds.length === 2 && lr.recognitionIds.every((id: string) => releaseRows.some((c: any) => c.id === id)), `release command result ${o.actId}`)
    } else {
      assert(a.status === 'draft' && a.signedById === null && a.signedAt === null, `failed sign changed act ${o.actId}`)
      assert(!signCmds.has(`acceptance-act-sign:${o.actId}`) && !signCmds.has(`wip-release:${o.actId}`), `failed sign left commands ${o.actId}`)
      const costs = (costByAlloc.get(ids2.allocationId) ?? []).map((c: any) => `${c.location}:${c.amountKopecks}`).sort()
      assert(JSON.stringify(costs) === JSON.stringify(['WIP:400000']), `failed sign changed cost rows ${o.actId} got=${JSON.stringify(costs)}`)
    }
  }

  // ---- cumulative project invariants (independent of resultJson)
  const cumReceipts = doneReceipts.length
  const cumRefunds = doneRefunds.length
  const cumSigns = doneSigns.length
  const revenue = await root.revenueRecognition.aggregate({ where: { projectId: manifest.projectId, entryType: 'ORIGINAL' }, _sum: { amountKopecks: true }, _count: { _all: true } })
  assert(Number(revenue._count._all) === cumSigns, `global revenue row count expected ${cumSigns} got ${revenue._count._all}`)
  assert((revenue._sum.amountKopecks ?? 0n) === BigInt(cumSigns) * 1000000n, `global revenue sum expected ${cumSigns}000000 got ${revenue._sum.amountKopecks}`)
  const costGroups = await root.costRecognition.groupBy({ by: ['location'], where: { projectId: manifest.projectId }, _sum: { amountKopecks: true }, _count: { _all: true } })
  const costMap = new Map(costGroups.map(g => [g.location, { sum: g._sum.amountKopecks ?? 0n, count: g._count._all }]))
  const wip = costMap.get('WIP') ?? { sum: 0n, count: 0 }; const cogs = costMap.get('COGS') ?? { sum: 0n, count: 0 }
  assert(wip.sum === BigInt(totalSigns - cumSigns) * 400000n, `global WIP sum expected ${BigInt(totalSigns - cumSigns) * 400000n} got ${wip.sum}`)
  assert(cogs.sum === BigInt(cumSigns) * 400000n, `global COGS sum expected ${BigInt(cumSigns) * 400000n} got ${cogs.sum}`)
  assert(wip.count === totalSigns + cumSigns, `global WIP row count expected ${totalSigns + cumSigns} got ${wip.count}`)
  assert(cogs.count === cumSigns, `global COGS row count expected ${cumSigns} got ${cogs.count}`)
  assert(wip.count + cogs.count === totalSigns + 2 * cumSigns, `global cost row count mismatch`)
  const txGroups = await root.transaction.groupBy({ by: ['type'], where: { projectId: manifest.projectId }, _count: { _all: true } })
  const txCount = (type: string) => txGroups.find(g => g.type === type)?._count._all ?? 0
  assert(txCount('income') === totalRefunds + cumReceipts, `global income txn count expected ${totalRefunds + cumReceipts} got ${txCount('income')}`)
  assert(txCount('expense') === cumRefunds, `global expense txn count expected ${cumRefunds} got ${txCount('expense')}`)
  assert(txGroups.every(g => g.type === 'income' || g.type === 'expense'), 'unexpected transaction types')
  const docGroups = await root.financeCashDocument.groupBy({ by: ['kind'], where: { projectId: manifest.projectId }, _count: { _all: true } })
  const docCount = (kind: string) => docGroups.find(g => g.kind === kind)?._count._all ?? 0
  assert(docCount('CLIENT_RECEIPT') === totalRefunds + cumReceipts, `global CLIENT_RECEIPT docs expected ${totalRefunds + cumReceipts} got ${docCount('CLIENT_RECEIPT')}`)
  assert(docCount('CLIENT_REFUND') === cumRefunds, `global CLIENT_REFUND docs expected ${cumRefunds} got ${docCount('CLIENT_REFUND')}`)
  assert(docGroups.every(g => g.kind === 'CLIENT_RECEIPT' || g.kind === 'CLIENT_REFUND'), 'unexpected cash document kinds')
  const cmdTotal = await root.financialCommand.count({ where: { projectId: manifest.projectId } })
  const cmdExpected = totalSigns + totalRefunds + cumReceipts + cumRefunds + 2 * cumSigns
  assert(cmdTotal === cmdExpected, `global FinancialCommand count expected ${cmdExpected} got ${cmdTotal}`)
  const cmdNotPosted = await root.financialCommand.count({ where: { projectId: manifest.projectId, status: { not: 'POSTED' } } })
  assert(cmdNotPosted === 0, `global non-POSTED FinancialCommand rows: ${cmdNotPosted}`)
  const apTotal = await root.approvalRequest.count({ where: { projectId: manifest.projectId } })
  const apConsumed = await root.approvalRequest.count({ where: { projectId: manifest.projectId, status: 'consumed' } })
  const apApproved = await root.approvalRequest.count({ where: { projectId: manifest.projectId, status: 'approved' } })
  assert(apTotal === totalRefunds && apConsumed === cumRefunds && apApproved === totalRefunds - cumRefunds, `global approvals total=${apTotal} consumed=${apConsumed} approved=${apApproved} expected ${totalRefunds}/${cumRefunds}/${totalRefunds - cumRefunds}`)
  const linksTotal = await root.projectPaymentRefund.count({ where: { projectId: manifest.projectId } })
  assert(linksTotal === cumRefunds, `global ProjectPaymentRefund count expected ${cumRefunds} got ${linksTotal}`)
  const revTotal = await root.revenueRecognition.count({ where: { projectId: manifest.projectId } })
  assert(revTotal === cumSigns, `global RevenueRecognition count expected ${cumSigns} got ${revTotal}`)
  const actTotal = await root.acceptanceAct.count({ where: { projectId: manifest.projectId } })
  const actSigned = await root.acceptanceAct.count({ where: { projectId: manifest.projectId, status: 'signed' } })
  const actDraft = await root.acceptanceAct.count({ where: { projectId: manifest.projectId, status: 'draft' } })
  assert(actTotal === totalSigns && actSigned === cumSigns && actDraft === totalSigns - cumSigns, `global acts total=${actTotal} signed=${actSigned} draft=${actDraft} expected ${totalSigns}/${cumSigns}/${totalSigns - cumSigns}`)
  const allocTotal = await root.acceptanceAllocation.count({ where: { acceptanceAct: { projectId: manifest.projectId } } })
  assert(allocTotal === totalSigns, `global allocation count expected ${totalSigns} got ${allocTotal}`)
  const obTotal = await root.contractObligation.count({ where: { projectId: manifest.projectId } })
  assert(obTotal === totalSigns, `global obligation count expected ${totalSigns} got ${obTotal}`)
  const ceTotal = await root.costEvent.count({ where: { projectId: manifest.projectId } })
  assert(ceTotal === totalSigns, `global CostEvent count expected ${totalSigns} got ${ceTotal}`)
  const creditTotal = await root.financeCredit.count({ where: { projectId: manifest.projectId } })
  assert(creditTotal === 0, `unexpected FinanceCredit rows: ${creditTotal}`)
  const outboxTotal = await root.financeOutbox.count()
  assert(outboxTotal === 0, `unexpected FinanceOutbox rows: ${outboxTotal}`)
  const bonusTotal = await root.designerBonus.count({ where: { projectId: manifest.projectId } })
  assert(bonusTotal === 0, `unexpected DesignerBonus rows: ${bonusTotal}`)
  const liabilityTotal = await root.performerLiability.count({ where: { costEvent: { projectId: manifest.projectId } } })
  assert(liabilityTotal === 0, `unexpected PerformerLiability rows: ${liabilityTotal}`)
  const stageAuditExpected = totalRefunds + cumReceipts
  const allStageIds = allRounds.flatMap(r => r.ops).flatMap(o => o.kind === 'sign' ? [] : [o.stageId])
  const stageAuditCount = await sumCounts(allStageIds, part => root.auditLog.count({ where: { entityType: 'project_payment', action: 'record', entityId: { in: part } } }))
  assert(stageAuditCount === stageAuditExpected, `global project_payment audit count expected ${stageAuditExpected} got ${stageAuditCount}`)
  const creditAuditCount = await root.auditLog.count({ where: { entityType: 'finance_credit', entityId: manifest.projectId, action: 'client_advance_refund' } })
  assert(creditAuditCount === cumRefunds, `global client_advance_refund audit count expected ${cumRefunds} got ${creditAuditCount}`)
  // DB trigger writes one audit row for every Transaction insert (prepay receipts + measured receipts + refunds).
  const txAuditCount = await root.auditLog.count({ where: { entityType: 'transaction', action: 'create' } })
  assert(txAuditCount === totalRefunds + cumReceipts + cumRefunds, `global transaction create audit count expected ${totalRefunds + cumReceipts + cumRefunds} got ${txAuditCount}`)
  const allApprovalIds = allRounds.flatMap(r => r.ops).filter((o): o is Extract<Op, { kind: 'refund' }> => o.kind === 'refund').map(o => o.approvalId)
  const reqAudit = await sumCounts(allApprovalIds, part => root.auditLog.count({ where: { entityType: 'approval_request', entityId: { in: part }, action: 'client_refund_plan_requested' } }))
  const apprAudit = await sumCounts(allApprovalIds, part => root.auditLog.count({ where: { entityType: 'approval_request', entityId: { in: part }, action: 'approved' } }))
  assert(reqAudit === totalRefunds && apprAudit === totalRefunds, `global approval audits requested=${reqAudit} approved=${apprAudit} expected ${totalRefunds}/${totalRefunds}`)
  return {
    ok: true, doneOps: done.length, notDoneOps: undone.length,
    totals: { receipts: cumReceipts, refunds: cumRefunds, signs: cumSigns, fixturesSigns: totalSigns, fixturesRefunds: totalRefunds },
    revenueSum: String(revenue._sum.amountKopecks ?? 0n), wipSum: String(wip.sum), cogsSum: String(cogs.sum),
    financialCommands: cmdTotal, incomeTx: txCount('income'), expenseTx: txCount('expense'),
  }
}

// ---------------------------------------------------------------- execution

function getRoundOps(manifest: Manifest, roundIdx: number): Op[] {
  return manifest.rounds[roundIdx].ops
}

async function runMeasuredRound(manifest: Manifest, roundIdx: number, donePrev: Set<string>, opts: { sampleMs: number; labelOverride?: string }) {
  const round = manifest.rounds[roundIdx]
  const ops = getRoundOps(manifest, roundIdx)
  const label = opts.labelOverride ?? round.label
  const before = await dbStats()
  const startConns = (await envInfo()).connections
  const smp = startSampler(opts.sampleMs)
  const t0 = mono()
  const results = await Promise.all(ops.map(async (op, i) => {
    const s = mono()
    try { const v = await invoke(op); return { i, kind: op.kind, ok: true, latencyMs: mono() - s, value: v } }
    catch (e) { return { i, kind: op.kind, ok: false, latencyMs: mono() - s, error: e, errorClass: classify(e), controllable: controllable(e), errorText: errText(e) } }
  }))
  const elapsedMs = mono() - t0
  await new Promise(r => setTimeout(r, 120))
  const smpStats = smp.stop()
  await new Promise(r => setTimeout(r, 200))
  const after = await dbStats()
  const endConns = (await envInfo()).connections
  const initialFails = results.filter(r => !r.ok)
  // Safe same-key retry for failed commands (only after the measured window, measured separately).
  const retries: any[] = []
  for (const f of initialFails) {
    const op = ops[f.i]; const s = mono()
    if (!f.controllable) { retries.push({ i: f.i, kind: op.kind, ok: false, latencyMs: Number((mono() - s).toFixed(2)), errorClass: classify(f.error), errorText: errText(f.error), skipped: 'not controllable' }); continue }
    try { const v = await invoke(op); retries.push({ i: f.i, kind: op.kind, ok: true, latencyMs: Number((mono() - s).toFixed(2)), value: v }) }
    catch (e) { retries.push({ i: f.i, kind: op.kind, ok: false, latencyMs: Number((mono() - s).toFixed(2)), errorClass: classify(e), errorText: errText(e) }) }
  }
  console.log(`REL02_ROUND label=${label} n=${ops.length} elapsedMs=${Number(elapsedMs.toFixed(2))} ok=${results.filter(r => r.ok).length} fail=${initialFails.length} retriesOk=${retries.filter(r => r.ok).length}`)
  for (const r of initialFails) console.log(`REL02_ROUND_FAIL label=${label} kind=${ops[r.i].kind} errorClass=${r.errorClass} controllable=${r.controllable} error=${r.errorText}`)
  for (const r of retries) console.log(`REL02_RETRY label=${label} kind=${r.kind} ok=${r.ok} latencyMs=${r.latencyMs}${r.errorClass ? ` errorClass=${r.errorClass}` : ''}`)
  const finalOk = new Set(results.filter(r => r.ok).map(r => r.i))
  for (const r of retries) if (r.ok) finalOk.add(r.i)
  const doneThisRound = ops.filter((_, i) => finalOk.has(i))
  // Replay pass: receipts + refunds re-executed with the same keys; signs re-executed and expected to be rejected.
  const replayOps = doneThisRound
  const rep = await Promise.all(replayOps.map(async (op) => {
    const s = mono()
    try { const v = await replayOp(op); return { kind: op.kind, ok: true, latencyMs: Number((mono() - s).toFixed(2)), errorClass: '', value: v } }
    catch (e) { return { kind: op.kind, ok: false, latencyMs: Number((mono() - s).toFixed(2)), errorClass: classify(e), errorText: errText(e) } }
  }))
  const replaySummary: any = {}
  for (const kind of ['receipt', 'refund', 'sign'] as const) {
    const rows = rep.filter(r => r.kind === kind)
    if (!rows.length) continue
    const expectedReject = kind === 'sign'
    const oks = rows.filter(r => expectedReject ? !r.ok && r.errorClass === 'CONFLICT_409' : r.ok)
    replaySummary[kind] = { n: rows.length, expected: expectedReject ? 'reject_409' : 'replay_ok', expectedOk: oks.length, unexpected: rows.length - oks.length, latencyMs: summarize(rows.map(r => r.latencyMs)), errors: rows.filter(r => !oks.includes(r)).map(r => `${r.errorClass}: ${r.errorText}`).slice(0, 5) }
    console.log(`REL02_REPLAY label=${label} kind=${kind} n=${rows.length} expected=${expectedReject ? 'reject_409' : 'replay_ok'} ok=${oks.length} unexpected=${rows.length - oks.length} latencyMs=${JSON.stringify(replaySummary[kind].latencyMs)}`)
  }
  const doneCum = new Set<string>([...donePrev, ...doneThisRound.map(opId)])
  const oracle = await verifyState(manifest, roundIdx, doneCum)
  console.log(`REL02_ORACLE round=${label} PASS doneOps=${doneThisRound.length} ${JSON.stringify(oracle.totals)} revenue=${oracle.revenueSum} wip=${oracle.wipSum} cogs=${oracle.cogsSum} commands=${oracle.financialCommands}`)
  console.log(`REL02_DB_STATS round=${label} deadlocksDelta=${after.deadlocks - before.deadlocks} xactRollbackDelta=${after.rollback - before.rollback} xactCommitDelta=${after.commit - before.commit} connectionsBefore=${startConns} connectionsAfter=${endConns}`)
  const byKind: any = {}
  for (const kind of ['receipt', 'refund', 'sign'] as const) {
    const rows = results.filter(r => r.kind === kind)
    if (!rows.length) continue
    byKind[kind] = {
      n: rows.length, ok: rows.filter(r => r.ok).length, fail: rows.filter(r => !r.ok).length,
      latencyMs: summarize(rows.map(r => r.latencyMs)),
      errors: rows.filter(r => !r.ok).map(r => ({ errorClass: r.errorClass, controllable: r.controllable, error: r.errorText!.slice(0, 400) })),
    }
    console.log(`REL02_CATEGORY label=${label} kind=${kind} n=${rows.length} ok=${rows.filter(r => r.ok).length} fail=${rows.filter(r => !r.ok).length} latencyMs=${JSON.stringify(byKind[kind].latencyMs)}`)
  }
  console.log(`REL02_U0 label=${label} ${JSON.stringify(smpStats)}`)
  return {
    label, n: ops.length, elapsedMs: Number(elapsedMs.toFixed(2)),
    mix: { receipt: ops.filter(o => o.kind === 'receipt').length, refund: ops.filter(o => o.kind === 'refund').length, sign: ops.filter(o => o.kind === 'sign').length },
    ok: results.filter(r => r.ok).length, fail: initialFails.length,
    failByClass: Object.fromEntries([...new Set(initialFails.map(r => r.errorClass!))].map(c => [c, initialFails.filter(r => r.errorClass === c).length])),
    failures: initialFails.map(r => ({ kind: ops[r.i].kind, errorClass: r.errorClass, controllable: r.controllable, error: r.errorText!.slice(0, 400) })),
    retries, finalOk: results.filter(r => r.ok).length + retries.filter(r => r.ok).length,
    finalFail: ops.length - (results.filter(r => r.ok).length + retries.filter(r => r.ok).length),
    throughputOpsPerSec: Number(((results.filter(r => r.ok).length) / (elapsedMs / 1000)).toFixed(2)),
    byCategory: byKind, oracle, oracleCumulative: oracle, replay: replaySummary,
    u0: smpStats, deadlocksDelta: after.deadlocks - before.deadlocks, xactRollbackDelta: after.rollback - before.rollback,
    connectionsBefore: startConns, connectionsAfter: endConns,
    doneOps: doneThisRound, // not serialized; caller uses
  }
}

async function roundsMode() {
  validateDb()
  assert(existsSync(MANIFEST), `manifest not found: ${MANIFEST}`)
  const manifest: Manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  assert(manifest.run === RUN, 'manifest run mismatch')
  const env = await envInfo()
  console.log(`REL02_ENV ${JSON.stringify(env)}`)
  const out: any = { run: RUN, mode: 'rounds', env, startedAt: new Date().toISOString(), rounds: [], replay: {}, pendingDone: [] }
  const doneAll = new Set<string>()
  for (let r = 0; r < manifest.rounds.length; r++) {
    const rr = await runMeasuredRound(manifest, r, doneAll, { sampleMs: 25 })
    for (const o of rr.doneOps) doneAll.add(opId(o))
    console.log(`REL02_DONE_CUMULATIVE round=${rr.label} doneOps=${doneAll.size}`)
    delete (rr as any).doneOps
    out.rounds.push(rr)
  }
  if (OUT) writeFileSync(OUT, JSON.stringify(out), 'utf8')
  console.log(`REL02_ROUNDS_COMPLETE run=${RUN} rounds=${manifest.rounds.length} out=${OUT}`)
}

async function sustainedMode() {
  validateDb()
  assert(existsSync(MANIFEST), `manifest not found: ${MANIFEST}`)
  const manifest: Manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  assert(manifest.run === RUN, 'manifest run mismatch')
  assert(manifest.rounds.length === 1, 'sustained manifest must contain one round')
  const ops = manifest.rounds[0].ops
  const rate = Number(process.env.REL02_RATE ?? '5')
  assert(rate > 0, 'REL02_RATE must be positive')
  const durationSec = Number(process.env.REL02_DURATION ?? String(ops.length / rate))
  assert(Number.isFinite(durationSec) && durationSec > 0, 'REL02_DURATION invalid')
  const env = await envInfo()
  console.log(`REL02_ENV ${JSON.stringify(env)}`)
  console.log(`REL02_SUSTAINED_START run=${RUN} ops=${ops.length} rateOpsPerSec=${rate} durationSec=${durationSec}`)
  const before = await dbStats()
  const sampleMs = Number(process.env.REL02_SAMPLE_MS ?? '100')
  const strict = process.env.REL02_STRICT !== '0'
  const smp = startSampler(sampleMs)
  const startMono = mono()
  const intervalMs = 1000 / rate
  let active = 0, maxActive = 0, fired = 0, completed = 0
  const results: any[] = new Array(ops.length)
  const minuteStats: any[] = []
  let minute = 0, minuteCompleted = 0, minuteOk = 0, minuteFail = 0, minuteMaxActive = 0
  const pending: Promise<void>[] = []
  for (let i = 0; i < ops.length; i++) {
    const due = i * intervalMs
    const dueMinute = Math.floor(due / 60000)
    // Close the scheduled minute before the first operation of the next minute is fired.
    while (dueMinute > minute) {
      const row = { minute, firedAtEnd: fired, completed: minuteCompleted, ok: minuteOk, fail: minuteFail, throughputOpsPerSec: Number((minuteOk / 60).toFixed(2)), maxActive: minuteMaxActive, lagOps: fired - completed, partial: false }
      minuteStats.push(row)
      console.log(`REL02_SUSTAINED_MINUTE minute=${row.minute} fired=${row.firedAtEnd} completed=${row.completed} ok=${row.ok} fail=${row.fail} throughputOpsPerSec=${row.throughputOpsPerSec} maxActive=${row.maxActive} lagOps=${row.lagOps}`)
      minute++; minuteCompleted = 0; minuteOk = 0; minuteFail = 0; minuteMaxActive = 0
    }
    const wait = startMono + due - mono()
    if (wait > 0) await new Promise(r => setTimeout(r, wait))
    // pace by target time so timer drift does not accumulate
    const op = ops[i]
    fired++
    active++; if (active > maxActive) maxActive = active; if (active > minuteMaxActive) minuteMaxActive = active
    const p = (async () => {
      const s = mono()
      let res: any
      try { const v = await invoke(op); res = { i, kind: op.kind, ok: true, latencyMs: mono() - s, value: v } }
      catch (e) { res = { i, kind: op.kind, ok: false, latencyMs: mono() - s, error: e, errorClass: classify(e), errorText: errText(e) } }
      results[i] = res
      active--; completed++
      minuteCompleted++; if (res.ok) minuteOk++; else minuteFail++
    })()
    pending.push(p)
    if ((i + 1) % 300 === 0) console.log(`REL02_SUSTAINED_PROGRESS fired=${fired}/${ops.length} completed=${completed} active=${active} elapsedMs=${Math.round(mono() - startMono)}`)
  }
  await Promise.all(pending)
  const elapsedMs = mono() - startMono
  // remaining partial minute
  const lastMinuteSeconds = Math.max(1, (elapsedMs - minute * 60000) / 1000)
  const lastRow = { minute, firedAtEnd: fired, completed: minuteCompleted, ok: minuteOk, fail: minuteFail, throughputOpsPerSec: Number((minuteOk / lastMinuteSeconds).toFixed(2)), maxActive: minuteMaxActive, lagOps: fired - completed, partial: true, seconds: Number(lastMinuteSeconds.toFixed(2)) }
  minuteStats.push(lastRow)
  console.log(`REL02_SUSTAINED_MINUTE minute=${lastRow.minute} fired=${lastRow.firedAtEnd} completed=${lastRow.completed} ok=${lastRow.ok} fail=${lastRow.fail} throughputOpsPerSec=${lastRow.throughputOpsPerSec} maxActive=${lastRow.maxActive} lagOps=${lastRow.lagOps} partial=true seconds=${lastRow.seconds}`)
  await new Promise(r => setTimeout(r, 150))
  const smpStats = smp.stop()
  await new Promise(r => setTimeout(r, 300))
  const after = await dbStats()
  const okResults = results.filter(r => r?.ok); const failResults = results.filter(r => r && !r.ok)
  console.log(`REL02_SUSTAINED_END run=${RUN} fired=${fired} completed=${completed} ok=${okResults.length} fail=${failResults.length} elapsedMs=${Number(elapsedMs.toFixed(2))} avgOpsPerSec=${Number((okResults.length / (elapsedMs / 1000)).toFixed(2))} maxActive=${maxActive}`)
  for (const f of failResults.slice(0, 50)) console.log(`REL02_SUSTAINED_FAIL kind=${ops[f.i].kind} errorClass=${f.errorClass} error=${f.errorText}`)
  // Strict mode (default): no post-window retries; a failure means the run failed the first-attempt criterion.
  // REL02_STRICT=0 keeps the old diagnostic retry pass for stress investigations only.
  const retries: any[] = []
  for (const f of (strict ? [] : failResults)) {
    const op = ops[f.i]; const s = mono()
    if (!controllable(f.error)) { retries.push({ i: f.i, kind: op.kind, ok: false, errorClass: f.errorClass, error: f.errorText.slice(0, 300), skipped: 'not controllable' }); continue }
    try { await invoke(op); retries.push({ i: f.i, kind: op.kind, ok: true, latencyMs: Number((mono() - s).toFixed(2)) }) }
    catch (e) { retries.push({ i: f.i, kind: op.kind, ok: false, latencyMs: Number((mono() - s).toFixed(2)), errorClass: classify(e), error: errText(e).slice(0, 300) }) }
  }
  const finalOk = new Set(results.filter(r => r?.ok).map(r => r.i)); for (const r of retries) if (r.ok) finalOk.add(r.i)
  const doneOps = ops.filter((_, i) => finalOk.has(i))
  const oracle = await verifyState(manifest, 0, new Set(doneOps.map(opId)))
  console.log(`REL02_ORACLE run=${RUN} PASS doneOps=${doneOps.length} ${JSON.stringify(oracle.totals)} revenue=${oracle.revenueSum} wip=${oracle.wipSum} cogs=${oracle.cogsSum} commands=${oracle.financialCommands}`)
  // separate replay pass, sequential, measured separately (all succeeded receipts/refunds; signs must reject 409).
  const repStart = mono(); const rep: any[] = []
  for (const op of doneOps) {
    const s = mono()
    try { await replayOp(op); rep.push({ kind: op.kind, ok: true, latencyMs: mono() - s }) }
    catch (e) { rep.push({ kind: op.kind, ok: false, latencyMs: mono() - s, errorClass: classify(e), errorText: errText(e).slice(0, 200) }) }
  }
  const repMs = mono() - repStart
  const replaySummary: any = {}
  for (const kind of ['receipt', 'refund', 'sign'] as const) {
    const rows = rep.filter(r => r.kind === kind); if (!rows.length) continue
    const expectedReject = kind === 'sign'
    const oks = rows.filter(r => expectedReject ? !r.ok && r.errorClass === 'CONFLICT_409' : r.ok)
    replaySummary[kind] = { n: rows.length, expected: expectedReject ? 'reject_409' : 'replay_ok', expectedOk: oks.length, unexpected: rows.length - oks.length, latencyMs: summarize(rows.map(r => r.latencyMs)), errors: rows.filter(r => !oks.includes(r)).map(r => `${r.errorClass}: ${r.errorText}`).slice(0, 5) }
    console.log(`REL02_REPLAY kind=${kind} n=${rows.length} expected=${expectedReject ? 'reject_409' : 'replay_ok'} ok=${oks.length} unexpected=${rows.length - oks.length} latencyMs=${JSON.stringify(replaySummary[kind].latencyMs)}`)
  }
  const oracleAfterReplay = await verifyState(manifest, 0, new Set(doneOps.map(opId)))
  console.log(`REL02_ORACLE_AFTER_REPLAY run=${RUN} PASS doneOps=${doneOps.length}`)
  const deadlocksDelta = after.deadlocks - before.deadlocks
  console.log(`REL02_DB_STATS deadlocksDelta=${deadlocksDelta} xactRollbackDelta=${after.rollback - before.rollback} xactCommitDelta=${after.commit - before.commit}`)
  console.log(`REL02_U0 ${JSON.stringify(smpStats)}`)
  const byKind: any = {}
  for (const kind of ['receipt', 'refund', 'sign'] as const) {
    const rows = results.filter(r => r?.kind === kind); if (!rows.length) continue
    byKind[kind] = { n: rows.length, ok: rows.filter(r => r.ok).length, fail: rows.filter(r => !r.ok).length, latencyMs: summarize(rows.map(r => r.latencyMs)), errors: rows.filter(r => !r.ok).map(r => ({ errorClass: r.errorClass, error: r.errorText.slice(0, 300) })) }
    console.log(`REL02_CATEGORY kind=${kind} n=${rows.length} ok=${rows.filter(r => r.ok).length} fail=${rows.filter(r => !r.ok).length} latencyMs=${JSON.stringify(byKind[kind].latencyMs)}`)
  }
  const allLatency = summarize(results.filter(r => r).map(r => r.latencyMs))
  const replayUnexpected = Object.values(replaySummary).reduce((a: number, x: any) => a + Number(x.unexpected ?? 0), 0)
  const p2028 = failResults.filter(r => r.errorClass === 'P2028').length
  const deadlock40p01 = failResults.filter(r => r.errorClass === '40P01_DEADLOCK').length
  const strictChecks = {
    firstAttemptSuccess: okResults.length === ops.length && failResults.length === 0,
    firstAttemptOk: okResults.length, firstAttemptFail: failResults.length, total: ops.length,
    p2028Zero: p2028 === 0, deadlockZero: deadlock40p01 === 0 && deadlocksDelta === 0,
    doublePostingZero: oracle.ok === true && oracleAfterReplay.ok === true,
    financialDiscrepanciesZero: oracle.ok === true && oracleAfterReplay.ok === true,
    p95Ms: allLatency?.p95 ?? null, p95Le2000: (allLatency?.p95 ?? Number.POSITIVE_INFINITY) <= 2000,
    p99Ms: allLatency?.p99 ?? null, p99Le4000: (allLatency?.p99 ?? Number.POSITIVE_INFINITY) <= 4000,
    oraclePass: oracle.ok === true, oracleAfterReplayPass: oracleAfterReplay.ok === true,
    replayPass: replayUnexpected === 0,
    finalFailZero: (ops.length - (okResults.length + retries.filter(r => r.ok).length)) === 0,
    retriesUsed: retries.length,
  }
  const strictPass = strictChecks.firstAttemptSuccess && strictChecks.p2028Zero && strictChecks.deadlockZero &&
    strictChecks.doublePostingZero && strictChecks.financialDiscrepanciesZero && strictChecks.p95Le2000 &&
    strictChecks.p99Le4000 && strictChecks.oraclePass && strictChecks.oracleAfterReplayPass &&
    strictChecks.replayPass && strictChecks.finalFailZero
  console.log(`REL02_STRICT_${strictPass ? 'PASS' : 'FAIL'} run=${RUN} strictMode=${strict} checks=${JSON.stringify(strictChecks)}`)
  const out = {
    run: RUN, mode: 'sustained', env, startedAt: new Date().toISOString(),
    targetRate: rate, durationSec, ops: ops.length, fired, completed, elapsedMs: Number(elapsedMs.toFixed(2)),
    ok: okResults.length, fail: failResults.length, avgOpsPerSec: Number((okResults.length / (elapsedMs / 1000)).toFixed(2)),
    maxActive, retries, finalOk: okResults.length + retries.filter(r => r.ok).length, finalFail: failResults.length - retries.filter(r => r.ok).length,
    byCategory: byKind, minutes: minuteStats, u0: smpStats, deadlocksDelta: after.deadlocks - before.deadlocks, xactRollbackDelta: after.rollback - before.rollback,
    firstAttemptOk: okResults.length, firstAttemptFail: failResults.length, firstAttemptSuccess: strictChecks.firstAttemptSuccess,
    allLatencyMs: allLatency, strictMode: strict, strictChecks, strictPass,
    oracle, oracleAfterReplay, replay: replaySummary, replayElapsedMs: Number(repMs.toFixed(2)),
  }
  if (OUT) writeFileSync(OUT, JSON.stringify(out), 'utf8')
  if (strict && !strictPass) process.exitCode = 1
  console.log(`REL02_SUSTAINED_COMPLETE run=${RUN} out=${OUT}`)
}

async function main() {
  console.log(`REL02_BOOT mode=${MODE} run=${RUN} pid=${process.pid} node=${process.version}`)
  if (MODE === 'setup') await setup()
  else if (MODE === 'rounds') await roundsMode()
  else if (MODE === 'sustained') await sustainedMode()
  else throw new Error(`unknown REL02_MODE=${MODE}`)
}
main().catch(e => { console.error('REL02_FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await sampler.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
