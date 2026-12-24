// FIN-R01S1-B1 database verification. Real PostgreSQL only; no mocks.
// Run against a disposable database with B1_RUN_ID unique per DB:
//   B1_RUN_ID=b1v1 DATABASE_URL=... node scripts/fin-r01s1-b1-db-verify.mjs
import { PrismaClient } from '@prisma/client'

const root = new PrismaClient()
let prisma = root
let inFixtureTransaction = false
let probeSequence = 0
const runId = process.env.B1_RUN_ID || `b1-${Date.now()}`
const now = new Date('2026-12-23T01:00:00.000Z')
const results = []
let passed = 0
function ok(label, detail = '') {
  passed += 1
  results.push({ label, status: 'PASS', detail: String(detail).slice(0, 500) })
  console.log(`B1_PASS ${passed}: ${label}${detail ? ' :: ' + String(detail).slice(0, 320) : ''}`)
}
function fail(label, detail) {
  results.push({ label, status: 'FAIL', detail: String(detail).slice(0, 1000) })
  console.error(`B1_FAIL ${label} :: ${detail}`)
}
function assert(condition, message) { if (!condition) throw new Error('ASSERT: ' + message) }
function errText(e) { return `${e?.code || ''} ${e?.meta?.code || ''} ${e?.message || e}` }

// ---------- raw insert helpers for constraint probes ----------
const RR = `INSERT INTO "RevenueRecognition"
 ("id","projectId","acceptanceActId","allocationId","recognitionGeneration","amountKopecks","entryType","reversalOfId","reasonCode","businessDate","periodKey","occurredAt","commandKey","entryKey")
 VALUES ($1,$2,$3,$4,$5::int,$6::bigint,$7::"FinanceEntryType",$8,$9,$10::date,$11,$12::timestamptz,$13,$14)`
async function insertRevenue(o, db = prisma) {
  await db.$executeRawUnsafe(RR, o.id, o.projectId, o.acceptanceActId, o.allocationId, o.generation ?? 1,
    String(o.amount), o.entryType || 'ORIGINAL', o.reversalOfId || null, o.reasonCode || null,
    o.businessDate || '2026-12-20', o.periodKey || '2026-12', o.occurredAt || now.toISOString(), o.commandKey, o.entryKey)
}
const CE = `INSERT INTO "CostEvent"
 ("id","projectId","allocationId","costClass","sourceType","sourceId","sourceRevision","amountKopecks","entryType","reversalOfId","occurredAt","businessDate","periodKey","commandKey","entryKey")
 VALUES ($1,$2,$3,$4::"FinanceCostClass",$5::"FinanceCostSourceType",$6,$7::int,$8::bigint,$9::"FinanceEntryType",$10,$11::timestamptz,$12::date,$13,$14,$15)`
async function insertCostEvent(o) {
  await prisma.$executeRawUnsafe(CE, o.id, o.projectId, o.allocationId || null, o.costClass || 'MATERIALS',
    o.sourceType || 'MATERIAL_CONSUMPTION', o.sourceId, o.sourceRevision ?? 1, String(o.amount), o.entryType || 'ORIGINAL',
    o.reversalOfId || null, o.occurredAt || now.toISOString(), o.businessDate || '2026-12-20', o.periodKey || '2026-12',
    o.commandKey, o.entryKey)
}
const CR = `INSERT INTO "CostRecognition"
 ("id","costEventId","projectId","allocationId","costClass","location","amountKopecks","entryType","reversalOfId","revenueRecognitionId","businessDate","periodKey","commandKey","entryKey")
 VALUES ($1,$2,$3,$4,$5::"FinanceCostClass",$6::"FinanceCostLocation",$7::bigint,$8::"FinanceEntryType",$9,$10,$11::date,$12,$13,$14)`
