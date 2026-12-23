// Independent hardening regression on agent candidate ae4454f8. Test-only script outside runtime branch.
import { createRequire } from 'node:module'
const require = createRequire('D:/CLAUDE/Project/unified-crm-finance/apps/web/package.json')
const { PrismaClient } = require('@prisma/client')
const db = new PrismaClient()
const run = process.env.B1_RUN_ID || 'b1vaefinal'
const now = new Date('2026-12-23T01:00:00.000Z')
let pass = 0, fail = 0
const log = []
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m) }
function errText(e) { return `${e?.code || ''} ${e?.message || e}` }
async function reject(label, fn, tokens) {
  try { await fn(); fail++; const line = `FAIL ${label}: expected reject`; log.push(line); console.log(line) }
  catch (e) {
    const t = errText(e)
    const ok = tokens.some((x) => t.includes(x))
    if (ok) pass++; else fail++
    const line = `${ok ? 'PASS' : 'FAIL'} REJECT ${label} :: ${t.replace(/\s+/g, ' ').slice(0, 320)}`
    log.push(line); console.log(line)
  }
}
async function ok(label, fn) {
  try { await fn(); pass++; const line = `PASS ${label}`; log.push(line); console.log(line) }
  catch (e) { fail++; const line = `FAIL ${label} :: ${errText(e)}`; log.push(line); console.log(line) }
}
const cols = `("id","costEventId","projectId","allocationId","costClass","location","amountKopecks","entryType","reversalOfId","revenueRecognitionId","businessDate","periodKey","commandKey","entryKey")`
async function insertCR(tx, suffix, loc, amount, rev) {
  const id = `${run}-hard-${suffix}`
  const cmdSuffix = suffix.startsWith('release') ? 'release' : suffix
  const sql = `INSERT INTO "CostRecognition" ${cols} VALUES ($1,$2,$3,$4,'MATERIALS',$5::"FinanceCostLocation",$6::bigint,'ORIGINAL',NULL,$7,$8::date,$9,$10,$11)`
  await tx.$executeRawUnsafe(sql, id, `${run}-ce-orig`, `${run}-p1`, `${run}-alloc1`, loc, String(amount), rev, '2026-12-20', '2026-12', `${run}-hard-cmd-${cmdSuffix}`, `${run}-hard-entry-${suffix}`)
  return id
}
async function newCommand(tx, suffix) {
  return tx.financialCommand.create({ data: { idempotencyKey: `${run}-hard-cmd-${suffix}`, commandType: 'B1_HARD', actorId: `${run}-user`, scopeKind: 'PROJECT', projectId: `${run}-p1`, requestHash: 'hard-hash' } })
}
try {
  console.log('B1_HARDENING_START run=' + run)
  await reject('negative ORIGINAL COGS posting rejected', () => db.$transaction(async tx => {
    await newCommand(tx, 'neg-cogs'); await insertCR(tx, 'neg-cogs', 'COGS', -100, `${run}-rev-orig`)
  }), ['fin_b1_cost_recognition_original_direction'])
  await reject('negative ORIGINAL WIP without revenue link rejected', () => db.$transaction(async tx => {
    await newCommand(tx, 'neg-wip-norev'); await insertCR(tx, 'neg-wip-norev', 'WIP', -100, null)
  }), ['fin_b1_cost_recognition_original_direction'])
  await ok('correct WIP release + positive COGS original under one atomic POSTED command', () => db.$transaction(async tx => {
    const suffix = 'release'
    await newCommand(tx, suffix)
    const w = await insertCR(tx, suffix + '-wip', 'WIP', -1800000, `${run}-rev-orig`)
    const c = await insertCR(tx, suffix + '-cogs', 'COGS', 1800000, `${run}-rev-orig`)
    await tx.financialCommand.update({ where: { idempotencyKey: `${run}-hard-cmd-${suffix}` }, data: { status: 'POSTED', completedAt: now, resultJson: { w, c } } })
  }))
  await reject('AcceptanceAllocation UPDATE forbidden', () => db.$executeRawUnsafe(`UPDATE "AcceptanceAllocation" SET "amountKopecks"="amountKopecks"+1 WHERE id=$1`, `${run}-alloc1`), ['FIN_B1_APPEND_ONLY'])
  await reject('AcceptanceAllocation DELETE forbidden', () => db.$executeRawUnsafe(`DELETE FROM "AcceptanceAllocation" WHERE id=$1`, `${run}-alloc1`), ['FIN_B1_APPEND_ONLY'])
  for (const [field, expr] of [['amountKopecks', `"amountKopecks"+1`], ['projectId', `$2`], ['contractId', `$3`], ['code', `$4`], ['currency', `'USD'`]]) {
    await reject(`ContractObligation ${field} rewrite rejected`, () => db.$executeRawUnsafe(`UPDATE "ContractObligation" SET "${field}"=${expr === '$2' ? '$2' : expr === '$3' ? '$3' : expr === '$4' ? '$4' : expr}, "updatedAt"=now() WHERE id=$1`, `${run}-ob1`, `${run}-p2`, `${run}-c2`, 'CHANGED'), ['FIN_B1_OBLIGATION_IMMUTABLE'])
  }
  const before = await db.contractObligation.findUnique({ where: { id: `${run}-ob1` }, select: { status: true } })
  await reject('ContractObligation status update allowed (rolled back sentinel)', () => db.$transaction(async tx => {
    const n = await tx.$executeRawUnsafe(`UPDATE "ContractObligation" SET status='PARTIAL', "updatedAt"=now() WHERE id=$1`, `${run}-ob1`)
    if (n !== 1) throw new Error('EXPECTED_STATUS_UPDATE_ONE')
    throw new Error('B1_AE_ROLLBACK_SENTINEL')
  }), ['B1_AE_ROLLBACK_SENTINEL'])
  const after = await db.contractObligation.findUnique({ where: { id: `${run}-ob1` }, select: { status: true } })
  if (before.status === after.status) { pass++; log.push(`PASS status update allowed but rollback preserved status=${after.status}`); console.log(`PASS status update allowed but rollback preserved status=${after.status}`) }
  else { fail++; log.push('FAIL status changed unexpectedly'); console.log('FAIL status changed unexpectedly') }
  const inprog = await db.financialCommand.count({ where: { status: 'IN_PROGRESS' } })
  const line = `OBSERVE FinancialCommand IN_PROGRESS count after atomic harness = ${inprog}`
  log.push(line); console.log(line)
  if (inprog !== 0) fail++
  console.log(`B1_HARDENING_SUMMARY pass=${pass} fail=${fail}`)
  log.push(`B1_HARDENING_SUMMARY pass=${pass} fail=${fail}`)
  if (fail) process.exitCode = 1
} catch (e) {
  console.error('B1_HARDENING_ERROR ' + (e?.stack || e)); process.exitCode = 1
} finally { await db.$disconnect() }
