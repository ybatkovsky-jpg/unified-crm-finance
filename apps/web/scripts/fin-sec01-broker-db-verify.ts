/** SEC01-B initial verification on a fresh isolated database. No application cutover. */
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { SignJWT } from 'jose'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createTrustedSessionAuthority } from '@/server/finance-auth-broker/session-authority'
import { issueReceiptGrant } from '@/server/finance-auth-broker/issue-grant'
import { canonicalReceiptOperation, type ReceiptOperation } from '@/lib/finance/receipt-grant-contract'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { bankExternalId } from '@/lib/finance/bank-identity'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { financeCredits } from '@/lib/db/finance-credits'
import { disconnectPrisma } from '@/lib/db/prisma'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const root = new PrismaClient({ datasourceUrl: database.toString() })
const role = 'crm_broker_verify_' + randomBytes(6).toString('hex')
const password = randomBytes(32).toString('hex')
const trustedSessionKey = randomBytes(32)
const financeKey = randomBytes(32)
const issuer = 'crm-broker-test', audience = 'crm-broker-users'
const now = new Date(), epoch = Math.floor(now.getTime() / 1000)
const clock = () => now.getTime()
const userId = randomUUID(), sessionId = randomUUID(), projectId = randomUUID()
const cutoverActive = process.env.FIN_SEC01_CUTOVER === '1'
let broker: PrismaClient | null = null
let roleCreated = false

async function token(key: Uint8Array, sub: string, jti: string) {
  return new SignJWT({ roleCodes: ['admin'] }).setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub).setJti(jti).setIssuer(issuer).setAudience(audience)
    .setIssuedAt(epoch).setExpirationTime(epoch + 180).sign(key)
}

