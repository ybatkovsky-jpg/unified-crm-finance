/** Upgrade a real 134 operational approval containing a financial line. */
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { claims } from '@/lib/db/claims'
import { disconnectPrisma } from '@/lib/db/prisma'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname))
const db = new PrismaClient({ datasourceUrl: database.toString() })
const now = new Date()
const manager = { id: 'legacy-approval-manager', email: 'legacy-manager@invalid', name: 'Manager', roleCodes: ['manager_designer'] as const, isActive: true }
const director = { id: 'legacy-approval-director', email: 'legacy-director@invalid', name: 'Director', roleCodes: ['director'] as const, isActive: true }
const claimId = 'legacy-financial-approval'
const lineId = 'legacy-compensation-line'

async function before() {
  for (const actor of [manager, director]) {
    const role = await db.role.upsert({ where: { code: actor.roleCodes[0] }, update: {}, create: { id: `legacy-role-${actor.roleCodes[0]}`, code: actor.roleCodes[0], name: actor.roleCodes[0], updatedAt: now } })
    await db.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'no-login', updatedAt: now } })
    await db.userRole.create({ data: { userId: actor.id, roleId: role.id } })
  }
  const project = await db.project.create({ data: { id: 'legacy-approval-project', externalNumber: 'LEGACY-FIN-APPROVAL', name: 'Legacy approval', managerId: manager.id, updatedAt: now } })
  await db.$transaction(async tx => {
    await tx.claimCase.create({ data: { id: claimId, number: 'CLM-LEGACY-FIN', projectId: project.id, caseType: 'NON_WARRANTY', reasonCode: 'LEGACY', description: 'Legacy approval', discoveredAt: now, businessDate: now, settlementStatus: 'PENDING', createdBy: manager.id, updatedAt: now } })
    await tx.claimLine.create({ data: { id: lineId, claimId, lineKind: 'CLIENT_COMPENSATION', amountKopecks: 12345n, description: 'Historical operational approval' } })
    await tx.claimEvent.create({ data: { id: 'legacy-created', claimId, claimVersion: 1, eventType: 'CREATED', toStatus: 'DRAFT', actorId: manager.id } })
  })
  await db.$transaction(async tx => {
    await tx.claimCase.update({ where: { id: claimId }, data: { version: 2, operationStatus: 'SUBMITTED' } })
    await tx.claimEvent.create({ data: { id: 'legacy-submitted', claimId, claimVersion: 2, eventType: 'SUBMITTED', fromStatus: 'DRAFT', toStatus: 'SUBMITTED', actorId: manager.id } })
  })
  await db.$transaction(async tx => {
    await tx.claimCase.update({ where: { id: claimId }, data: { version: 3, operationStatus: 'APPROVED', Approver: { connect: { id: director.id } }, approvedAt: now } })
    await tx.claimLine.update({ where: { id: lineId }, data: { status: 'APPROVED' } })
    await tx.claimEvent.create({ data: { id: 'legacy-approved', claimId, claimVersion: 3, eventType: 'APPROVED', fromStatus: 'SUBMITTED', toStatus: 'APPROVED', actorId: director.id } })
  })
  console.log('Legacy 134 approval fixture created')
}

const snapshot = () => db.claimCase.findUniqueOrThrow({ where: { id: claimId }, include: { Lines: true, Events: { orderBy: { claimVersion: 'asc' } } } })
const assign = () => claims.act(claimId, 'assign', { ...director, roleCodes: [...director.roleCodes] }, { expectedVersion: 3, responsibleUserId: manager.id })

async function blocked() {
  const previous = await snapshot()
  await assert.rejects(assign, /CLAIM_LINE_STATUS_MISMATCH/)
  assert.deepEqual(await snapshot(), previous)
  console.log('Legacy assignment failure reproduced on 135; rollback preserved state')
}

async function after() {
  const previous = await snapshot()
  assert.equal(previous.version, 3)
  assert.equal(previous.Lines[0].status, 'APPROVED')
  assert.equal(previous.settlementStatus, 'PENDING')
  const result = await assign()
  assert.equal(result.version, 4)
  assert.equal(result.settlementStatus, 'PENDING')
  assert.equal(result.lines[0].status, 'APPROVED')
  assert.equal(result.lines[0].amountKopecks, '12345')
  assert.equal(result.responsibleUserId, manager.id)
  const current = await snapshot()
  assert.deepEqual(current.Lines, previous.Lines)
  assert.deepEqual(current.Events.filter(event => event.claimVersion !== 4), previous.Events)
  assert.equal(current.Events.find(event => event.claimVersion === 4)?.eventType, 'ASSIGNED')
  console.log('D2A_LEGACY_APPROVAL_UPGRADE_PASS: original financial line and history preserved; operational assignment remains available; settlement stays PENDING')
}

const phase = process.argv[2]
assert(phase === 'before' || phase === 'blocked' || phase === 'after')
;(phase === 'before' ? before() : phase === 'blocked' ? blocked() : after()).catch(error => { console.error(error instanceof Error ? error.message : 'Verification failed'); process.exitCode = 1 })
  .finally(async () => { await db.$disconnect(); await disconnectPrisma() })
