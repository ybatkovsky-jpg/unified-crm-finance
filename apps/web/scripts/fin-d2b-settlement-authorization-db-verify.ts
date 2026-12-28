/** Real PostgreSQL verification of the FIN-D.2B authorization-only DB contract. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient, Prisma, type ClaimLineKind } from '@prisma/client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const run = randomUUID()
const date = new Date('2026-12-27T06:00:00Z')
type Line = { id: string; kind: ClaimLineKind; amount: bigint; binding: Record<string, string> }
type Case = { id: string; lines: Line[] }

async function actor(code: string, label: string, isActive = true) {
  const role = await db.role.upsert({ where: { code }, update: {}, create: { id: randomUUID(), code, name: code, updatedAt: date } })
  const user = await db.user.create({ data: { id: randomUUID(), email: `${run}-${label}@invalid`, name: label, passwordHash: 'no-login', isActive, updatedAt: date } })
  await db.userRole.create({ data: { userId: user.id, roleId: role.id } })
  return user.id
}

async function approvedCase(projectId: string, manager: string, director: string, proposals?: Omit<Line, 'id'>[]): Promise<Case> {
  const id = randomUUID()
  const lines: Line[] = (proposals ?? [
    { kind: 'ADDITIONAL_MATERIAL', amount: 12500n, binding: { sourceMode: 'CLAIM_COST' } },
    { kind: 'ADDITIONAL_PRODUCTION', amount: 3700n, binding: {} },
  ]).map(l => ({ id: randomUUID(), ...l }))
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId } })
  await db.$transaction(async tx => {
    await tx.$executeRaw`INSERT INTO "ClaimCase" (id,number,"projectId","contactId","caseType","reasonCode",description,"discoveredAt","businessDate","createdBy","updatedAt")
      VALUES(${id},${id},${projectId},${project.contactId},'NON_WARRANTY','TEST','D2B authorization fixture','2026-12-20','2026-12-20',${manager},now())`
    for (const l of lines) await tx.$executeRaw`INSERT INTO "ClaimLine" (id,"claimId","lineKind","amountKopecks",description,"updatedAt")
      VALUES(${l.id},${id},${l.kind}::"ClaimLineKind",${l.amount},'Fixture line',now())`
    await tx.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","claimVersion","eventType","toStatus","actorId") VALUES(${randomUUID()},${id},1,'CREATED','DRAFT',${manager})`
  })
  await db.$transaction(async tx => {
    await tx.$executeRaw`UPDATE "ClaimCase" SET "operationStatus"='SUBMITTED',version=2,"updatedAt"=now() WHERE id=${id}`
    await tx.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","claimVersion","eventType","fromStatus","toStatus","actorId") VALUES(${randomUUID()},${id},2,'SUBMITTED','DRAFT','SUBMITTED',${manager})`
  })
  await db.$transaction(async tx => {
    await tx.$executeRaw`UPDATE "ClaimCase" SET "operationStatus"='APPROVED',version=3,"approvedBy"=${director},"approvedAt"=now(),"updatedAt"=now() WHERE id=${id}`
    await tx.$executeRaw`UPDATE "ClaimLine" SET status='APPROVED',"updatedAt"=now() WHERE "claimId"=${id} AND "lineKind" IN ('ADDITIONAL_MATERIAL','ADDITIONAL_PRODUCTION','ADDITIONAL_DELIVERY','ADDITIONAL_INSTALLATION')`
    await tx.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","claimVersion","eventType","fromStatus","toStatus","actorId") VALUES(${randomUUID()},${id},3,'APPROVED','SUBMITTED','APPROVED',${director})`
  })
  return { id, lines }
}

async function submit(c: Case, creator: string, lines = c.lines, claimVersion = 3, binding?: string, overrideHash?: string) {
  const id = randomUUID()
  await db.$transaction(async tx => {
    const request = lines.map(l => ({ claimLineId: l.id, binding: binding === undefined ? l.binding : JSON.parse(binding) }))
    const [fingerprint] = await tx.$queryRaw<{ hash: string }[]>`SELECT public.crm_claim_settlement_request_hash(${c.id},${claimVersion}::integer,${JSON.stringify(request)}::jsonb) AS hash`
    await tx.$executeRaw`INSERT INTO "ClaimSettlement" (id,"claimId","claimVersion","idempotencyKey","requestHash","createdBy","updatedAt")
      VALUES(${id},${c.id},${claimVersion},${id},${overrideHash ?? fingerprint.hash},${creator},now())`
    for (const l of lines) await tx.$executeRaw`INSERT INTO "ClaimSettlementLine" (id,"settlementId","claimLineId","lineKind","amountKopecks",binding)
      VALUES(${randomUUID()},${id},${l.id},${l.kind}::"ClaimLineKind",${l.amount},${binding ?? JSON.stringify(l.binding)}::jsonb)`
  })
  return id
}

async function approve(id: string, actorId: string) {
  return db.$executeRaw`UPDATE "ClaimSettlement" SET status='APPROVED',version=2,"approvedBy"=${actorId},"approvedAt"=now(),"updatedAt"=now() WHERE id=${id}`
}

async function voidProposal(id: string, actorId: string) {
  return db.$executeRaw`UPDATE "ClaimSettlement" SET status='VOIDED',version=3,"voidedBy"=${actorId},"voidedAt"=now(),"voidReason"='Invalidated source',"updatedAt"=now() WHERE id=${id}`
}

async function rejectProposal(id: string, actorId: string) {
  return db.$executeRaw`UPDATE "ClaimSettlement" SET status='REJECTED',version=2,"rejectedBy"=${actorId},"rejectedAt"=now(),reason='Needs correction',"updatedAt"=now() WHERE id=${id}`
}

async function revenueFixture(manager: string) {
  const contact = await db.contact.create({ data: { id: randomUUID(), type: 'company', companyName: 'D2B original customer', updatedAt: date } })
  const contract = await db.contract.create({ data: { id: randomUUID(), number: `${run}-contract`, contactId: contact.id, title: 'D2B original contract', amount: '100.00', status: 'signed', signedAt: date, updatedAt: date } })
  const project = await db.project.create({ data: { id: randomUUID(), externalNumber: `${run}-revenue`, name: 'D2B original project', contractId: contract.id, contactId: contact.id, contractAmount: '100.00', managerId: manager, updatedAt: date } })
  const act = await db.acceptanceAct.create({ data: { id: randomUUID(), number: 1, projectId: project.id, updatedAt: date } })
  const obligation = await db.contractObligation.create({ data: { id: randomUUID(), contractId: contract.id, projectId: project.id, code: 'D2B-ORIGINAL', amountKopecks: 10000n } })
  const allocation = await db.acceptanceAllocation.create({ data: { id: randomUUID(), acceptanceActId: act.id, obligationId: obligation.id, amountKopecks: 10000n } })
  const commandKey = randomUUID(), revenueId = randomUUID()
  await db.$transaction(async tx => {
    await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'RECOGNIZE_REVENUE', actorId: manager, scopeKind: 'PROJECT', scopeId: act.id, projectId: project.id, requestHash: 'fixture' } })
    await tx.revenueRecognition.create({ data: { id: revenueId, projectId: project.id, acceptanceActId: act.id, allocationId: allocation.id, amountKopecks: 10000n, entryType: 'ORIGINAL', businessDate: date, periodKey: '2026-12', occurredAt: date, commandKey, entryKey: `${commandKey}:${allocation.id}` } })
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', resultKind: 'REVENUE_RECOGNITION', resultId: revenueId, resultJson: { revenueIds: [revenueId] }, completedAt: date } })
    await tx.acceptanceAct.update({ where: { id: act.id }, data: { status: 'signed', signedAt: date, updatedAt: date } })
  })
  return { project, revenueId }
}

async function cancel(tx: Prisma.TransactionClient, c: Case, director: string) {
  await tx.$executeRaw`UPDATE "ClaimCase" SET "operationStatus"='CANCELLED',"settlementStatus"='NOT_REQUIRED',"cancelReason"='cancelled',version=4,"updatedAt"=now() WHERE id=${c.id}`
  await tx.$executeRaw`UPDATE "ClaimLine" SET status='CANCELLED',"updatedAt"=now() WHERE "claimId"=${c.id}`
  await tx.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","claimVersion","eventType","fromStatus","toStatus","actorId",reason)
    VALUES(${randomUUID()},${c.id},4,'CANCELLED','APPROVED','CANCELLED',${director},'cancelled')`
}

async function ledgerCounts() {
  return db.$queryRaw`SELECT (SELECT count(*) FROM "FinancialCommand")::text AS commands,
    (SELECT count(*) FROM "RevenueRecognition")::text AS revenue,
    (SELECT count(*) FROM "CostRecognition")::text AS costs,
    (SELECT count(*) FROM "CostEvent")::text AS events,
    (SELECT count(*) FROM "FinanceCashDocument")::text AS cash,
    (SELECT count(*) FROM "InventoryValuationLedger")::text AS inventory`
}

async function main() {
  const manager = await actor('manager_designer', 'manager')
  const outsider = await actor('manager_designer', 'outsider')
  const accountant = await actor('accountant', 'accountant')
  const director = await actor('director', 'director')
  const otherDirector = await actor('director', 'director-other')
  const admin = await actor('admin', 'admin')
  const inactiveDirector = await actor('director', 'inactive-director', false)
  const project = await db.project.create({ data: { id: randomUUID(), name: 'D2B DB verification', externalNumber: run, managerId: manager, updatedAt: date } })
  const revenue = await revenueFixture(manager)
  const originalLedger = await ledgerCounts()
  const c = await approvedCase(project.id, manager, director)
  const original = await db.claimCase.findUniqueOrThrow({ where: { id: c.id }, include: { Lines: { orderBy: { id: 'asc' } }, Events: { orderBy: { claimVersion: 'asc' } } } })
  assert(original.Lines.every(l => l.status === 'APPROVED'))
  await assert.rejects(submit(c, outsider), /CLAIM_SETTLEMENT_CREATOR_FORBIDDEN/)
  await assert.rejects(submit(c, inactiveDirector), /CLAIM_SETTLEMENT_CREATOR_FORBIDDEN/)
  await assert.rejects(submit(c, manager, c.lines, 2), /CLAIM_SETTLEMENT_SUBMISSION_INVALID/)
  await assert.rejects(submit(c, manager, [c.lines[0]]), /CLAIM_SETTLEMENT_SNAPSHOT_INCOMPLETE/)
  await assert.rejects(submit(c, manager, [{ ...c.lines[0], amount: 99n }, c.lines[1]]), /CLAIM_SETTLEMENT_LINE_MISMATCH/)
  await assert.rejects(submit(c, manager, c.lines, 3, '[]'), /check constraint/i)
  await assert.rejects(submit(c, manager, c.lines, 3, '{}'), /CLAIM_SETTLEMENT_BINDING_INVALID/)
  await assert.rejects(submit(c, manager, c.lines, 3, undefined, 'f'.repeat(64)), /CLAIM_SETTLEMENT_REQUEST_HASH_MISMATCH/)
  const foreign = await approvedCase(project.id, manager, director)
  await assert.rejects(submit(c, manager, [foreign.lines[0], c.lines[1]]), /CLAIM_SETTLEMENT_LINE_MISMATCH/)
  const id = await submit(c, accountant)
  await assert.rejects(db.$transaction(tx => cancel(tx, c, director)), /CLAIM_SETTLEMENT_LIVE_CANCEL_FORBIDDEN/)
  await assert.rejects(db.$executeRaw`UPDATE "Project" SET "deletedAt"=now() WHERE id=${project.id}`, /CLAIM_SETTLEMENT_LIVE_PROJECT_DELETE_FORBIDDEN/)
  await assert.rejects(submit(c, manager), /23505|unique constraint|duplicate key/i)
  await assert.rejects(db.$executeRaw`INSERT INTO "ClaimSettlementLine" (id,"settlementId","claimLineId","lineKind","amountKopecks",binding)
    VALUES(${randomUUID()},${id},${c.lines[0].id},'ADDITIONAL_MATERIAL',12500,'{}')`, /CLAIM_SETTLEMENT_SNAPSHOT_IMMUTABLE/)
  await assert.rejects(db.$executeRaw`UPDATE "ClaimSettlementLine" SET binding='{"amount":1}' WHERE "settlementId"=${id}`, /append-only/)
  await assert.rejects(db.$executeRaw`DELETE FROM "ClaimSettlementLine" WHERE "settlementId"=${id}`, /append-only/)
  await assert.rejects(db.$executeRaw`DELETE FROM "ClaimSettlement" WHERE id=${id}`, /append-only/)
  await assert.rejects(db.$executeRaw`TRUNCATE "ClaimSettlementLine"`, /append-only|cannot truncate a table referenced/)
  await assert.rejects(db.$executeRaw`TRUNCATE "ClaimSettlementLine" CASCADE`, /append-only/)
  await assert.rejects(approve(id, admin), /CLAIM_SETTLEMENT_INDEPENDENT_DIRECTOR_REQUIRED/)
  await assert.rejects(approve(id, inactiveDirector), /CLAIM_SETTLEMENT_INDEPENDENT_DIRECTOR_REQUIRED/)
  await assert.rejects(db.$executeRaw`UPDATE "ClaimSettlement" SET status='APPROVED',version=2,"approvedBy"=${director},"updatedAt"=now() WHERE id=${id}`, /check constraint/i)
  await assert.rejects(db.$transaction(tx => tx.$executeRaw`UPDATE "ClaimSettlement" SET status='APPROVED',version=2,"approvedBy"=${director},"approvedAt"=now(),"updatedAt"=now() WHERE id=${id}`,
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }), /financial mutations require READ COMMITTED/)
  await approve(id, director)
  const result = await db.$queryRaw<{ status: string; version: number }[]>`SELECT status::text,version FROM "ClaimSettlement" WHERE id=${id}`
  assert.deepEqual(result, [{ status: 'APPROVED', version: 2 }])
  await assert.rejects(approve(id, otherDirector), /CLAIM_SETTLEMENT_REVIEW_TRANSITION_INVALID/)
  await assert.rejects(db.$transaction(tx => cancel(tx, c, director)), /CLAIM_SETTLEMENT_LIVE_CANCEL_FORBIDDEN/)
  assert.deepEqual(await db.claimCase.findUniqueOrThrow({ where: { id: c.id }, include: { Lines: { orderBy: { id: 'asc' } }, Events: { orderBy: { claimVersion: 'asc' } } } }), original)

  const self = await submit(foreign, director)
  await assert.rejects(approve(self, director), /CLAIM_SETTLEMENT_INDEPENDENT_DIRECTOR_REQUIRED/)
  await assert.rejects(db.$executeRaw`UPDATE "ClaimSettlement" SET status='REJECTED',version=2,"rejectedBy"=${otherDirector},"rejectedAt"=now(),"updatedAt"=now() WHERE id=${self}`, /check constraint/i)
  await rejectProposal(self, otherDirector)
  const replacement = await submit(foreign, manager)
  await assert.rejects(db.$transaction(tx => cancel(tx, foreign, director)), /CLAIM_SETTLEMENT_LIVE_CANCEL_FORBIDDEN/)
  await rejectProposal(replacement, director)
  await db.$transaction(tx => cancel(tx, foreign, director))
  await assert.rejects(submit(foreign, manager), /CLAIM_SETTLEMENT_CASE_INELIGIBLE/)
  await assert.rejects(voidProposal(id, accountant), /CLAIM_SETTLEMENT_INDEPENDENT_DIRECTOR_REQUIRED/)
  const priorApproval = await db.$queryRaw`SELECT "approvedBy","approvedAt",reason FROM "ClaimSettlement" WHERE id=${id}`
  await voidProposal(id, otherDirector)
  assert.deepEqual(await db.$queryRaw`SELECT "approvedBy","approvedAt",reason FROM "ClaimSettlement" WHERE id=${id}`, priorApproval)
  const again = await submit(c, manager)
  await rejectProposal(again, director)
  await db.$transaction(tx => cancel(tx, c, director))

  const validSource = { kind: 'REVENUE_CORRECTION' as const, amount: 6000n, binding: { originalRevenueRecognitionId: revenue.revenueId } }
  const wrongProject = await approvedCase(project.id, manager, director, [validSource])
  await assert.rejects(submit(wrongProject, accountant), /CLAIM_SETTLEMENT_REVENUE_SOURCE_INVALID/)
  const wrongSource = await approvedCase(revenue.project.id, manager, director, [{ ...validSource, binding: { originalRevenueRecognitionId: 'missing' } }])
  await assert.rejects(submit(wrongSource, accountant), /CLAIM_SETTLEMENT_REVENUE_SOURCE_INVALID/)
  const aggregate = await approvedCase(revenue.project.id, manager, director, [validSource, validSource])
  await assert.rejects(submit(aggregate, accountant), /CLAIM_SETTLEMENT_SOURCE_AGGREGATE_EXCEEDED|CLAIM_CORRECTION_PROPOSAL_LIMIT_EXCEEDED/)
  const financial = await approvedCase(revenue.project.id, manager, director, [validSource])
  assert.equal((await db.claimLine.findUniqueOrThrow({ where: { id: financial.lines[0].id } })).status, 'DRAFT')
  const financialProposal = await submit(financial, accountant)
  await approve(financialProposal, director)
  assert.equal((await db.claimLine.findUniqueOrThrow({ where: { id: financial.lines[0].id } })).status, 'DRAFT')

  // A stale RR snapshot started before proposal creation cannot cancel after approval
  // by missing the committed proposal row in its own snapshot.
  const raced = await approvedCase(project.id, manager, director)
  let release!: () => void
  let ready!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { ready = resolve })
  const staleCancellation = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "ClaimCase" WHERE id=${raced.id}`
    ready()
    await wait
    await cancel(tx, raced, director)
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 })
  const cancellationDenied = assert.rejects(staleCancellation, /serialize|write conflict|P2034/i)
  await started
  try { await approve(await submit(raced, manager), director) } finally { release() }
  await cancellationDenied
  assert.equal((await db.claimCase.findUniqueOrThrow({ where: { id: raced.id } })).operationStatus, 'APPROVED')
  const deleteProject = await db.project.create({ data: { id: randomUUID(), name: 'D2B delete race', externalNumber: `${run}-delete`, managerId: manager, updatedAt: date } })
  let releaseDelete!: () => void
  let readyDelete!: () => void
  const waitDelete = new Promise<void>(resolve => { releaseDelete = resolve })
  const startedDelete = new Promise<void>(resolve => { readyDelete = resolve })
  const staleDelete = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${deleteProject.id}`
    readyDelete()
    await waitDelete
    await tx.$executeRaw`UPDATE "Project" SET "deletedAt"=now() WHERE id=${deleteProject.id}`
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 })
  const deletionDenied = assert.rejects(staleDelete, /serialize|write conflict|P2034|financial mutations require READ COMMITTED/i)
  await startedDelete
  try { await submit(await approvedCase(deleteProject.id, manager, director), manager) } finally { releaseDelete() }
  await deletionDenied
  assert.equal((await db.project.findUniqueOrThrow({ where: { id: deleteProject.id } })).deletedAt, null)
  assert.deepEqual(await ledgerCounts(), originalLedger)
  console.log('D2B_AUTHORIZATION_DB_PASS: full line snapshots, bound request hash, exact source and aggregate checks, project RBAC, independent director, void and preserved metadata, cancellation/deletion races under repeatable read, zero ledger effects')
}

async function legacy() {
  // Run on a clone of the existing 134→136 legacy operational approval fixture.
  const c = await db.claimCase.findUniqueOrThrow({ where: { id: 'legacy-financial-approval' }, include: { Lines: { orderBy: { id: 'asc' } }, Events: { orderBy: { claimVersion: 'asc' } } } })
  assert.equal(c.operationStatus, 'APPROVED')
  assert.equal(c.settlementStatus, 'PENDING')
  assert.equal(c.Lines[0].lineKind, 'CLIENT_COMPENSATION')
  assert.equal(c.Lines[0].status, 'APPROVED')
  const proposal = { id: c.id, lines: c.Lines.map(l => ({ id: l.id, kind: l.lineKind, amount: l.amountKopecks, binding: { approvalRequestId: 'missing-legacy-approval' } })) }
  const creator = await actor('accountant', 'legacy-accountant')
  await assert.rejects(submit(proposal, creator, proposal.lines, c.version), /CLAIM_SETTLEMENT_REFUND_APPROVAL_INVALID/)
  assert.deepEqual(await db.claimCase.findUniqueOrThrow({ where: { id: c.id }, include: { Lines: { orderBy: { id: 'asc' } }, Events: { orderBy: { claimVersion: 'asc' } } } }), c)
  console.log('D2B_LEGACY_AUTHORIZATION_PASS: historical APPROVED financial line cannot bypass separate valid FIN-C approval binding; original data and PENDING preserved')
}

const verify = process.argv.includes('--legacy') ? legacy : main
verify().catch(error => { console.error(error instanceof Error ? error.message : 'verification failed'); process.exitCode = 1 }).finally(() => db.$disconnect())