async function main() {
  assert.equal(await root.project.count(), 0, 'fresh test database required')
  const trustedToken = await token(trustedSessionKey, userId, sessionId)
  await root.user.create({ data: { id: userId, name: 'Broker accountant', email: 'broker-test@invalid', passwordHash: 'not-login', updatedAt: now } })
  const userRole = await root.role.create({ data: { id: randomUUID(), code: 'accountant', name: 'Accountant', updatedAt: now } })
  await root.userRole.create({ data: { userId, roleId: userRole.id } })
  await root.refreshToken.create({ data: {
    id: sessionId, userId, token: createHash('sha256').update(trustedToken).digest('hex'),
    expiresAt: new Date((epoch + 180) * 1000),
  } })
  const contactId = randomUUID()
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'Refund client', bankName: 'Test bank',
    bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.project.create({ data: { id: projectId, contactId, name: 'Broker fixture', externalNumber: projectId, managerId: userId, updatedAt: now } })
  const categoryId = randomUUID()
  await root.category.create({ data: { id: categoryId, name: 'Receipt test', type: 'income', updatedAt: now } })
  await root.projectPayment.createMany({ data: ['stage-fixture', 'other-stage', 'full-stage', 'bank-stage', 'offset-stage'].map(id => ({
    id, projectId, paymentType: 'other', plannedPercent: 0.5, plannedAmount: 123.45, updatedAt: now,
  })) })
  if (cutoverActive) {
    await root.projectPayment.create({ data: { id: 'legacy-opening', projectId, paymentType: 'other', plannedPercent: 0.1,
      plannedAmount: 100, receivedAmount: 75, status: 'partial', updatedAt: now } })
    await assert.rejects(root.$transaction(async tx => {
      await tx.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')
      throw new Error('injected cutover rollback')
    }), /injected cutover rollback/)
    const rolledBack = await root.$queryRaw<{ markers: bigint; boundaries: bigint }[]>`
      SELECT (SELECT count(*) FROM crm_finance_guard.receipt_cutover) AS markers,
        (SELECT count(*) FROM crm_finance_guard.received_boundary) AS boundaries`
    assert.deepEqual(rolledBack[0], { markers: 0n, boundaries: 0n })
    await root.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')
    await root.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
      await tx.$executeRaw`INSERT INTO "ProjectPayment" (id,"projectId","paymentType","plannedPercent","plannedAmount","updatedAt")
        VALUES ('verified-stage',${projectId},'other',0.1,100,${now})`
    })
    await assert.rejects(root.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
      await tx.$executeRawUnsafe('UPDATE "ProjectPayment" SET "receivedAmount"=99 WHERE id=\'verified-stage\'')
    }), /permission denied/)
    await assert.rejects(root.projectPayment.update({ where: { id: 'verified-stage' }, data: { receivedAmount: 99 } }), /RECEIPT_STAGE_DELTA_UNAUTHORIZED/)
    await assert.rejects(root.projectPayment.create({ data: { id: 'forged-stage', projectId, paymentType: 'other', plannedPercent: 1,
      plannedAmount: 100, receivedAmount: 99, updatedAt: now } }), /RECEIPT_STAGE_OPENING_DENIED/)
  }

  // Temporary broker login inherits only registration and authority-table reads.
  await root.$executeRawUnsafe(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD '${password}'`)
  roleCreated = true
  await root.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${role}"`)
  await root.$executeRawUnsafe(`GRANT SELECT ON "RefreshToken", "User", "UserRole", "Role", "Project" TO "${role}"`)
  await root.$executeRawUnsafe(`GRANT crm_finance_auth_broker TO "${role}"`)
  await root.$executeRaw`INSERT INTO crm_finance_guard.auth_keyver
    (version, material, status, valid_from, valid_until)
    VALUES ('test-v1', ${financeKey}, 'ACTIVE', to_timestamp(${epoch - 1}::bigint), to_timestamp(${epoch + 180}::bigint))`
  const brokerUrl = new URL(database)
  brokerUrl.username = role; brokerUrl.password = password
  broker = new PrismaClient({ datasourceUrl: brokerUrl.toString() })
  const authority = createTrustedSessionAuthority({
    db: broker, sessionVerificationKey: trustedSessionKey, issuer, audience, clock,
    activeSigningKey: async () => ({ version: 'test-v1', material: financeKey, status: 'ACTIVE', validFrom: epoch - 1, validUntil: epoch + 180 }),
  })
  const operation: ReceiptOperation = {
    endpoint: 'project-payment.record', projectId, commandKey: 'test-receipt',
    details: { stageId: 'stage-fixture', amountKopecks: '12345', paymentMethod: 'bank', transactionDate: null, description: null, idempotencyKeyProvided: true },
  }
  const actor = await authority.authenticateSession(trustedToken)
  assert.deepEqual(actor?.roleCodes, ['accountant'], 'database role, not the JWT role claim')
  const grant = await issueReceiptGrant(authority, trustedToken, operation, clock)
  const bytes = Buffer.from(grant.payload, 'base64url'), payload = JSON.parse(bytes.toString())
  assert.equal(payload.sub, userId)
  assert.equal(payload.exp, epoch + 30)
  assert.equal(grant.mac, createHmac('sha256', financeKey).update(bytes).digest('base64url'))
  const workerEnvironment: NodeJS.ProcessEnv = { NODE_ENV: 'test' }
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE']) {
    if (process.env[name]) workerEnvironment[name] = process.env[name]
  }
  Object.assign(workerEnvironment, {
    FIN_BROKER_TEST: '1', FIN_BROKER_DATABASE_URL: brokerUrl.toString(),
    FIN_BROKER_HMAC_KEY: financeKey.toString('hex'), FIN_BROKER_SESSION_KEY: trustedSessionKey.toString('hex'),
    FIN_BROKER_KEY_VERSION: 'test-v1', FIN_BROKER_KEY_VALID_FROM: String(epoch - 1), FIN_BROKER_KEY_VALID_UNTIL: String(epoch + 180),
  })
  const executeWorker = (sessionToken: string) => spawnSync(process.execPath, [
    join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/fin-sec01-broker-worker.ts',
  ], {
    env: workerEnvironment, input: JSON.stringify({ sessionToken, operation }),
    encoding: 'utf8', timeout: 15000, windowsHide: true,
  })
  const workerResult = executeWorker(trustedToken)
  assert.equal(workerResult.status, 0)
  const workerGrant = JSON.parse(workerResult.stdout)
  const workerBytes = Buffer.from(workerGrant.payload, 'base64url')
  assert.equal(JSON.parse(workerBytes.toString()).sub, userId)
  assert.equal(workerGrant.mac, createHmac('sha256', financeKey).update(workerBytes).digest('base64url'))
  const workerJti = JSON.parse(workerBytes.toString()).jti
  const registered = await root.$queryRaw<{ count: bigint }[]>`SELECT count(*) FROM crm_finance_guard.operation_grant WHERE jti = ${workerJti}::uuid`
  assert.equal(registered[0].count, 1n, 'registration committed before worker returned')
  await assert.rejects(broker.$queryRawUnsafe('SELECT material FROM crm_finance_guard.auth_keyver'))
  await assert.rejects(broker.$queryRawUnsafe('SELECT * FROM crm_finance_guard.operation_grant'))
  await assert.rejects(broker.$queryRaw`SELECT crm_finance_guard.verify_payload(${workerGrant.payload}, ${workerGrant.mac})`)
  const authorize = () => root.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_payment_receipt_guard')
    return tx.$queryRaw<{ claims: { sub: string } }[]>
      `SELECT crm_finance_guard.authorize_grant(${workerGrant.payload}, ${workerGrant.mac}, ${canonicalReceiptOperation(operation)}) AS claims`
  })
  assert.equal((await authorize())[0].claims.sub, userId)
  // Root fixture materializes matching financial documents, then the private
  // guard validates typed provenance. No runtime RPC is exposed in this phase.
  const financialId = randomUUID(), cashId = randomUUID(), applicationId = randomUUID()
  const period = vladivostokBusinessPeriod(now)
  const postFixture = (amount: number, stageId: string, receivedAmount: number | null = 123.45) => root.$transaction(async tx => {
    await tx.$queryRaw`SELECT crm_finance_guard.authorize_grant(${grant.payload}, ${grant.mac}, ${canonicalReceiptOperation(operation)})`
    await tx.financialCommand.create({ data: {
      idempotencyKey: operation.commandKey, commandType: 'CLIENT_RECEIPT', actorId: userId, scopeKind: 'PROJECT',
      scopeId: projectId, projectId, requestHash: payload.operationHash,
    } })
    await tx.transaction.create({ data: {
      id: financialId, projectId, categoryId, createdBy: userId, date: now, amount: 123.45, type: 'income',
      status: 'confirmed', source: 'client_receipt', externalId: operation.commandKey, paymentMethod: 'bank', updatedAt: now,
    } })
    await tx.financeCashDocument.create({ data: {
      id: cashId, transactionId: financialId, kind: 'CLIENT_RECEIPT', projectId, amountKopecks: 12345n,
      currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey: operation.commandKey, createdBy: userId,
    } })
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_payment_receipt_guard')
    await tx.$executeRaw`INSERT INTO crm_finance_guard.receipt_application
      (id, transaction_id, cash_document_id, project_id, command_key, grant_jti, actor_id, amount_kopecks)
      VALUES (${applicationId}::uuid, ${financialId}, ${cashId}, ${projectId}, ${operation.commandKey}, ${payload.jti}::uuid, ${userId}, 12345)`
    await tx.$executeRaw`INSERT INTO crm_finance_guard.receipt_stage_allocation
      (application_id, stage_id, amount_kopecks) VALUES (${applicationId}::uuid, ${stageId}, ${amount}::bigint)`
    await tx.$executeRaw`SELECT crm_finance_guard.consume_grant(${payload.jti}::uuid)`
    await tx.$executeRawUnsafe('RESET ROLE')
    if (receivedAmount !== null) await tx.projectPayment.update({ where: { id: stageId }, data: { receivedAmount, transactionId: financialId, status: 'paid', receivedAt: now } })
    await tx.financialCommand.update({ where: { idempotencyKey: operation.commandKey }, data: {
      status: 'POSTED', completedAt: now, resultKind: 'CLIENT_RECEIPT', resultId: financialId,
      resultJson: { transactionId: financialId, cashDocumentId: cashId, stageId, appliedKopecks: 12345, creditKopecks: 0, creditId: null },
    } })
  })
  await assert.rejects(postFixture(12346, 'stage-fixture'), /RECEIPT_OVERALLOCATED/)
  await assert.rejects(postFixture(12345, 'other-stage'), /RECEIPT_OPERATION_MISMATCH/)
  await assert.rejects(postFixture(12345, 'stage-fixture', 123.44), /RECEIPT_STAGE_DELTA_MISMATCH/)
  await assert.rejects(postFixture(12345, 'stage-fixture', null), /RECEIPT_STAGE_DELTA_MISMATCH/)
  assert.equal(await root.transaction.count({ where: { id: financialId } }), 0, 'failed provenance rolls back financial fixture')
  await postFixture(12345, 'stage-fixture')
  await assert.rejects(postFixture(12345, 'stage-fixture'), /GRANT_ALREADY_CONSUMED/)
  await assert.rejects(root.$executeRaw`UPDATE crm_finance_guard.receipt_application SET amount_kopecks = 1 WHERE id = ${applicationId}::uuid`, /RECEIPT_PROVENANCE_IMMUTABLE/)
  await assert.rejects(root.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
    await tx.$queryRawUnsafe('SELECT * FROM crm_finance_guard.receipt_stage_allocation')
  }), /permission denied/)
  // The actual manual posting function runs entirely as the private guard.
  const manual = (amountKopecks: string, idempotencyKeyProvided = true): ReceiptOperation => ({
    endpoint: 'project-payment.record', projectId, commandKey: 'client-payment:other-stage:' + randomUUID(),
    details: { stageId: 'other-stage', amountKopecks, paymentMethod: 'bank', transactionDate: null,
      description: 'Manual RPC fixture', idempotencyKeyProvided },
  })
  const postManual = async (op: ReceiptOperation, signed?: { payload: string; mac: string }) => {
    const executionGrant = signed ?? await issueReceiptGrant(authority, trustedToken, op)
    return root.$transaction(async tx => {
      await tx.$executeRawUnsafe(cutoverActive ? 'SET LOCAL ROLE crm_finance_runtime' : 'SET LOCAL ROLE crm_payment_receipt_guard')
      return (await tx.$queryRaw<{ result: { transactionId: string; replayed: boolean } }[]>
        `SELECT crm_finance_guard.post_manual_receipt(${executionGrant.payload}, ${executionGrant.mac}, ${canonicalReceiptOperation(op)}) AS result`)[0].result
    })
  }
  await assert.rejects(postManual(manual('1000', false)), /RECEIPT_IDEMPOTENCY_REQUIRED/)
  const partialOperation = manual('1000')
  const partialGrant = await issueReceiptGrant(authority, trustedToken, partialOperation)
  if (!cutoverActive) await assert.rejects(root.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
    await tx.$queryRaw`SELECT crm_finance_guard.post_manual_receipt(${partialGrant.payload}, ${partialGrant.mac}, ${canonicalReceiptOperation(partialOperation)})`
  }), /permission denied/)
  const partial = await postManual(partialOperation, partialGrant)
  assert.equal(partial.replayed, false)
  assert.equal(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: 'other-stage' } })).receivedAmount), 10)
  await assert.rejects(postManual(partialOperation, partialGrant), /GRANT_ALREADY_CONSUMED/)
  const replay = await postManual(partialOperation)
  assert.deepEqual(replay, { transactionId: partial.transactionId, stageId: 'other-stage', replayed: true })
  await assert.rejects(postManual({ ...partialOperation, details: { ...partialOperation.details, amountKopecks: '1001' } }),
    /RECEIPT_COMMAND_CONFLICT/)
  const overpayment = await postManual(manual('20000'))
  assert.equal(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: 'other-stage' } })).receivedAmount), 123.45)
  const credit = await root.financeCredit.findFirstOrThrow({ where: { sourceCashDocumentId: (await root.financeCashDocument.findUniqueOrThrow({
    where: { transactionId: overpayment.transactionId },
  })).id } })
  assert.equal(credit.originalKopecks, 8655n)
  const full = manual('12345', false)
  const fullOperation = { ...full, commandKey: 'client-payment:full-stage:' + randomUUID(), details: { ...full.details, stageId: 'full-stage' } }
  await root.periodClose.create({ data: { id: randomUUID(), period: '2025-01', closedBy: userId, closedAt: now, updatedAt: now } })
  const blockedOperation = { ...fullOperation, details: { ...fullOperation.details, transactionDate: '2025-01-15T12:00:00.000Z' } }
  await assert.rejects(postManual(blockedOperation), /CRM_PERIOD_CLOSED/)
  assert.equal(await root.financialCommand.count({ where: { idempotencyKey: fullOperation.commandKey } }), 0)
  await postManual(fullOperation)
  assert.equal(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: 'full-stage' } })).receivedAmount), 123.45)
  if (cutoverActive) {
    const fullVerified = manual('10000', false)
    await postManual({ ...fullVerified, commandKey: 'client-payment:verified-stage:' + randomUUID(),
      details: { ...fullVerified.details, stageId: 'verified-stage' } })
    const rows = await root.$queryRaw<{ stage_id: string; opening_kopecks: bigint; reconciled: boolean; historical_unverified: boolean }[]>`
      SELECT stage_id,opening_kopecks,reconciled,historical_unverified FROM crm_finance_guard.stage_received_integrity
      WHERE stage_id IN ('legacy-opening','verified-stage') ORDER BY stage_id`
    assert.deepEqual(rows, [
      { stage_id: 'legacy-opening', opening_kopecks: 7500n, reconciled: true, historical_unverified: true },
      { stage_id: 'verified-stage', opening_kopecks: 0n, reconciled: true, historical_unverified: false },
    ])
    // Interception is a bearer-grant threat: a copied, unused grant can run
    // the already authorized exact operation once, but cannot change amount,
    // actor, target or create a second financial fact.
    await root.projectPayment.create({ data: { id: 'intercept-stage', projectId, paymentType: 'other',
      plannedPercent: 0.1, plannedAmount: 10, updatedAt: now } })
    const interceptedOperation: ReceiptOperation = {
      ...manual('1000'), commandKey: 'client-payment:intercept-stage:' + randomUUID(),
      details: { ...manual('1000').details, stageId: 'intercept-stage' },
    }
    const copiedGrant = await issueReceiptGrant(authority, trustedToken, interceptedOperation)
    await assert.rejects(postManual({ ...interceptedOperation,
      details: { ...interceptedOperation.details, amountKopecks: '1001' } }, copiedGrant), /GRANT_OPERATION_MISMATCH/)
    const firstUse = await postManual(interceptedOperation, copiedGrant)
    await assert.rejects(postManual(interceptedOperation, copiedGrant), /GRANT_ALREADY_CONSUMED/)
    assert.deepEqual(await postManual(interceptedOperation), { ...firstUse, replayed: true })
    assert.equal(await root.transaction.count({ where: { externalId: interceptedOperation.commandKey } }), 1)
  }
  const statement = await root.bankStatement.create({ data: {
    id: randomUUID(), accountNumber: '40702810000000000001', statementDate: now, updatedAt: now,
  } })
  const bank = await root.bankTransaction.create({ data: {
    id: randomUUID(), statementId: statement.id, transactionDate: now, amount: 150, direction: 'incoming',
    externalId: randomUUID(), counterpartyName: 'Bank fixture', paymentPurpose: 'Client receipt', updatedAt: now,
  } })
  const unresolved = await root.unresolvedTransaction.create({ data: {
    id: randomUUID(), bankTransactionId: bank.id, amount: 150, status: 'open', updatedAt: now,
  } })
  const bankOperation: ReceiptOperation = {
    endpoint: 'bank.confirm-receipt', projectId, commandKey: 'bank-receipt:' + bankExternalId(statement.accountNumber, bank),
    details: { bankTransactionId: bank.id, stageId: 'bank-stage', amountKopecks: '15000', transactionDate: now.toISOString() },
  }
  const postBank = async (op: ReceiptOperation, signed?: { payload: string; mac: string }) => {
    const executionGrant = signed ?? await issueReceiptGrant(authority, trustedToken, op)
    return root.$transaction(async tx => {
      await tx.$executeRawUnsafe(cutoverActive ? 'SET LOCAL ROLE crm_finance_runtime' : 'SET LOCAL ROLE crm_payment_receipt_guard')
      return (await tx.$queryRaw<{ result: { transactionId: string; projectId: string; replayed: boolean; stageOverpayment: number } }[]>
        `SELECT crm_finance_guard.post_bank_receipt(${executionGrant.payload}, ${executionGrant.mac}, ${canonicalReceiptOperation(op)}) AS result`)[0].result
    })
  }
  await assert.rejects(postBank({ ...bankOperation, details: { ...bankOperation.details, amountKopecks: '14999' } }), /BANK_RECEIPT_CHANGED/)
  const bankGrant = await issueReceiptGrant(authority, trustedToken, bankOperation)
  const bankResult = await postBank(bankOperation, bankGrant)
  assert.equal(bankResult.replayed, false)
  assert.equal(bankResult.stageOverpayment, 26.55)
  assert.equal((await root.bankTransaction.findUniqueOrThrow({ where: { id: bank.id } })).matchingStatus, 'matched')
  assert.equal((await root.unresolvedTransaction.findUniqueOrThrow({ where: { id: unresolved.id } })).status, 'resolved')
  assert.equal(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: 'bank-stage' } })).receivedAmount), 123.45)
  await assert.rejects(postBank(bankOperation, bankGrant), /GRANT_ALREADY_CONSUMED/)
  assert.deepEqual(await postBank(bankOperation), { ...bankResult, replayed: true })
  await assert.rejects(postBank({ ...bankOperation, details: { ...bankOperation.details, stageId: 'full-stage' } }), /BANK_RECEIPT_CONFLICT/)
  const copiedBank = await root.bankTransaction.create({ data: {
    id: randomUUID(), statementId: statement.id, transactionDate: now, amount: 151, direction: 'incoming',
    externalId: bank.externalId, counterpartyName: bank.counterpartyName, paymentPurpose: bank.paymentPurpose, updatedAt: now,
  } })
  const duplicate: ReceiptOperation = { ...bankOperation, commandKey: 'bank-receipt:' + bankExternalId(statement.accountNumber, copiedBank),
    details: { ...bankOperation.details, bankTransactionId: copiedBank.id, amountKopecks: '15100' } }
  await assert.rejects(postBank(duplicate), /BANK_RECEIPT_DUPLICATE/)
  assert.equal((await root.bankTransaction.findUniqueOrThrow({ where: { id: copiedBank.id } })).matchingStatus, 'unmatched')
  const director = await root.user.create({ data: { id: randomUUID(), email: 'director-fixture@invalid',
    name: 'Test director', passwordHash: 'no-login', updatedAt: now } })
  const directorRole = await root.role.create({ data: { id: randomUUID(), code: 'director', name: 'Director', updatedAt: now } })
  await root.userRole.create({ data: { userId: director.id, roleId: directorRole.id } })
  const approve = async (input: Parameters<typeof requestClientRefundApproval>[0]) => {
    const request = await requestClientRefundApproval(input, userId)
    await decideFinancialApproval(request.id, 'approved', director.id)
    return request.id
  }
  const postRefund = async (op: ReceiptOperation, signed?: { payload: string; mac: string }) => {
    const executionGrant = signed ?? await issueReceiptGrant(authority, trustedToken, op)
    return root.$transaction(async tx => {
      await tx.$executeRawUnsafe(cutoverActive ? 'SET LOCAL ROLE crm_finance_runtime' : 'SET LOCAL ROLE crm_payment_receipt_guard')
      return (await tx.$queryRaw<{ result: { transactionId: string; replay: boolean; creditRemainingKopecks: string | null } }[]>
        `SELECT crm_finance_guard.post_client_refund(${executionGrant.payload}, ${executionGrant.mac}, ${canonicalReceiptOperation(op)}) AS result`)[0].result
    })
  }
  const v1Approval = await approve({ creditId: credit.id, amount: 10 })
  const v1Operation: ReceiptOperation = {
    endpoint: 'client-refund.credit', projectId, commandKey: 'client-refund:' + credit.id + ':' + randomUUID(),
    details: { approvalId: v1Approval, creditId: credit.id, amountKopecks: '1000', description: null },
  }
  await assert.rejects(postRefund({ ...v1Operation, details: { ...v1Operation.details, amountKopecks: '1001' } }), /REFUND_APPROVAL_MISMATCH/)
  const v1Grant = await issueReceiptGrant(authority, trustedToken, v1Operation)
  const refundV1 = await postRefund(v1Operation, v1Grant)
  assert.equal(refundV1.creditRemainingKopecks, '7655')
  assert.equal((await root.approvalRequest.findUniqueOrThrow({ where: { id: v1Approval } })).status, 'consumed')
  await assert.rejects(postRefund(v1Operation, v1Grant), /GRANT_ALREADY_CONSUMED/)
  assert.deepEqual(await postRefund(v1Operation), { ...refundV1, replay: true })
  await financeCredits.offsetClientCreditToStage(credit.id, { stageId: 'offset-stage', amount: 50, idempotencyKey: randomUUID() }, userId)
  const v2Approval = await approve({ projectId, creditId: credit.id, amount: 50, creditRefund: 40,
    releases: [{ stageId: 'offset-stage', amountKopecks: 1345 }], directRefunds: [{ stageId: 'bank-stage', amountKopecks: 1000 }] })
  const v2Operation: ReceiptOperation = {
    endpoint: 'client-refund.advance', projectId, commandKey: 'client-refund:' + credit.id + ':' + randomUUID(),
    details: { approvalId: v2Approval, creditId: credit.id, amountKopecks: '5000', creditRefundKopecks: '4000',
      releases: [{ stageId: 'offset-stage', amountKopecks: '1345' }], directRefunds: [{ stageId: 'bank-stage', amountKopecks: '1000' }], description: null },
  }
  const refundV2 = await postRefund(v2Operation)
  assert.equal(refundV2.creditRemainingKopecks, '0')
  assert.equal(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: 'bank-stage' } })).receivedAmount), 113.45)
  assert.deepEqual(await postRefund(v2Operation), { ...refundV2, replay: true })
  const directApproval = await approve({ projectId, amount: 5, creditRefund: 0, directRefunds: [{ stageId: 'bank-stage', amountKopecks: 500 }] })
  const directOperation: ReceiptOperation = {
    endpoint: 'client-refund.advance', projectId, commandKey: 'client-refund-advance:' + projectId + ':' + randomUUID(),
    details: { approvalId: directApproval, creditId: null, amountKopecks: '500', creditRefundKopecks: '0',
      releases: [], directRefunds: [{ stageId: 'bank-stage', amountKopecks: '500' }], description: null },
  }
  await root.contact.update({ where: { id: contactId }, data: { bankAccount: '40702810000000000002' } })
  await assert.rejects(postRefund(directOperation), /REFUND_APPROVAL_MISMATCH/)
  assert.equal(await root.financialCommand.count({ where: { idempotencyKey: directOperation.commandKey } }), 0)
  await root.contact.update({ where: { id: contactId }, data: { bankAccount: '40702810000000000001' } })
  const directResult = await postRefund(directOperation)
  assert.equal(directResult.creditRemainingKopecks, null)
  assert.equal(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: 'bank-stage' } })).receivedAmount), 108.45)
  if (cutoverActive) {
    const verifiedApproval = await approve({ projectId, amount: 10, creditRefund: 0,
      directRefunds: [{ stageId: 'verified-stage', amountKopecks: 1000 }] })
    const verifiedRefund = await postRefund({
      endpoint: 'client-refund.advance', projectId, commandKey: 'client-refund-advance:' + projectId + ':' + randomUUID(),
      details: { approvalId: verifiedApproval, creditId: null, creditRefundKopecks: '0', amountKopecks: '1000',
        releases: [], directRefunds: [{ stageId: 'verified-stage', amountKopecks: '1000' }], description: null },
    })
    const { getReconciliation } = await import('@/lib/db/finance-reconciliation')
    const reconciliation = await getReconciliation({ projectId, codes: ['INV-09','INV-10'], limit: 200 })
    assert(reconciliation)
    const verifiedStage = reconciliation.findings.find(f => f.code === 'INV-09' && f.registryRefs.some(ref => ref.id === 'verified-stage'))
    assert.equal(verifiedStage?.status, 'PASS')
    assert.equal(verifiedStage?.receiptIntegrity?.verifiedNetDeltaKopecks, '9000')
    const historicalStage = reconciliation.findings.find(f => f.code === 'INV-09' && f.registryRefs.some(ref => ref.id === 'legacy-opening'))
    assert.equal(historicalStage?.status, 'HISTORICAL_LIMITATION')
    assert.equal(historicalStage?.receiptIntegrity?.openingKopecks, '7500')
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: verifiedRefund.transactionId } })
    const verifiedFinding = reconciliation.findings.find(f => f.code === 'INV-10' && f.registryRefs.some(ref => ref.id === doc.id))
    assert.equal(verifiedFinding?.status, 'PASS')
  }
  await assert.rejects(issueReceiptGrant(authority, await token(randomBytes(32), userId, sessionId), operation, clock), /GRANT_FORBIDDEN/)
  await assert.rejects(issueReceiptGrant(authority, await token(trustedSessionKey, userId, randomUUID()), operation, clock), /GRANT_FORBIDDEN/)
  await assert.rejects(issueReceiptGrant(authority, trustedToken, { ...operation, projectId: randomUUID() }, clock), /GRANT_FORBIDDEN/)
  await assert.rejects(broker.refreshToken.update({ where: { id: sessionId }, data: { revokedAt: now } }))
  await assert.rejects(broker.userRole.deleteMany({ where: { userId } }))
  await root.userRole.deleteMany({ where: { userId } })
  await assert.rejects(authorize(), /GRANT_ACTOR_DENIED/)
  await root.userRole.create({ data: { userId, roleId: userRole.id } })
  await root.refreshToken.update({ where: { id: sessionId }, data: { revokedAt: now } })
  await assert.rejects(authorize(), /GRANT_SESSION_DENIED/)
  await assert.rejects(issueReceiptGrant(authority, trustedToken, operation, clock), /GRANT_FORBIDDEN/)
  const revokedWorker = executeWorker(trustedToken)
  assert.equal(revokedWorker.status, 1)
  assert.deepEqual(JSON.parse(revokedWorker.stdout), { error: 'GRANT_DENIED' })
  console.log('SEC01-B/C/D separate broker registers grant; live authority, private manual/bank receipts and v1/v2 refunds PASS')
  console.log('SEC01-B broker grant: real read-only session verification, role from DB, forgery, missing session, scope and revocation PASS')
}

