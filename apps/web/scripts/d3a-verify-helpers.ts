/** Shared real-PostgreSQL fixtures/helpers for FIN-D.3A verification scripts (isolated DB only). */
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { PrismaClient, Prisma, ClaimLineKind } from '@prisma/client'
import type { SessionUser } from '@/lib/auth/session'
import type { RoleCode } from '@/lib/auth/roles'
import {
  canonicalClaimExecutionOperation,
  claimExecutionOperationHash,
  type ClaimExecutionGrant,
  type ClaimExecutionOperation,
} from '@/lib/finance/claim-execution-grant-contract'
import { receiptOperationHash, type ReceiptOperation } from '@/lib/finance/receipt-grant-contract'

export type Db = PrismaClient | Prisma.TransactionClient

export function vladivostokDate(instant = new Date()) {
  const local = new Date(instant.getTime() + 10 * 60 * 60 * 1000)
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}-${String(local.getUTCDate()).padStart(2, '0')}`
}

export async function createD3AEnv(db: PrismaClient) {
  const run = randomUUID().slice(0, 8)
  const keyVersion = `d3a-${run}`
  const keyMaterial = randomBytes(32)
  // The keyring allows one ACTIVE HMAC key; retire any key from an earlier isolated fixture.
  await db.$executeRawUnsafe(`UPDATE crm_finance_guard.auth_keyver SET status='RETIRING', retire_at=COALESCE(retire_at, now())
    WHERE status='ACTIVE'`)
  await db.$executeRawUnsafe(`INSERT INTO crm_finance_guard.auth_keyver
    (version, material, status, valid_from, valid_until)
    VALUES ('${keyVersion}', decode('${keyMaterial.toString('hex')}','hex'), 'ACTIVE', now() - interval '1 hour', now() + interval '6 hours')`)

  const roleCache = new Map<string, string>()
  async function roleId(code: string) {
    const cached = roleCache.get(code)
    if (cached) return cached
    const role = await db.role.upsert({ where: { code }, update: {}, create: { id: randomUUID(), code, name: code, updatedAt: new Date() } })
    roleCache.set(code, role.id)
    return role.id
  }
  const users: Record<string, SessionUser> = {}
  const userIds: Record<string, string> = {}
  async function makeUser(name: string, roles: RoleCode[]) {
    const id = randomUUID()
    const email = `d3a-${run}-${name}@invalid`
    const user = await db.user.create({ data: { id, email, name, passwordHash: 'no-login-d3a-verify', updatedAt: new Date() } })
    for (const code of roles) await db.userRole.create({ data: { userId: id, roleId: await roleId(code) } })
    users[name] = { id, email, name, roleCodes: roles, isActive: true }
    userIds[name] = id
  }
  await makeUser('manager', ['manager_designer'])
  await makeUser('director', ['director'])
  await makeUser('accountant', ['accountant'])
  await makeUser('accountant2', ['accountant'])
  await makeUser('admin', ['admin'])
  await makeUser('directorAccountant', ['director', 'accountant'])

  const sessions: Record<string, { token: string; id: string; digest: string }> = {}
  async function makeSession(name: string) {
    const token = randomBytes(32).toString('hex')
    const digest = createHash('sha256').update(token, 'utf8').digest('hex')
    const id = randomUUID()
    await db.refreshToken.create({ data: { id, token: digest, userId: userIds[name], expiresAt: new Date(Date.now() + 6 * 3600_000) } })
    sessions[name] = { token, id, digest }
  }
  for (const name of Object.keys(users)) await makeSession(name)

  async function signGrant(input: {
    actorName: string; aud: string; operationHash: string; ttlSeconds?: number; jti?: string
  }): Promise<{ grant: ClaimExecutionGrant; jti: string; iat: number; exp: number; expEpoch?: number }> {
    const actorId = userIds[input.actorName]
    const session = sessions[input.actorName]
    assert(actorId && session, `unknown actor/session ${input.actorName}`)
    const now = Math.floor(Date.now() / 1000)
    const exp = now + (input.ttlSeconds ?? 25)
    const jti = input.jti ?? randomUUID()
    const payload = {
      iss: 'crm-auth-broker', aud: input.aud, jti, sub: actorId, sidHash: session.digest,
      operationHash: input.operationHash, iat: now, nbf: now, exp, keyVersion,
    }
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
    const grant = {
      payload: bytes.toString('base64url'),
      mac: createHmac('sha256', keyMaterial).update(bytes).digest('base64url'),
    }
    const registerFunction = input.aud === 'finance_receipt_rpc' ? 'register_grant' : 'register_claim_execution_grant'
    await db.$queryRawUnsafe(`SELECT crm_finance_guard.${registerFunction}($1::text, $2::text)`, grant.payload, grant.mac)
    return { grant, jti, iat: now, exp }
  }

  function claimGrantSource(actorName: string) {
    let last: { grant: ClaimExecutionGrant; jti: string; operation: ClaimExecutionOperation; canonical: string } | null = null
    const source = async (operation: ClaimExecutionOperation) => {
      const canonical = canonicalClaimExecutionOperation(operation)
      const signed = await signGrant({ actorName, aud: 'claim_settlement_execute_rpc', operationHash: claimExecutionOperationHash(operation) })
      last = { ...signed, operation, canonical }
      return signed.grant
    }
    return { source, last: () => last }
  }

  return { db, run, keyVersion, keyMaterial, users, userIds, sessions, signGrant, claimGrantSource, makeSession }
}

export type D3AEnv = Awaited<ReturnType<typeof createD3AEnv>>

export async function makeReceiptGrant(env: D3AEnv, actorName = 'accountant') {
  const operation: ReceiptOperation = {
    endpoint: 'project-payment.record', projectId: 'd3a-forged-receipt-project', commandKey: 'd3a-forged-receipt-key-0001',
    details: { stageId: 'stage-1', amountKopecks: '100', paymentMethod: null, transactionDate: null, description: null, idempotencyKeyProvided: true },
  }
  return env.signGrant({ actorName, aud: 'finance_receipt_rpc', operationHash: receiptOperationHash(operation) })
}

export type ProjectFixture = Awaited<ReturnType<typeof makeProjectFixture>>

export async function makeProjectFixture(db: PrismaClient, env: { run: string; userIds: Record<string, string> }, opts: { revenueKopecks?: bigint; costKopecks?: bigint; projectStatus?: string } = {}) {
  const revenueKopecks = opts.revenueKopecks ?? 50_000_000n
  const costKopecks = opts.costKopecks ?? 24_000_000n
  const businessDate = vladivostokDate()
  const periodKey = businessDate.slice(0, 7)
  const date = new Date(`${businessDate}T00:00:00.000Z`)
  const now = new Date()
  const contact = await db.contact.create({ data: { id: randomUUID(), type: 'company', companyName: `D3A customer ${env.run}`, updatedAt: now } })
  const contract = await db.contract.create({ data: { id: randomUUID(), number: `D3A-${env.run}-${randomUUID().slice(0, 6)}`, contactId: contact.id, title: 'D3A contract', amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  const project = await db.project.create({ data: {
    id: randomUUID(), externalNumber: `D3A-${env.run}-${randomUUID().slice(0, 6)}`, name: 'D3A project',
    contractId: contract.id, contactId: contact.id, contractAmount: '500000.00',
    managerId: env.userIds.manager, status: opts.projectStatus ?? 'active', updatedAt: now,
  } })
  const act = await db.acceptanceAct.create({ data: { id: randomUUID(), projectId: project.id, number: 1, status: 'signed', signedAt: now, signedById: env.userIds.manager, updatedAt: now } })
  const obligation = await db.contractObligation.create({ data: { id: randomUUID(), contractId: contract.id, projectId: project.id, code: `D3A-${env.run}-${randomUUID().slice(0, 6)}`, amountKopecks: revenueKopecks } })
  const allocation = await db.acceptanceAllocation.create({ data: { id: randomUUID(), acceptanceActId: act.id, obligationId: obligation.id, amountKopecks: revenueKopecks } })
  const revenueCommand = `d3a-orig-revenue-${env.run}-${randomUUID().slice(0, 6)}`
  const costCommand = `d3a-orig-cost-${env.run}-${randomUUID().slice(0, 6)}`
  const originalRevenueId = randomUUID()
  const costEventId = randomUUID()
  const costRecognitionId = randomUUID()
  await db.$transaction(async tx => {
    await tx.financialCommand.create({ data: { idempotencyKey: revenueCommand, commandType: 'RECOGNIZE_REVENUE', actorId: env.userIds.manager, scopeKind: 'PROJECT', scopeId: act.id, projectId: project.id, requestHash: 'd3a-fixture' } })
    await tx.revenueRecognition.create({ data: {
      id: originalRevenueId, projectId: project.id, acceptanceActId: act.id, allocationId: allocation.id,
      recognitionGeneration: 1, amountKopecks: revenueKopecks, entryType: 'ORIGINAL',
      businessDate: date, periodKey, occurredAt: now, commandKey: revenueCommand, entryKey: `${revenueCommand}:orig`,
    } })
    await tx.financialCommand.update({ where: { idempotencyKey: revenueCommand }, data: {
      status: 'POSTED', completedAt: now, resultKind: 'REVENUE_RECOGNITION', resultId: originalRevenueId,
      resultJson: { revenueRecognitionIds: [originalRevenueId] },
    } })
    await tx.financialCommand.create({ data: { idempotencyKey: costCommand, commandType: 'RECORD_COST', actorId: env.userIds.manager, scopeKind: 'PROJECT', scopeId: act.id, projectId: project.id, requestHash: 'd3a-fixture' } })
    await tx.costEvent.create({ data: {
      id: costEventId, projectId: project.id, allocationId: allocation.id, costClass: 'MATERIALS',
      sourceType: 'OTHER_APPROVED', sourceId: `d3a-${env.run}-${costEventId}`, sourceRevision: 1,
      amountKopecks: costKopecks, entryType: 'ORIGINAL', occurredAt: now, businessDate: date, periodKey,
      commandKey: costCommand, entryKey: `${costCommand}:event`,
    } })
    await tx.costRecognition.create({ data: {
      id: costRecognitionId, costEventId, projectId: project.id, allocationId: allocation.id,
      costClass: 'MATERIALS', location: 'COGS', amountKopecks: costKopecks, entryType: 'ORIGINAL',
      businessDate: date, periodKey, commandKey: costCommand, entryKey: `${costCommand}:recognition`,
    } })
    await tx.financialCommand.update({ where: { idempotencyKey: costCommand }, data: {
      status: 'POSTED', completedAt: now, resultKind: 'COST_RECOGNITION', resultId: costRecognitionId,
      resultJson: { costEventId, costRecognitionIds: [costRecognitionId], location: 'COGS' },
    } })
  })
  return { contact, contract, project, act, obligation, allocation, originalRevenueId, originalCostEventId: costEventId, originalCostRecognitionId: costRecognitionId, revenueKopecks, costKopecks, businessDate, periodKey, date }
}

export type ClaimLineSpec = { kind?: ClaimLineKind; amountKopecks?: bigint; binding?: Record<string, string>; description?: string }

export async function makeClaimSettlement(db: PrismaClient, env: { run: string; userIds: Record<string, string> }, project: ProjectFixture, opts: { lines?: ClaimLineSpec[]; claimCreator?: string; settlementCreator?: string; settlementApprover?: string } = {}) {
  const businessDate = project.businessDate
  const date = new Date(`${businessDate}T00:00:00.000Z`)
  const now = new Date()
  const specs = (opts.lines ?? [{ kind: 'REVENUE_CORRECTION', amountKopecks: 10_000_000n, binding: { originalRevenueRecognitionId: project.originalRevenueId } }]).map(line => ({
    id: randomUUID(),
    kind: (line.kind ?? 'REVENUE_CORRECTION') as ClaimLineKind,
    amountKopecks: line.amountKopecks ?? 10_000_000n,
    binding: line.binding ?? { originalRevenueRecognitionId: project.originalRevenueId },
    description: line.description ?? 'D3A fixture line',
  }))
  const claimId = randomUUID()
  const creator = opts.claimCreator ?? env.userIds.manager
  const director = env.userIds.director
  const settlementApprover = opts.settlementApprover ?? env.userIds.director
  const settlementCreator = opts.settlementCreator ?? env.userIds.accountant
  await db.$transaction(async tx => {
    await tx.$executeRaw`INSERT INTO "ClaimCase" (id,number,"projectId","contactId","caseType","reasonCode",description,"discoveredAt","businessDate","createdBy","updatedAt")
      VALUES(${claimId},${claimId},${project.project.id},${project.contact.id},'NON_WARRANTY','D3A','D3A execution fixture',${date},${date},${creator},now())`
    for (const line of specs) await tx.$executeRaw`INSERT INTO "ClaimLine" (id,"claimId","lineKind","amountKopecks",description,"updatedAt")
      VALUES(${line.id},${claimId},${line.kind}::"ClaimLineKind",${line.amountKopecks},${line.description},now())`
    await tx.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","claimVersion","eventType","toStatus","actorId") VALUES (${randomUUID()},${claimId},1,'CREATED','DRAFT',${creator})`
  })
  await db.$transaction(async tx => {
    await tx.$executeRaw`UPDATE "ClaimCase" SET "operationStatus"='SUBMITTED',version=2,"updatedAt"=(now() AT TIME ZONE 'UTC') WHERE id=${claimId}`
    await tx.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","claimVersion","eventType","fromStatus","toStatus","actorId") VALUES (${randomUUID()},${claimId},2,'SUBMITTED','DRAFT','SUBMITTED',${creator})`
  })
  await db.$transaction(async tx => {
    await tx.$executeRaw`UPDATE "ClaimCase" SET "operationStatus"='APPROVED',version=3,"approvedBy"=${director},"approvedAt"=(now() AT TIME ZONE 'UTC'),"updatedAt"=(now() AT TIME ZONE 'UTC') WHERE id=${claimId}`
    await tx.$executeRaw`UPDATE "ClaimLine" SET status='APPROVED',"updatedAt"=(now() AT TIME ZONE 'UTC') WHERE "claimId"=${claimId} AND "lineKind" IN ('ADDITIONAL_MATERIAL','ADDITIONAL_PRODUCTION','ADDITIONAL_DELIVERY','ADDITIONAL_INSTALLATION')`
    await tx.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","claimVersion","eventType","fromStatus","toStatus","actorId") VALUES (${randomUUID()},${claimId},3,'APPROVED','SUBMITTED','APPROVED',${director})`
  })
  const settlementId = randomUUID()
  const request = specs.map(line => ({ claimLineId: line.id, binding: line.binding }))
  await db.$transaction(async tx => {
    const [fingerprint] = await tx.$queryRaw<Array<{ hash: string }>>`SELECT public.crm_claim_settlement_request_hash(${claimId}, 3::integer, ${JSON.stringify(request)}::jsonb) AS hash`
    await tx.$executeRaw`INSERT INTO "ClaimSettlement" (id,"claimId","claimVersion","idempotencyKey","requestHash","createdBy","createdAt","updatedAt")
      VALUES (${settlementId},${claimId},3,${settlementId},${fingerprint.hash},${settlementCreator},(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'))`
    for (const line of specs) await tx.$executeRaw`INSERT INTO "ClaimSettlementLine" (id,"settlementId","claimLineId","lineKind","amountKopecks",binding)
      VALUES (${randomUUID()},${settlementId},${line.id},${line.kind}::"ClaimLineKind",${line.amountKopecks},${JSON.stringify(line.binding)}::jsonb)`
  })
  await db.$executeRaw`UPDATE "ClaimSettlement" SET status='APPROVED',version=2,"approvedBy"=${settlementApprover},"approvedAt"=(now() AT TIME ZONE 'UTC'),"updatedAt"=(now() AT TIME ZONE 'UTC') WHERE id=${settlementId}`
  const claim = await db.claimCase.findUniqueOrThrow({ where: { id: claimId }, include: { Lines: { orderBy: { id: 'asc' } } } })
  // Only pre-D.3A columns: this helper is also used to seed a filled DB at migration 140.
  const settlement = await db.claimSettlement.findUniqueOrThrow({ where: { id: settlementId }, select: {
    id: true, claimId: true, status: true, version: true, requestHash: true,
  } })
  return { claim, settlement, claimId, settlementId, lineSpecs: specs }
}