async function insertCostRecognition(o) {
  await prisma.$executeRawUnsafe(CR, o.id, o.costEventId, o.projectId, o.allocationId ?? null,
    o.costClass || 'MATERIALS', o.location || 'WIP', String(o.amount), o.entryType || 'ORIGINAL',
    o.reversalOfId || null, o.revenueRecognitionId || null, o.businessDate || '2026-12-20', o.periodKey || '2026-12',
    o.commandKey, o.entryKey)
}
async function mustReject(label, fn, expectedTexts) {
  try {
    if (inFixtureTransaction) await prisma.$executeRawUnsafe(`SAVEPOINT b1_probe_${++probeSequence}`)
    await fn()
    throw new Error('EXPECTED_REJECTION_NOT_RAISED')
  } catch (e) {
    if (inFixtureTransaction) {
      await prisma.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT b1_probe_${probeSequence}`)
      await prisma.$executeRawUnsafe(`RELEASE SAVEPOINT b1_probe_${probeSequence}`)
    }
    if (String(e?.message).includes('EXPECTED_REJECTION_NOT_RAISED')) throw e
    const text = errText(e)
    const matched = expectedTexts.some((t) => text.includes(t))
    if (!matched) throw new Error(`wrong rejection for ${label}: expected ${expectedTexts.join('|')} got ${text}`)
    ok(label, text.replace(/\s+/g, ' ').slice(0, 260))
  }
}
async function count(sql, ...args) {
  const rows = await prisma.$queryRawUnsafe(sql, ...args)
  return Number(rows[0].n)
}

try {
  console.log(`B1_START runId=${runId} node=${process.version}`)
  const p1 = `${runId}-p1`, p2 = `${runId}-p2`
  const u = `${runId}-user`, ctc = `${runId}-contact`, c1 = `${runId}-c1`, c2 = `${runId}-c2`
  const a1 = `${runId}-act1`, a2 = `${runId}-act2`, o1 = `${runId}-ob1`
  const cmd1 = `${runId}-cmd1`, cmd2 = `${runId}-cmd2`, cmdP2 = `${runId}-cmdP2`, cmdRole = `${runId}-cmdRole`
  const al1 = `${runId}-alloc1`
  const r1 = `${runId}-rev-orig`, r1rev = `${runId}-rev-reversal`
  const ce1 = `${runId}-ce-orig`, ce1rev = `${runId}-ce-reversal`
  const cr1 = `${runId}-cr-orig`, cr1rev = `${runId}-cr-reversal`

  // Existing tables seeded with real Prisma Client generated from modified schema.
  await prisma.user.create({ data: { id: u, email: `${runId}@example.invalid`, name: 'B1 DB verify', passwordHash: 'not-a-login', updatedAt: now } })
  await prisma.contact.create({ data: { id: ctc, type: 'company', companyName: 'B1 customer', updatedAt: now } })
  await prisma.contract.create({ data: { id: c1, number: `${runId}-contract-1`, contactId: ctc, title: 'B1 contract 1', amount: '500000.00', updatedAt: now } })
  await prisma.contract.create({ data: { id: c2, number: `${runId}-contract-2`, contactId: ctc, title: 'B1 contract 2', amount: '500000.00', updatedAt: now } })
  await prisma.project.create({ data: { id: p1, externalNumber: `${runId}-project-1`, name: 'B1 project 1', contractId: c1, contractAmount: '500000.00', managerId: u, updatedAt: now } })
  await prisma.project.create({ data: { id: p2, externalNumber: `${runId}-project-2`, name: 'B1 project 2', contractId: c2, contractAmount: '500000.00', managerId: u, updatedAt: now } })
  await prisma.acceptanceAct.create({ data: { id: a1, projectId: p1, number: 1, status: 'signed', signedAt: now, signedById: u, updatedAt: now } })
  await prisma.acceptanceAct.create({ data: { id: a2, projectId: p2, number: 1, status: 'signed', signedAt: now, signedById: u, updatedAt: now } })
  ok('generated Prisma Client creates legacy base/fixture rows (existing AcceptanceAct cardinality untouched)')

  await root.$transaction(async (tx) => {
  prisma = tx
  inFixtureTransaction = true
  // Prisma new-model checks through generated client.
  const cmd = await prisma.financialCommand.create({ data: { idempotencyKey: cmd1, commandType: 'B1_RECOGNIZE_ACT', actorId: u, scopeKind: 'PROJECT', projectId: p1, requestHash: 'hash-cmd1' } })
  assert(cmd.status === 'IN_PROGRESS' && cmd.completedAt === null, 'command starts IN_PROGRESS')
  const ob = await prisma.contractObligation.create({ data: { id: o1, contractId: c1, projectId: p1, code: 'OB-1', amountKopecks: 50000000n } })
  assert(ob.amountKopecks === 50000000n, 'BigInt kopecks roundtrip')
  const alloc = await prisma.acceptanceAllocation.create({ data: { id: al1, acceptanceActId: a1, obligationId: o1, amountKopecks: 50000000n } })
  assert(alloc.amountKopecks === 50000000n, 'allocation BigInt')
  await prisma.financialCommand.create({ data: { idempotencyKey: cmd2, commandType: 'B1_PROBE', actorId: u, scopeKind: 'PROJECT', projectId: p1, requestHash: 'hash-cmd2' } })
  await prisma.financialCommand.create({ data: { idempotencyKey: cmdP2, commandType: 'B1_PROBE', actorId: u, scopeKind: 'PROJECT', projectId: p2, requestHash: 'hash-cmdP2' } })
  ok('Prisma creates six new models; command IN_PROGRESS; obligation/allocation FK and BigInt kopecks')

  // One command creates multiple signed ledger rows (COR-05 command key != entry keys).
  await prisma.revenueRecognition.create({ data: { id: r1, projectId: p1, acceptanceActId: a1, allocationId: al1, recognitionGeneration: 1, amountKopecks: 10000000n, entryType: 'ORIGINAL', businessDate: new Date('2026-12-20T00:00:00Z'), periodKey: '2026-12', occurredAt: now, commandKey: cmd1, entryKey: `${runId}-entry-r1` } })
  await insertRevenue({ id: r1rev, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 1, amount: -10000000n, entryType: 'REVERSAL', reversalOfId: r1, reasonCode: 'correction', commandKey: cmd1, entryKey: `${runId}-entry-r1rev` })
  await prisma.costEvent.create({ data: { id: ce1, projectId: p1, allocationId: al1, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: `${runId}-source-1`, sourceRevision: 1, amountKopecks: 1800000n, entryType: 'ORIGINAL', occurredAt: now, businessDate: new Date('2026-12-20T00:00:00Z'), periodKey: '2026-12', commandKey: cmd1, entryKey: `${runId}-entry-ce1` } })
  await insertCostEvent({ id: ce1rev, projectId: p1, allocationId: al1, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: `${runId}-source-1`, sourceRevision: 1, amount: -1800000n, entryType: 'REVERSAL', reversalOfId: ce1, commandKey: cmd1, entryKey: `${runId}-entry-ce1rev` })
  await prisma.costRecognition.create({ data: { id: cr1, costEventId: ce1, projectId: p1, allocationId: al1, costClass: 'MATERIALS', location: 'WIP', amountKopecks: 1800000n, entryType: 'ORIGINAL', businessDate: new Date('2026-12-20T00:00:00Z'), periodKey: '2026-12', commandKey: cmd1, entryKey: `${runId}-entry-cr1` } })
  await insertCostRecognition({ id: cr1rev, costEventId: ce1, projectId: p1, allocationId: al1, costClass: 'MATERIALS', location: 'WIP', amount: -1800000n, entryType: 'REVERSAL', reversalOfId: cr1, commandKey: cmd1, entryKey: `${runId}-entry-cr1rev` })
  const countsByCommand = await prisma.$queryRawUnsafe(`SELECT (SELECT count(*)::int FROM "RevenueRecognition" WHERE "commandKey"=$1) rr,(SELECT count(*)::int FROM "CostEvent" WHERE "commandKey"=$1) ce,(SELECT count(*)::int FROM "CostRecognition" WHERE "commandKey"=$1) cr`, cmd1)
  assert(countsByCommand[0].rr === 2 && countsByCommand[0].ce === 2 && countsByCommand[0].cr === 2, 'same command has multiple distinct entry keys')
  ok('one FinancialCommand creates multiple ledger entries with distinct entryKey', JSON.stringify(countsByCommand[0]))

  // COR-03: exact reversal, duplicate reversal, reversal of reversal, wrong amount, repeated original.
  await mustReject('reject duplicate reversal of same original', () => insertRevenue({ id: `${runId}-dup-rev`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 1, amount: -10000000n, entryType: 'REVERSAL', reversalOfId: r1, reasonCode: 'again', commandKey: cmd2, entryKey: `${runId}-entry-dup-rev` }), ['23505', 'duplicate key', 'reversalOfId'])
  await mustReject('reject reversal of another reversal (CostRecognition)', () => insertCostRecognition({ id: `${runId}-rev-of-rev`, costEventId: ce1, projectId: p1, allocationId: al1, costClass: 'MATERIALS', location: 'WIP', amount: 1800000n, entryType: 'REVERSAL', reversalOfId: cr1rev, commandKey: cmd2, entryKey: `${runId}-entry-rev-of-rev` }), ['FIN_B1_REVERSAL_INVALID'])
  await mustReject('reject wrong-sign/exact-opposite reversal amount', () => insertRevenue({ id: `${runId}-wrong-rev`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 1, amount: -9999999n, entryType: 'REVERSAL', reversalOfId: r1, reasonCode: 'wrong amt', commandKey: cmd2, entryKey: `${runId}-entry-wrong-rev` }), ['FIN_B1_REVERSAL_INVALID'])
  await mustReject('reject original revenue with negative amount', () => insertRevenue({ id: `${runId}-neg-orig`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 2, amount: -1n, entryType: 'ORIGINAL', commandKey: cmd2, entryKey: `${runId}-entry-neg-orig` }), ['fin_b1_revenue_signed_shape'])
  await mustReject('reject repeated original RevenueRecognition entryKey', () => insertRevenue({ id: `${runId}-dup-entry`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 2, amount: 1n, entryType: 'ORIGINAL', commandKey: cmd2, entryKey: `${runId}-entry-r1` }), ['23505', 'duplicate key'])
  await mustReject('reject repeated original RevenueRecognition natural (allocation,generation)', () => insertRevenue({ id: `${runId}-dup-natural-rev`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 1, amount: 1n, entryType: 'ORIGINAL', commandKey: cmd2, entryKey: `${runId}-entry-dup-natural-rev` }), ['23505', 'duplicate key', 'fin_b1_revenue_original_key'])
  await mustReject('reject repeated original CostEvent natural source', () => insertCostEvent({ id: `${runId}-dup-natural-ce`, projectId: p1, allocationId: al1, sourceId: `${runId}-source-1`, sourceRevision: 1, amount: 2n, entryType: 'ORIGINAL', commandKey: cmd2, entryKey: `${runId}-entry-dup-natural-ce` }), ['23505', 'duplicate key', 'fin_b1_cost_event_original_source_key'])

  // COR-02: cross-project references rejected even though each individual FK exists.
  await mustReject('reject ContractObligation project/contract mismatch', () => prisma.contractObligation.create({ data: { id: `${runId}-bad-ob`, contractId: c1, projectId: p2, code: 'BAD-OB', amountKopecks: 1n } }), ['FIN_B1_CROSS_PROJECT'])
  await mustReject('reject AcceptanceAllocation act/obligation project mismatch', () => prisma.acceptanceAllocation.create({ data: { id: `${runId}-bad-alloc`, acceptanceActId: a2, obligationId: o1, amountKopecks: 1n } }), ['FIN_B1_CROSS_PROJECT'])
  await mustReject('reject RevenueRecognition project/act/allocation mismatch', () => insertRevenue({ id: `${runId}-bad-rev`, projectId: p2, acceptanceActId: a2, allocationId: al1, generation: 1, amount: 5n, entryType: 'ORIGINAL', commandKey: cmdP2, entryKey: `${runId}-entry-bad-rev` }), ['FIN_B1_CROSS_PROJECT'])
  await mustReject('reject CostEvent allocated to another project', () => insertCostEvent({ id: `${runId}-bad-ce`, projectId: p2, allocationId: al1, sourceId: `${runId}-bad-source`, sourceRevision: 1, amount: 5n, entryType: 'ORIGINAL', commandKey: cmdP2, entryKey: `${runId}-entry-bad-ce` }), ['FIN_B1_CROSS_PROJECT'])
  await mustReject('reject CostRecognition project/costEvent mismatch', () => insertCostRecognition({ id: `${runId}-bad-cr`, costEventId: ce1, projectId: p2, allocationId: al1, amount: 5n, entryType: 'ORIGINAL', commandKey: cmdP2, entryKey: `${runId}-entry-bad-cr` }), ['FIN_B1_CROSS_PROJECT'])
  await mustReject('reject CostRecognition command project mismatch', () => insertCostRecognition({ id: `${runId}-bad-cmd-cr`, costEventId: ce1, projectId: p1, allocationId: al1, amount: 5n, entryType: 'ORIGINAL', commandKey: cmdP2, entryKey: `${runId}-entry-bad-cmd-cr` }), ['FIN_B1_CROSS_PROJECT'])

  // COR-05/07 command contract.
  await mustReject('reject command insert already POSTED', () => prisma.financialCommand.create({ data: { idempotencyKey: `${runId}-bad-posted-create`, commandType: 'X', actorId: u, scopeKind: 'PROJECT', projectId: p1, requestHash: 'x', status: 'POSTED', completedAt: now, resultJson: {} } }), ['FIN_B1_COMMAND_INSERT_CONTRACT'])
  await mustReject('reject changing immutable command requestHash', () => prisma.$executeRawUnsafe(`UPDATE "FinancialCommand" SET "requestHash"='changed' WHERE "idempotencyKey"=$1`, cmd2), ['FIN_B1_COMMAND_IMMUTABLE'])
  await mustReject('reject invalid command scope kind', () => prisma.financialCommand.create({ data: { idempotencyKey: `${runId}-bad-scope`, commandType: 'X', actorId: u, scopeKind: 'WHATEVER', projectId: p1, requestHash: 'x' } }), ['fin_b1_command_scope_valid'])
  const posted = await prisma.financialCommand.update({ where: { idempotencyKey: cmd1 }, data: { status: 'POSTED', completedAt: new Date('2026-12-23T01:00:01Z'), resultJson: { revenueIds: [r1, r1rev], costEventIds: [ce1, ce1rev], costRecognitionIds: [cr1, cr1rev] } } })
  assert(posted.status === 'POSTED' && posted.resultJson.revenueIds.length === 2 && posted.resultJson.revenueIds[0] === r1, 'posted result replay data')
  ok('command resultJson stores multi-entry result and POSTED status')
  await mustReject('reject update to POSTED command', () => prisma.financialCommand.update({ where: { idempotencyKey: cmd1 }, data: { resultId: 'mutated' } }), ['FIN_B1_COMMAND_IMMUTABLE'])
  await mustReject('reject adding ledger to POSTED command', () => insertRevenue({ id: `${runId}-late-rev`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 9, amount: 1n, entryType: 'ORIGINAL', commandKey: cmd1, entryKey: `${runId}-entry-late-rev` }), ['FIN_B1_COMMAND_NOT_OPEN'])
  await mustReject('reject POSTED command without resultJson (in_progress -> posted guard)', () => prisma.$executeRawUnsafe(`UPDATE "FinancialCommand" SET status='POSTED', "completedAt"=now(), "resultKind"='x' WHERE "idempotencyKey"=$1`, cmd2), ['FIN_B1_COMMAND_POSTED'])

  // COR-04 periodKey / closed period.
  const closeId = `${runId}-pc-2027-03`
  const existingClose = await prisma.periodClose.findUnique({ where: { period: '2027-03' } })
  if (existingClose) {
    assert(existingClose.isClosed === true, 'existing 2027-03 PeriodClose must be closed')
    ok('reused closed PeriodClose fixture 2027-03 from prior run on same DB', existingClose.id)
  } else {
    await prisma.periodClose.create({ data: { id: closeId, period: '2027-03', isClosed: true, closedBy: u, closedAt: now, updatedAt: now } })
    ok('created closed PeriodClose fixture 2027-03 (real trigger/audit path, owner seed)')
  }
  await mustReject('reject periodKey mismatch with businessDate', () => insertRevenue({ id: `${runId}-bad-period`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 3, amount: 1n, entryType: 'ORIGINAL', businessDate: '2026-12-20', periodKey: '2027-01', commandKey: cmd2, entryKey: `${runId}-entry-bad-period` }), ['FIN_B1_PERIOD_KEY_MISMATCH'])
  await mustReject('reject ledger insert into closed period 2027-03', () => insertRevenue({ id: `${runId}-closed-period`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 4, amount: 1n, entryType: 'ORIGINAL', businessDate: '2027-03-15', periodKey: '2027-03', commandKey: cmd2, entryKey: `${runId}-entry-closed-period` }), ['CRM_PERIOD_CLOSED'])

  // COR-08: append-only triggers for UPDATE/DELETE/TRUNCATE (migration owner).
  await mustReject('reject UPDATE RevenueRecognition', () => prisma.$executeRawUnsafe(`UPDATE "RevenueRecognition" SET "amountKopecks"="amountKopecks"+1 WHERE id=$1`, r1), ['FIN_B1_APPEND_ONLY'])
  await mustReject('reject DELETE RevenueRecognition', () => prisma.$executeRawUnsafe(`DELETE FROM "RevenueRecognition" WHERE id=$1`, r1), ['FIN_B1_APPEND_ONLY'])
  await mustReject('reject UPDATE CostEvent', () => prisma.$executeRawUnsafe(`UPDATE "CostEvent" SET "amountKopecks"="amountKopecks"+1 WHERE id=$1`, ce1), ['FIN_B1_APPEND_ONLY'])
  await mustReject('reject DELETE CostEvent', () => prisma.$executeRawUnsafe(`DELETE FROM "CostEvent" WHERE id=$1`, ce1), ['FIN_B1_APPEND_ONLY'])
  await mustReject('reject UPDATE CostRecognition', () => prisma.$executeRawUnsafe(`UPDATE "CostRecognition" SET "amountKopecks"="amountKopecks"+1 WHERE id=$1`, cr1), ['FIN_B1_APPEND_ONLY'])
  await mustReject('reject DELETE CostRecognition', () => prisma.$executeRawUnsafe(`DELETE FROM "CostRecognition" WHERE id=$1`, cr1), ['FIN_B1_APPEND_ONLY'])
  for (const key of [cmd2, cmdP2]) {
    await prisma.financialCommand.update({ where: { idempotencyKey: key }, data: { status: 'POSTED', completedAt: now, resultJson: { probe: true } } })
  }
  }, { timeout: 120000 })
  prisma = root
  inFixtureTransaction = false

  for (const table of ['ContractObligation', 'AcceptanceAllocation', 'RevenueRecognition', 'CostEvent', 'CostRecognition', 'FinancialCommand']) {
    await mustReject(`reject TRUNCATE ${table}`, () => prisma.$executeRawUnsafe(`TRUNCATE TABLE "${table}"`), ['FIN_B1_TRUNCATE_FORBIDDEN', 'cannot truncate a table referenced in a foreign key constraint'])
  }
  await mustReject('reject TRUNCATE ContractObligation CASCADE via trigger', () => prisma.$executeRawUnsafe(`TRUNCATE TABLE "ContractObligation" CASCADE`), ['FIN_B1_TRUNCATE_FORBIDDEN'])


  // COR-08 privileges: NOLOGIN finance runtime role exists, table/column grants limited.
  const privRows = await prisma.$queryRawUnsafe(`SELECT
    has_table_privilege('crm_finance_runtime','public."RevenueRecognition"','UPDATE') rr_update,
    has_table_privilege('crm_finance_runtime','public."RevenueRecognition"','DELETE') rr_delete,
    has_table_privilege('crm_finance_runtime','public."RevenueRecognition"','TRUNCATE') rr_truncate,
    has_table_privilege('crm_finance_runtime','public."RevenueRecognition"','INSERT') rr_insert,
    has_table_privilege('crm_finance_runtime','public."FinancialCommand"','INSERT') fc_insert,
    has_column_privilege('crm_finance_runtime','public."FinancialCommand"','requestHash','UPDATE') fc_req_update,
    has_column_privilege('crm_finance_runtime','public."FinancialCommand"','resultJson','UPDATE') fc_result_update`)
  const pv = privRows[0]
  assert(pv.rr_update === false && pv.rr_delete === false && pv.rr_truncate === false && pv.rr_insert === true && pv.fc_insert === true && pv.fc_req_update === false && pv.fc_result_update === true, 'role privilege matrix')
  ok('crm_finance_runtime privileges: ledger SELECT/INSERT only; command result columns only', JSON.stringify(pv))
  await mustReject('runtime role UPDATE ledger denied by privilege', () => prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`); await tx.$executeRawUnsafe(`UPDATE "RevenueRecognition" SET "amountKopecks"="amountKopecks"+1 WHERE id=$1`, r1) }), ['42501', 'permission denied'])
  await mustReject('runtime role UPDATE immutable command requestHash denied', () => prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`); await tx.$executeRawUnsafe(`UPDATE "FinancialCommand" SET "requestHash"='x' WHERE "idempotencyKey"=$1`, cmd2) }), ['42501', 'permission denied'])
  await mustReject('runtime role TRUNCATE denied', () => prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`); await tx.$executeRawUnsafe(`TRUNCATE TABLE "ContractObligation"`) }), ['42501', 'permission denied'])
  // Allowed role path inside a rolled-back transaction: create command, ledger row, then mark POSTED via allowed columns.
  let roleErr = null
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`)
      await tx.$executeRawUnsafe(`INSERT INTO "FinancialCommand" ("idempotencyKey","commandType","actorId","scopeKind","projectId","requestHash","updatedAt") VALUES ($1,'B1_ROLE','${u}','PROJECT',$2,'rolehash',now())`, cmdRole, p1)
      await insertRevenue({ id: `${runId}-role-rev`, projectId: p1, acceptanceActId: a1, allocationId: al1, generation: 5, amount: 1n, entryType: 'ORIGINAL', commandKey: cmdRole, entryKey: `${runId}-entry-role-rev` }, tx)
      await tx.$executeRawUnsafe(`UPDATE "FinancialCommand" SET status='POSTED', "completedAt"=now(), "resultJson"='{"ok":true}'::jsonb, "updatedAt"=now() WHERE "idempotencyKey"=$1`, cmdRole)
      throw new Error('B1_ROLE_TX_ROLLBACK_SENTINEL')
    }, { timeout: 15000 })
    throw new Error('expected rollback sentinel not thrown')
  } catch (e) { roleErr = e }
  assert(String(roleErr?.message).includes('B1_ROLE_TX_ROLLBACK_SENTINEL'), 'role allowed path rolled back by sentinel; actual=' + errText(roleErr).slice(0, 1200))
  assert(await count(`SELECT count(*)::int n FROM "FinancialCommand" WHERE "idempotencyKey"=$1`, cmdRole) === 0, 'role command rolled back')
  assert(await count(`SELECT count(*)::int n FROM "RevenueRecognition" WHERE "commandKey"=$1`, cmdRole) === 0, 'role ledger rolled back')
  ok('crm_finance_runtime allowed command INSERT + ledger INSERT + result-only UPDATE, rolled back completely by sentinel')

  // Concurrency: same idempotency key, first holds uncommitted insert; second blocks then unique rejects after commit.
  const ckey = `${runId}-concurrent-key`
  const c1Client = new PrismaClient()
  const c2Client = new PrismaClient()
  let releaseGate, markInserted
  const gate = new Promise((resolve) => { releaseGate = resolve })
  const inserted = new Promise((resolve) => { markInserted = resolve })
  let secondDone = false, secondOutcome = null
  try {
    const pFirst = c1Client.$transaction(async (tx) => {
      await tx.financialCommand.create({ data: { idempotencyKey: ckey, commandType: 'B1_CONCURRENT', actorId: u, scopeKind: 'PROJECT', projectId: p1, requestHash: 'same-hash' } })
      markInserted()
      await gate
      await tx.financialCommand.update({ where: { idempotencyKey: ckey }, data: { status: 'POSTED', completedAt: now, resultJson: { ok: true } } })
      return 'first-committed'
    }, { timeout: 20000 })
    await inserted
    const pSecond = c2Client.financialCommand.create({ data: { idempotencyKey: ckey, commandType: 'B1_CONCURRENT', actorId: u, scopeKind: 'PROJECT', projectId: p1, requestHash: 'same-hash' } })
      .then(() => { secondDone = true; secondOutcome = 'CREATED_UNEXPECTED'; return 'unexpected' })
      .catch((e) => { secondDone = true; secondOutcome = errText(e); return 'rejected' })
    await new Promise((r) => setTimeout(r, 500))
    const blockedWhileFirstOpen = !secondDone
    releaseGate()
    const firstResult = await pFirst
    const secondResult = await pSecond
    assert(firstResult === 'first-committed' && secondResult === 'rejected' && blockedWhileFirstOpen === true, 'second waits then unique rejects')
    assert(secondOutcome.includes('P2002') || secondOutcome.includes('23505') || secondOutcome.includes('Unique constraint'), 'second unique error code')
    const n = await count(`SELECT count(*)::int n FROM "FinancialCommand" WHERE "idempotencyKey"=$1`, ckey)
    assert(n === 1, 'exactly one command key row')
    ok('concurrent identical command key: second blocked while first open, one committed row only', `blockedWhileFirstOpen=${blockedWhileFirstOpen}; second=${String(secondOutcome).slice(0, 160)}`)
  } finally { releaseGate(); await c1Client.$disconnect(); await c2Client.$disconnect() }

  // Forced rollback: command + ledger inserted then sentinel exception -> complete state unchanged.
  const rollKey = `${runId}-rollback-cmd`
  const beforeR = await count(`SELECT count(*)::int n FROM "RevenueRecognition"`)
  const beforeC = await count(`SELECT count(*)::int n FROM "CostRecognition"`)
  let rbErr = null
  try {
    await prisma.$transaction(async (tx) => {
      await tx.financialCommand.create({ data: { idempotencyKey: rollKey, commandType: 'B1_ROLLBACK', actorId: u, scopeKind: 'PROJECT', projectId: p1, requestHash: 'rb' } })
      await tx.revenueRecognition.create({ data: { id: `${runId}-rollback-rev`, projectId: p1, acceptanceActId: a1, allocationId: al1, recognitionGeneration: 6, amountKopecks: 777n, entryType: 'ORIGINAL', businessDate: new Date('2026-12-20T00:00:00Z'), periodKey: '2026-12', occurredAt: now, commandKey: rollKey, entryKey: `${runId}-entry-rollback-rev` } })
      await tx.costRecognition.create({ data: { id: `${runId}-rollback-cr`, costEventId: ce1, projectId: p1, allocationId: al1, costClass: 'MATERIALS', location: 'WIP', amountKopecks: 10n, entryType: 'ORIGINAL', businessDate: new Date('2026-12-20T00:00:00Z'), periodKey: '2026-12', commandKey: rollKey, entryKey: `${runId}-entry-rollback-cr` } })
      throw new Error('B1_FORCED_ROLLBACK_SENTINEL')
    }, { timeout: 15000 })
  } catch (e) { rbErr = e }
  assert(String(rbErr?.message).includes('B1_FORCED_ROLLBACK_SENTINEL'), 'rollback sentinel')
  assert(await count(`SELECT count(*)::int n FROM "RevenueRecognition"`) === beforeR, 'revenue count unchanged after rollback')
  assert(await count(`SELECT count(*)::int n FROM "CostRecognition"`) === beforeC, 'cost recognition count unchanged after rollback')
  assert(await count(`SELECT count(*)::int n FROM "FinancialCommand" WHERE "idempotencyKey"=$1`, rollKey) === 0, 'command key removed on rollback')
  ok('forced rollback: command key + ledger rows absent, before counts unchanged', `revenue=${beforeR} costRecognition=${beforeC}`)

  // Deferred commit contract: independently committed transactions.
  const commandData = (key) => ({ idempotencyKey: key, commandType: 'B1_TX', actorId: u, scopeKind: 'PROJECT', projectId: p1, requestHash: 'tx-hash' })
  const finish = (tx, key) => tx.financialCommand.update({ where: { idempotencyKey: key }, data: { status: 'POSTED', completedAt: now, resultJson: { ok: true } } })
  const unfinished = runId + '-unfinished'
  await mustReject('TX01 unfinished command commit rejected', () => root.$transaction(async tx => {
    await tx.financialCommand.create({ data: commandData(unfinished) })
    // Return normally: PostgreSQL must reject the actual COMMIT.
  }), ['FIN_B1_COMMAND_UNFINISHED'])
  assert(await root.financialCommand.count({where:{idempotencyKey:unfinished}}) === 0, 'unfinished absent')
  const atomic = runId + '-atomic'
  const atomicRow = runId + '-atomic-revenue'
  const postAtomic = async (tx) => {
    await tx.financialCommand.create({data:commandData(atomic)})
    await insertRevenue({id:atomicRow,projectId:p1,acceptanceActId:a1,allocationId:al1,generation:20,amount:1n,commandKey:atomic,entryKey:atomicRow},tx)
  }
  await mustReject('TX02 unfinished command with posting rolls back', () => root.$transaction(async tx => {
    await postAtomic(tx)
    // Return normally: PostgreSQL must reject the actual COMMIT.
  }), ['FIN_B1_COMMAND_UNFINISHED'])
  assert(await root.financialCommand.count({where:{idempotencyKey:atomic}}) === 0 && await root.revenueRecognition.count({where:{id:atomicRow}}) === 0,'atomic rollback')
  await root.$transaction(async tx => { await postAtomic(tx); await finish(tx,atomic) })
  assert(await root.revenueRecognition.count({where:{id:atomicRow}}) === 1,'posting committed')
  ok('TX03/TX05 completed command commits; rolled back key reusable')
  await mustReject('TX04 duplicate completed key rejected',()=>root.financialCommand.create({data:commandData(atomic)}),['P2002','23505'])
  assert(await root.revenueRecognition.count({where:{id:atomicRow}}) === 1,'no duplicate posting')

  // Allocation capacity: B1 has one act per project and unique act/obligation.
  // Distinct-act aggregate overrun is structurally unavailable until B2.
  const obTx = runId + '-ob-tx'
  await root.contractObligation.create({data:{id:obTx,contractId:c1,projectId:p1,code:'OB-TX',amountKopecks:100n}})
  const allocData = {id:runId+'-alloc-tx',acceptanceActId:a1,obligationId:obTx,amountKopecks:60n}
  await mustReject('TX07 single allocation exceeds capacity',()=>root.acceptanceAllocation.create({data:{...allocData,amountKopecks:101n}}),['FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION'])
  await root.$transaction(async tx=>{
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
    await tx.acceptanceAllocation.create({data:allocData})
  })
  assert(await root.acceptanceAllocation.count({where:{id:allocData.id}})===1,'role allocation committed')
  ok('TX08/TX10 valid allocation under restricted role committed')
  await mustReject('TX07 repeat allocation would exceed capacity',()=>root.acceptanceAllocation.create({data:{...allocData,id:runId+'-alloc-over',amountKopecks:60n}}),['FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION'])
  const obRace=runId+'-ob-race'
  await root.contractObligation.create({data:{id:obRace,contractId:c1,projectId:p1,code:'OB-RACE',amountKopecks:100n}})
  for (const isolationLevel of ['ReadCommitted','RepeatableRead']) {
    const suffix=isolationLevel
    const obId=obRace+'-'+suffix
    await root.contractObligation.create({data:{id:obId,contractId:c1,projectId:p1,code:'OB-RACE-'+suffix,amountKopecks:100n}})
    let release, ready, secondReady
    const gate=new Promise(r=>release=r), firstReady=new Promise(r=>ready=r), secondStarted=new Promise(r=>secondReady=r)
    let firstPid, secondPid
    const first=root.$transaction(async tx=>{
      firstPid=(await tx.$queryRawUnsafe('SELECT pg_backend_pid() AS pid'))[0].pid
      await tx.acceptanceAllocation.create({data:{id:obId+'-a',acceptanceActId:a1,obligationId:obId,amountKopecks:60n}})
      ready()
      await gate
    },{timeout:20000})
    await firstReady
    const second=root.$transaction(async tx=>{
      secondPid=(await tx.$queryRawUnsafe('SELECT pg_backend_pid() AS pid'))[0].pid
      await tx.$queryRawUnsafe('SELECT id FROM "ContractObligation" WHERE id=$1',obId)
      secondReady()
      await tx.acceptanceAllocation.create({data:{id:obId+'-b',acceptanceActId:a1,obligationId:obId,amountKopecks:60n}})
    },{isolationLevel,timeout:20000}).then(()=>({ok:true}),e=>({ok:false,error:errText(e)}))
    let blocked=false
    try {
      await secondStarted
      for(let i=0;i<60;i++){
        const rows=await root.$queryRawUnsafe('SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked',firstPid,secondPid)
        if(rows[0].blocked){blocked=true;break}
        await new Promise(r=>setTimeout(r,100))
      }
    } finally {release()}
    await first
    const outcome=await second
    assert(blocked && !outcome.ok,'actual lock wait and rejection '+JSON.stringify(outcome))
    assert(/FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION|40001|P2034|serialize/i.test(outcome.error),'expected capacity or serialization error '+outcome.error)
    const total=await root.acceptanceAllocation.aggregate({where:{obligationId:obId},_sum:{amountKopecks:true}})
    assert(total._sum.amountKopecks===60n,'capacity preserved')
    ok('TX07/TX09 same-act concurrent capacity '+suffix,outcome.error)
  }
  console.log('B1_LIMITATION distinct-act allocation concurrency deferred to B2; same-act lock path tested only')

  // Replay query uses stored result and remains POSTED after all failed attempts.
  const replay = await prisma.financialCommand.findUnique({ where: { idempotencyKey: cmd1 } })
  assert(replay.status === 'POSTED' && replay.resultJson.revenueIds.length === 2, 'stored replay result intact')
  ok('stored command result intact after failed probes', JSON.stringify({ status: replay.status, resultKeys: Object.keys(replay.resultJson) }))

  // Basic aggregate invariant for seeded fixture: WIP/COGS signed sum per location.
  const agg = await prisma.$queryRawUnsafe(`SELECT location::text, sum("amountKopecks")::text s FROM "CostRecognition" WHERE "projectId"=$1 GROUP BY location ORDER BY location`, p1)
  ok('signed ledger aggregate readable', JSON.stringify(agg))

  const summary = { runId, passed, failed: results.filter((r) => r.status === 'FAIL').length, results }
  console.log('B1_DB_VERIFY_RESULT ' + JSON.stringify(summary))
  if (summary.failed) process.exitCode = 1
} catch (e) {
  console.error('B1_DB_VERIFY_ERROR ' + (e?.stack || e))
  process.exitCode = 1
} finally {
  await root.$disconnect()
}