main().catch(error => {
  // Never emit tokens, keys, connection strings or provider error messages.
  const meta = error && typeof error === 'object' && 'meta' in error ? error.meta as { code?: string; message?: string } : undefined
  const detail = error instanceof Error ? error.message + '\n' + (meta?.message ?? '') : ''
  const reason = detail.match(/(?:GRANT|FIN|RECEIPT)_[A-Z_]+|permission denied for (?:table|schema|function|sequence) "?[A-Za-z_]+"?|column reference "[A-Za-z_]+" is ambiguous|column "[A-Za-z_]+" (?:does not exist|of relation "[A-Za-z_]+" does not exist)|relation "[A-Za-z_.]+" does not exist|could not serialize access|violates not-null constraint|operator does not exist|function [A-Za-z_."0-9]+\([A-Za-z_., "0-9\[\]]*\) does not exist/)?.[0]
  console.error('SEC01-B broker verification failed:', error instanceof Error ? error.name : 'unknown', reason ?? '',
    meta?.code && /^[0-9A-Z]{5}$/.test(meta.code) ? meta.code : '')
  process.exitCode = 1
}).finally(async () => {
  await broker?.$disconnect()
  if (roleCreated) {
    await root.$executeRawUnsafe(`DROP OWNED BY "${role}"`)
    await root.$executeRawUnsafe(`DROP ROLE "${role}"`)
  }
  await root.$disconnect()
  await disconnectPrisma()
})