export async function makeFixture(db: PrismaClient, env: D3AEnv, opts: {
  revenueKopecks?: bigint; costKopecks?: bigint; lines?: ClaimLineSpec[]; projectStatus?: string; claimCreator?: string
} = {}) {
  const project = await makeProjectFixture(db, env, { revenueKopecks: opts.revenueKopecks, costKopecks: opts.costKopecks, projectStatus: opts.projectStatus })
  const claim = await makeClaimSettlement(db, env, project, { lines: opts.lines, claimCreator: opts.claimCreator })
  return { ...project, claimId: claim.claimId, settlementId: claim.settlementId, lineSpecs: claim.lineSpecs, claimCase: claim.claim, settlementRow: claim.settlement }
}

export async function financeCounts(db: Db) {
  const [row] = await db.$queryRaw<Array<Record<string, string>>>`
    SELECT
      (SELECT count(*) FROM "FinancialCommand")::text AS commands,
      (SELECT count(*) FROM "RevenueRecognition")::text AS revenue,
      (SELECT count(*) FROM "CostRecognition")::text AS cost_recognitions,
      (SELECT count(*) FROM "CostEvent")::text AS cost_events,
      (SELECT count(*) FROM "ClaimFinancialEffect")::text AS effects,
      (SELECT count(*) FROM "ClaimEvent")::text AS claim_events,
      (SELECT count(*) FROM "AuditLog")::text AS audit,
      (SELECT count(*) FROM "FinanceOutbox")::text AS outbox,
      (SELECT count(*) FROM crm_finance_guard.claim_settlement_authority)::text AS authorities,
      (SELECT count(*) FROM crm_finance_guard.operation_grant WHERE consumed_at IS NOT NULL)::text AS consumed_grants`
  return row
}

