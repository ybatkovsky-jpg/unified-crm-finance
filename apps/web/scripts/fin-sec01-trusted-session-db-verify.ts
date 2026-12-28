import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { generateKeyPair, exportPKCS8, exportSPKI, jwtVerify, SignJWT } from 'jose'
import { spawn, type ChildProcess } from 'node:child_process'
import { hashPassword } from '@/lib/auth/password'
import { createTrustedSessionIssuer } from '@/server/finance-auth-broker/trusted-session-issuer'
import { createTrustedSessionAuthority } from '@/server/finance-auth-broker/session-authority'
import { issueReceiptGrant } from '@/server/finance-auth-broker/issue-grant'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const root = new PrismaClient({ datasourceUrl: database.toString() })
const clients: PrismaClient[] = []
const roles: string[] = []
const urls: string[] = []
let service: ChildProcess | undefined
const issuer = 'crm-session-test', audience = 'crm-session-test-users'

async function login(group: 'crm_trusted_session_issuer' | 'crm_finance_auth_broker' | 'crm_finance_runtime') {
  const role = 'crm_sec01_test_' + randomBytes(6).toString('hex')
  const password = randomBytes(32).toString('hex')
  await root.$executeRawUnsafe(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD '${password}'`)
  roles.push(role)
  await root.$executeRawUnsafe(`GRANT ${group} TO "${role}"`)
  const url = new URL(database); url.username = role; url.password = password
  urls.push(url.toString())
  const client = new PrismaClient({ datasourceUrl: url.toString() })
  clients.push(client)
  return client
}

async function main() {
  assert.equal(await root.user.count(), 0, 'fresh test DB required')
  const userId = randomUUID(), roleId = randomUUID(), projectId = randomUUID()
  const username = 'issuer@invalid', password = randomBytes(24).toString('hex')
  const now = new Date(), epoch = Math.floor(now.getTime() / 1000)
  await root.user.create({ data: { id: userId, email: username, name: 'Issuer fixture',
    passwordHash: await hashPassword(password), updatedAt: now } })
  await root.role.create({ data: { id: roleId, code: 'accountant', name: 'Accountant', updatedAt: now } })
  await root.userRole.create({ data: { userId, roleId } })
  await root.project.create({ data: { id: projectId, name: 'Issuer fixture', externalNumber: projectId, managerId: userId, updatedAt: now } })
  const authDb = await login('crm_trusted_session_issuer')
  const brokerDb = await login('crm_finance_auth_broker')
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true })
  const sessionIssuer = createTrustedSessionIssuer({ db: authDb, privateKey, issuer, audience })
  assert.equal(await sessionIssuer(username, 'wrong-password'), null)
  assert.equal(await root.refreshToken.count(), 0)
  const session = await sessionIssuer(username, password)
  assert(session)
  const verified = await jwtVerify(session.token, publicKey, { issuer, audience, algorithms: ['ES256'] })
  assert.equal(verified.payload.sub, userId)
  assert(verified.payload.jti)
  assert.equal(await root.refreshToken.count({ where: { userId } }), 1)
  await assert.rejects(authDb.user.update({ where: { id: userId }, data: { passwordHash: 'denied' } }))
  await assert.rejects(brokerDb.user.findUnique({ where: { id: userId }, select: { passwordHash: true } }))
  await assert.rejects(brokerDb.refreshToken.create({ data: { id: randomUUID(), userId, token: 'forged', expiresAt: new Date(epoch * 1000 + 60000) } }))
  await assert.rejects(authDb.$queryRawUnsafe('SELECT material FROM crm_finance_guard.auth_keyver'))

  const financeKey = randomBytes(32), version = randomUUID()
  await root.$executeRaw`INSERT INTO crm_finance_guard.auth_keyver
    (version,material,status,valid_from,valid_until)
    VALUES (${version},${financeKey},'ACTIVE',to_timestamp(${epoch - 1}::bigint),to_timestamp(${epoch + 180}::bigint))`
  const authority = createTrustedSessionAuthority({
    db: brokerDb, issuer, audience, sessionVerificationKey: publicKey, sessionAlgorithm: 'ES256',
    activeSigningKey: async () => ({ version, material: financeKey, status: 'ACTIVE', validFrom: epoch - 1, validUntil: epoch + 180 }),
  })
  assert.equal((await authority.authenticateSession(session.token))?.id, userId)
  const forged = await new SignJWT({ roleCodes: ['admin'] }).setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId).setJti(verified.payload.jti).setIssuer(issuer).setAudience(audience)
    .setIssuedAt(epoch).setExpirationTime(epoch + 60).sign(randomBytes(32))
  assert.equal(await authority.authenticateSession(forged), null)
  const receiptGrant = await issueReceiptGrant(authority, session.token, {
    endpoint: 'project-payment.record', projectId, commandKey: 'client-payment:fixture:' + randomUUID(),
    details: { stageId: 'fixture', amountKopecks: '100', paymentMethod: 'cash', transactionDate: null,
      description: null, idempotencyKeyProvided: true },
  })
  assert(receiptGrant.payload && receiptGrant.mac)
  // Real separate issuer/broker HTTP process. The web-facing caller receives
  // only its public verification key and the service URL.
  const publicPem = await exportSPKI(publicKey)
  const serviceEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'test', AUTH_ISSUER_DATABASE_URL: urls[0], AUTH_BROKER_DATABASE_URL: urls[1],
    AUTH_TRUSTED_PRIVATE_KEY: await exportPKCS8(privateKey), AUTH_TRUSTED_PUBLIC_KEY: publicPem,
    AUTH_ISSUER: issuer, AUTH_AUDIENCE: audience, AUTH_BROKER_PORT: '0',
    FIN_BROKER_HMAC_KEY: financeKey.toString('hex'), FIN_BROKER_KEY_VERSION: version,
    FIN_BROKER_KEY_VALID_FROM: String(epoch - 1), FIN_BROKER_KEY_VALID_UNTIL: String(epoch + 180),
  }
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE']) {
    if (process.env[name]) serviceEnv[name] = process.env[name]
  }
  service = spawn(process.execPath, ['--import', 'tsx', 'scripts/trusted-auth-service.ts'],
    { env: serviceEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('BROKER_START_TIMEOUT')), 15000)
    service!.once('exit', () => { clearTimeout(timer); reject(new Error('BROKER_EXIT')) })
    let output = ''
    service!.stdout!.on('data', chunk => {
      output = (output + String(chunk)).slice(-1024)
      const match = output.match(/Trusted auth service ready (\d+)\r?\n/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    })
  })
  process.env.AUTH_TRUSTED_PUBLIC_KEY = publicPem
  process.env.AUTH_ISSUER = issuer
  process.env.AUTH_AUDIENCE = audience
  process.env.AUTH_BROKER_URL = 'http://127.0.0.1:' + port
  const { trustedBrokerLogin, trustedBrokerReceiptGrant } = await import('@/lib/auth/trusted-broker-client')
  const { verifySession, signSession } = await import('@/lib/auth/jwt')
  assert.equal(await trustedBrokerLogin(username, 'incorrect'), null)
  const httpSession = await trustedBrokerLogin(username, password)
  assert(httpSession)
  assert.equal((await verifySession(httpSession.token))?.sub, userId)
  assert.equal(await verifySession(forged), null)
  await assert.rejects(signSession({ sub: userId, email: username, name: 'test', roleCodes: ['admin'] }), /SESSION_SIGNING_REQUIRES_TRUSTED_ISSUER/)
  const httpOperation = {
    endpoint: 'project-payment.record' as const, projectId, commandKey: 'client-payment:fixture:' + randomUUID(),
    details: { stageId: 'fixture', amountKopecks: '100', paymentMethod: 'cash', transactionDate: null,
      description: null, idempotencyKeyProvided: true },
  }
  assert(await trustedBrokerReceiptGrant(httpSession.token, httpOperation))
  assert.equal(await trustedBrokerReceiptGrant(forged, httpOperation), null)
  // Exercise the real repositories in protected mode, using only the HTTP
  // service URL and public verification key, with the restricted runtime login.
  await root.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')
  const runtimeDb = await login('crm_finance_runtime')
  await assert.rejects(runtimeDb.user.findUnique({ where: { id: userId }, select: { passwordHash: true } }))
  await assert.rejects(runtimeDb.refreshToken.create({ data: { id: randomUUID(), userId, token: 'forged', expiresAt: new Date(epoch * 1000 + 60000) } }))
  await assert.rejects(runtimeDb.userRole.deleteMany({ where: { userId } }))
  process.env.DATABASE_URL = urls[2]
  const { projectPayments } = await import('@/lib/db/project-payments')
  const { confirmMatch } = await import('@/lib/finance/matching-engine')
  const { financeCredits } = await import('@/lib/db/finance-credits')
  const { clientRefundBinding, approvalBindingFingerprint, DEFAULT_CLIENT_REFUND_DESCRIPTION } = await import('@/lib/db/finance-approvals')
  const { disconnectPrisma } = await import('@/lib/db/prisma')
  try {
    const categoryId = randomUUID(), contactId = randomUUID()
    await root.category.create({ data: { id: categoryId, name: 'Trusted income', type: 'income', updatedAt: now } })
    await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'Trusted client',
      bankName: 'Test bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
    await root.project.update({ where: { id: projectId }, data: { contactId } })
    const stageId = randomUUID(), bankStageId = randomUUID()
    await root.projectPayment.createMany({ data: [stageId, bankStageId].map(id => ({
      id, projectId, plannedPercent: 0.5, plannedAmount: 100, paymentType: 'other', updatedAt: now,
    })) })
    const manual = await projectPayments.recordPayment(stageId, { amount: 150, paymentMethod: 'cash', idempotencyKey: randomUUID() }, userId, httpSession.token)
    assert.equal(Number(manual.receivedAmount), 100)
    await assert.rejects(runtimeDb.projectPayment.update({ where: { id: stageId }, data: { plannedAmount: 50 } }), /RECEIPT_STAGE_HAS_HISTORY/)
    await assert.rejects(projectPayments.delete(stageId, httpSession.token))
    const emptyId = randomUUID()
    await root.projectPayment.create({ data: { id: emptyId, projectId, plannedPercent: 0.1, plannedAmount: 10, paymentType: 'other', updatedAt: now } })
    await assert.rejects(runtimeDb.projectPayment.delete({ where: { id: emptyId } }), /permission denied/)
    await projectPayments.delete(emptyId, httpSession.token)
    assert.equal(await root.projectPayment.count({ where: { id: emptyId } }), 0)
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId } })
    assert.equal(credit.remainingKopecks, 5000n)
    const statement = await root.bankStatement.create({ data: { id: randomUUID(), accountNumber: '40702810000000000001', statementDate: now, updatedAt: now } })
    const bank = await root.bankTransaction.create({ data: { id: randomUUID(), statementId: statement.id, direction: 'incoming',
      transactionDate: now, amount: 100, externalId: randomUUID(), counterpartyName: 'Trusted client', updatedAt: now } })
    const confirmed = await confirmMatch(bank.id, { projectPaymentId: bankStageId }, httpSession.user, httpSession.token)
    assert.equal(confirmed.replayed, false)
    assert.equal(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: bankStageId } })).receivedAmount), 100)
    const directorRole = await root.role.create({ data: { id: randomUUID(), code: 'director', name: 'Director', updatedAt: now } })
    const director = await root.user.create({ data: { id: randomUUID(), name: 'Director', email: 'issuer-director@invalid',
      passwordHash: 'no-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: director.id, roleId: directorRole.id } })
    const contact = await root.contact.findUniqueOrThrow({ where: { id: contactId } })
    const binding = clientRefundBinding({ projectId, creditId: credit.id, sourceCashDocumentId: credit.sourceCashDocumentId,
      amountKopecks: 1000, description: DEFAULT_CLIENT_REFUND_DESCRIPTION,
      recipient: { contactId, companyName: contact.companyName, firstName: contact.firstName, lastName: contact.lastName,
        middleName: contact.middleName, bankName: contact.bankName, bankAccount: contact.bankAccount,
        bankBik: contact.bankBik, bankCorrAccount: contact.bankCorrAccount } })
    // Privileged fixture supplies the approval; protected approval-management
    // endpoints are a separate part of the final authorization hardening.
    const approval = await root.approvalRequest.create({ data: { id: randomUUID(), type: 'client_refund',
      entityId: projectId, projectId, amount: 10, requestedBy: userId, binding,
      paymentFingerprint: approvalBindingFingerprint(binding) } })
    await root.approvalRequest.update({ where: { id: approval.id }, data: { status: 'approved', decidedBy: director.id, decidedAt: now } })
    const refund = await financeCredits.refundClientAdvance({ creditId: credit.id, amount: 10, approvalId: approval.id, idempotencyKey: randomUUID() }, userId, httpSession.token)
    assert.equal(refund.creditRemainingKopecks, '4000')
    assert.equal(refund.replay, false)
    // Missing auth token must never fall back to the existing writer.
    const before = await root.transaction.count({ where: { projectId } })
    await assert.rejects(projectPayments.recordPayment(stageId, { amount: 1, idempotencyKey: randomUUID() }, userId), /действующая сессия/)
    assert.equal(await root.transaction.count({ where: { projectId } }), before)
  } finally { await disconnectPrisma() }
  await root.refreshToken.update({ where: { id: verified.payload.jti }, data: { revokedAt: now } })
  assert.equal(await authority.authenticateSession(session.token), null)
  console.log('SEC01 trusted ES256 session issuer PASS: separate HTTP service, public-key web verification, restricted runtime receipt/bank/refund repositories after cutover, no legacy fallback')
}
main().catch(error => {
  const detail = error instanceof Error ? error.message.match(/permission denied for (?:table|schema|function) "?[A-Za-z_]+"?|GRANT_[A-Z_]+/)?.[0] : undefined
  console.error('SEC01 trusted session verification failed:', error instanceof Error ? error.name : 'unknown', detail ?? '')
  process.exitCode = 1
}).finally(async () => {
  if (service && service.exitCode === null) {
    const exited = new Promise<void>(resolve => service!.once('exit', () => resolve()))
    service.kill()
    await exited
  }
  await Promise.all(clients.map(client => client.$disconnect()))
  for (const role of roles) {
    await root.$executeRawUnsafe(`DROP OWNED BY "${role}"`)
    await root.$executeRawUnsafe(`DROP ROLE "${role}"`)
  }
  await root.$disconnect()
})