export async function claimExecutionState(db: Db, claimId: string, settlementId: string) {
  const settlementLineIds = (await db.claimSettlementLine.findMany({ where: { settlementId }, select: { id: true } })).map(row => row.id)
  const [claim, settlement, effects, corrections, command, event, audit, outbox, authority] = await Promise.all([
    db.claimCase.findUniqueOrThrow({ where: { id: claimId }, include: { Lines: { orderBy: { id: 'asc' } } } }),
    db.claimSettlement.findUniqueOrThrow({ where: { id: settlementId } }),
    db.claimFinancialEffect.findMany({ where: { settlementId }, orderBy: { id: 'asc' } }),
    db.revenueRecognition.findMany({ where: { claimSettlementLineId: { in: settlementLineIds } }, orderBy: { id: 'asc' } }),
    db.financialCommand.findMany({ orderBy: { idempotencyKey: 'asc' } }),
    db.claimEvent.findMany({ where: { claimId }, orderBy: [{ claimVersion: 'asc' }, { id: 'asc' }] }),
    db.auditLog.findMany({ where: { entityType: 'claim_settlement', entityId: settlementId }, orderBy: { id: 'asc' } }),
    db.financeOutbox.findMany({ where: { dedupeKey: `claim-settlement-executed:${settlementId}` }, orderBy: { id: 'asc' } }),
    db.$queryRaw<Array<Record<string, unknown>>>`SELECT settlement_id, command_key, actor_id, snapshot_hash, expected_version, business_date::text, request_hash, created_txid FROM crm_finance_guard.claim_settlement_authority WHERE settlement_id=${settlementId}`,
  ])
  return { claim, settlement, effects, corrections, command, event, audit, outbox, authority }
}

export function sessionUser(env: D3AEnv, name: string): SessionUser {
  const user = env.users[name]
  assert(user, `unknown actor ${name}`)
  return user
}

export async function executeClaim(
  env: D3AEnv, fixture: { claimId: string; settlementId: string },
  opts: { actorName?: string; key?: string; expectedVersion?: number; businessDate?: string; grant?: ClaimExecutionGrant; capture?: boolean } = {},
) {
  const { claimSettlementExecution } = await import('@/lib/db/claim-settlement-execution')
  const actorName = opts.actorName ?? 'accountant'
  const source = env.claimGrantSource(actorName)
  const key = opts.key ?? `d3a-exec-${randomUUID().replaceAll('-', '').slice(0, 24)}`
  const result = await claimSettlementExecution.execute(
    fixture.claimId, fixture.settlementId, key,
    { expectedVersion: opts.expectedVersion ?? 2, ...(opts.businessDate ? { businessDate: opts.businessDate } : {}) },
    sessionUser(env, actorName),
    opts.grant ? { grantSource: async () => opts.grant! } : { grantSource: source.source },
  )
  return { ...result, key, lastGrant: source.last() }
}

export async function expectReject(promise: Promise<unknown>, pattern: RegExp, label?: string) {
  let error: unknown
  try { await promise } catch (caught) { error = caught }
  assert(error, `expected rejection${label ? ': ' + label : ''}`)
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  assert(pattern.test(message), `unexpected rejection${label ? ' (' + label + ')' : ''}: ${message}`)
  return message
}

export function decodeGrantJti(grant: ClaimExecutionGrant) {
  return JSON.parse(Buffer.from(grant.payload, 'base64url').toString('utf8')).jti as string
}

export async function consumedAt(db: Db, jti: string) {
  const rows = await db.$queryRaw<Array<{ consumed_at: Date | null }>>`SELECT consumed_at FROM crm_finance_guard.operation_grant WHERE jti=${jti}::uuid`
  return rows[0]?.consumed_at ?? null
}
