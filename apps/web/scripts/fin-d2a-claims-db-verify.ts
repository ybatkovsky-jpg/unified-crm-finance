/** FIN-D.2A real PostgreSQL operational claims workflow verification. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient, type Role } from '@prisma/client'
import { claims } from '@/lib/db/claims'
import type { SessionUser } from '@/lib/auth/session'

const url = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(url.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(url.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: url.toString() })
const now = new Date('2026-12-27T06:00:00.000Z')
const status = (error: unknown) => (error as { statusCode?: number }).statusCode
async function main() {
  assert.equal(await db.claimCase.count(), 0)
  const roleRows: Record<string, Role> = {}
  for (const [code, name] of [['manager_designer', 'Менеджер'], ['director', 'Директор'], ['installer', 'Монтажник'], ['accountant', 'Бухгалтер'], ['storekeeper', 'Кладовщик']]) {
    roleRows[code] = await db.role.create({ data: { id: randomUUID(), code, name, updatedAt: now } })
  }
  async function user(name: string, roleCode: string): Promise<SessionUser> {
    const row = await db.user.create({ data: { id: randomUUID(), email: `${name}@invalid`, name, passwordHash: 'synthetic', updatedAt: now } })
    await db.userRole.create({ data: { userId: row.id, roleId: roleRows[roleCode].id } })
    return { id: row.id, email: row.email, name, roleCodes: [roleCode as SessionUser['roleCodes'][number]], isActive: true }
  }
  const manager = await user('d2a-manager', 'manager_designer'), director = await user('d2a-director', 'director')
  const installer = await user('d2a-installer', 'installer'), accountant = await user('d2a-accountant', 'accountant'), otherManager = await user('d2a-other', 'manager_designer')
  const contact = await db.contact.create({ data: { id: randomUUID(), type: 'company', companyName: 'Клиент рекламации', updatedAt: now } })
  const project = await db.project.create({ data: { id: randomUUID(), externalNumber: 'D2A-1', name: 'D2A warranty project', managerId: manager.id, contactId: contact.id,
    warrantyStartDate: new Date('2026-01-01T00:00:00.000Z'), warrantyEndDate: new Date('2028-12-31T00:00:00.000Z'), updatedAt: now } })
  const act = await db.acceptanceAct.create({ data: { id: randomUUID(), projectId: project.id, number: 1, status: 'signed', signedAt: now, updatedAt: now } })
  await db.projectMember.create({ data: { id: randomUUID(), projectId: project.id, userId: installer.id, role: 'installer' } })
  const base = { projectId: project.id, caseType: 'WARRANTY' as const, reasonCode: 'DEFECT', description: 'Обнаружен дефект', discoveredAt: '2026-06-10', businessDate: '2026-06-10', acceptanceActId: act.id, responsibleUserId: installer.id,
    lines: [{ lineKind: 'ADDITIONAL_MATERIAL', amountKopecks: '12345', description: 'Замена материала' }] }
  const created = await claims.create(manager, base)
  assert.equal(created.number, 'CLM-2026-00001')
  assert.equal(created.operationStatus, 'DRAFT'); assert.equal(created.settlementStatus, 'PENDING')
  assert.equal(created.lines[0].status, 'DRAFT'); assert.equal(created.lines[0].amountKopecks, '12345')
  assert.equal(created.contactId, contact.id); assert.equal(created.Contact?.id, contact.id); assert.equal(created.AcceptanceAct?.id, act.id)
  assert.deepEqual(created.events.map(e => e.eventType), ['CREATED'])
  await assert.rejects(claims.create(manager, { ...base, discoveredAt: '2029-01-01', businessDate: '2029-01-01' }), error => status(error) === 409)
  await assert.rejects(claims.create(otherManager, { ...base, caseType: 'NON_WARRANTY' }), error => status(error) === 403)
  await assert.rejects(claims.create(accountant, { ...base, caseType: 'NON_WARRANTY' }), error => status(error) === 403)
  await assert.rejects(claims.create(manager, { ...base, responsibleUserId: otherManager.id }), error => status(error) === 400)
  await assert.rejects(claims.act(created.id,'assign',manager,{responsibleUserId:accountant.id}),error=>status(error)===400)
  await assert.rejects(claims.create(manager, base, async () => null), error => status(error) === 403)
  const draftAct = await db.acceptanceAct.create({ data: { id: randomUUID(), projectId: project.id, number: 2, status: 'draft', updatedAt: now } })
  await assert.rejects(claims.create(manager, { ...base, acceptanceActId: draftAct.id }), error => status(error) === 400)
  await assert.rejects(claims.get(created.id, otherManager), error => status(error) === 404)
  assert.equal((await claims.get(created.id, accountant)).id, created.id)
  assert.equal((await claims.list(otherManager)).totalCount, 0)
  assert.equal((await claims.list(manager, { page: 1, pageSize: 1 })).count, 1)
  await assert.rejects(claims.list(manager, { operationStatus: 'INVALID' }), error => status(error) === 400)

  const edited = await claims.updateDraft(created.id, manager, { description: 'Уточнённое описание дефекта' })
  assert.equal(edited.description, 'Уточнённое описание дефекта'); assert.equal(edited.version, 2)
  await assert.rejects(claims.updateDraft(created.id, otherManager, { description: 'Чужое изменение' }), error => status(error) === 404)
  const submitted = await claims.act(created.id, 'submit', manager, {})
  assert.equal(submitted.operationStatus, 'SUBMITTED'); assert.equal(submitted.lines[0].status, 'DRAFT')
  await assert.rejects(db.claimLine.update({ where: { id: created.lines[0].id }, data: { amountKopecks: 1n } }), /CLAIM_LINE_(?:IMMUTABLE|PARENT_EVENT_REQUIRED)/)
  await assert.rejects(db.claimCase.update({ where: { id: created.id }, data: { description: 'direct tamper', version: { increment: 1 } } }), /CLAIM_IMMUTABLE_STATE/)
  await assert.rejects(claims.updateDraft(created.id, manager, { description: 'После подачи нельзя' }), error => status(error) === 409)
  await assert.rejects(claims.act(created.id, 'approve', manager, {}), error => status(error) === 403)
  await assert.rejects(claims.act(created.id, 'approve', otherManager, {}), error => status(error) === 404)
  const approved = await claims.act(created.id, 'approve', director, { reason: 'Согласовано' })
  assert.equal(approved.operationStatus, 'APPROVED'); assert.equal(approved.approvedBy, director.id); assert.equal(approved.lines[0].status, 'APPROVED')
  assert.equal((await claims.act(created.id, 'start', installer, {})).operationStatus, 'IN_PROGRESS')
  assert.equal((await claims.act(created.id, 'resolve', installer, {})).operationStatus, 'RESOLVED')
  await assert.rejects(claims.act(created.id, 'close', director, {}), error => status(error) === 409)
  assert.equal((await claims.get(created.id, director)).operationStatus, 'RESOLVED')
  assert.deepEqual((await claims.get(created.id, director)).events.map(e => e.eventType), ['CREATED', 'UPDATED', 'SUBMITTED', 'APPROVED', 'STARTED', 'RESOLVED'])
  assert.deepEqual((await claims.get(created.id, director)).events.map(e => e.claimVersion), [1,2,3,4,5,6])
  await assert.rejects(db.claimEvent.create({ data: { id: randomUUID(), claimId: created.id, claimVersion: 6,
    eventType: 'RESOLVED', fromStatus: 'IN_PROGRESS', toStatus: 'RESOLVED', actorId: director.id } }), /CLAIM_EVENT_VERSION_INVALID/)

  const diagnostic = await claims.create(manager, { ...base, caseType: 'NON_WARRANTY', lines: [], acceptanceActId: undefined, responsibleUserId: undefined })
  assert.equal(diagnostic.settlementStatus, 'NOT_REQUIRED'); assert.equal(diagnostic.lines.length, 0)
  await claims.act(diagnostic.id, 'assign', manager, { responsibleUserId: installer.id })
  await claims.act(diagnostic.id, 'submit', manager, {})
  const diagApproved = await claims.act(diagnostic.id, 'approve', director, {})
  assert.equal(diagApproved.operationStatus, 'APPROVED')
  await claims.act(diagnostic.id, 'start', installer, {})
  await claims.act(diagnostic.id, 'resolve', installer, {})
  const closed = await claims.act(diagnostic.id, 'close', director, {})
  assert.equal(closed.operationStatus, 'CLOSED'); assert.equal(closed.closedBy, director.id)
  await assert.rejects(claims.act(diagnostic.id, 'start', installer, {}), error => status(error) === 409)
  await assert.rejects(claims.updateDraft(diagnostic.id, manager, { description: 'closed is read only' }), error => status(error) === 409)

  const raced = await claims.create(manager, { ...base, caseType: 'NON_WARRANTY', lines: [], acceptanceActId: undefined, responsibleUserId: installer.id })
  await claims.act(raced.id, 'submit', manager, {})
  const results = await Promise.allSettled([
    claims.act(raced.id, 'approve', director, {}),
    claims.act(raced.id, 'reject', director, { reason: 'Отказ по результатам рассмотрения' }),
  ])
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(results.filter(row => row.status === 'rejected' && status(row.reason) === 409).length, 1)
  const raceFinal = await claims.get(raced.id, director)
  assert.equal(raceFinal.events.filter(e => e.eventType === 'APPROVED' || e.eventType === 'REJECTED').length, 1)
  const cancellable = await claims.create(manager, { ...base, caseType: 'NON_WARRANTY' })
  await claims.act(cancellable.id,'submit',manager,{})
  await claims.act(cancellable.id,'approve',director,{})
  const cancelled = await claims.act(cancellable.id,'cancel',director,{ reason: 'Работы не требуются' })
  assert.equal(cancelled.operationStatus,'CANCELLED')
  assert.equal(cancelled.settlementStatus,'NOT_REQUIRED')
  assert.equal(cancelled.lines[0].status,'CANCELLED')
  const lineDraft = await claims.create(manager, { ...base, caseType:'NON_WARRANTY' })
  const originalLine = lineDraft.lines[0]
  const replaced = await claims.updateDraft(lineDraft.id,manager,{ lines: [
    { id: originalLine.id,lineKind:'ADDITIONAL_MATERIAL',amountKopecks:'15000',description:'Изменённая строка' },
    { lineKind:'ADDITIONAL_INSTALLATION',amountKopecks:'2000',description:'Новая строка' },
  ] })
  assert.equal(replaced.lines.find(line=>line.id===originalLine.id)?.amountKopecks,'15000')
  assert.equal(replaced.lines.filter(line=>line.status==='DRAFT').length,2)
  await assert.rejects(claims.updateDraft(lineDraft.id,manager,{lines:[{id:created.lines[0].id,lineKind:'ADDITIONAL_MATERIAL',
    amountKopecks:'1',description:'Чужая строка'}]}),error=>status(error)===400)
  const emptied = await claims.updateDraft(lineDraft.id,manager,{lines:[]})
  assert.equal(emptied.settlementStatus,'NOT_REQUIRED')
  assert.equal(emptied.lines.filter(line=>line.status==='CANCELLED').length,2)
  const nextContact = await db.contact.create({ data: { id: randomUUID(), type: 'company', companyName: 'Другой контакт проекта', updatedAt: now } })
  await db.project.update({ where: { id: project.id }, data: { contactId: nextContact.id } })
  assert.equal((await claims.get(created.id,director)).contactId,contact.id,'claim customer is immutable snapshot')
  await assert.rejects(db.claimCase.update({ where: { id: created.id }, data: { version: { increment: 1 }, description: 'tamper' } }), /CLAIM_IMMUTABLE_STATE/)

  const event = (await db.claimEvent.findFirstOrThrow({ where: { claimId: created.id } }))
  await assert.rejects(db.claimEvent.update({ where: { id: event.id }, data: { reason: 'tamper' } }), /append-only|23514/)
  await assert.rejects(db.claimEvent.delete({ where: { id: event.id } }), /append-only|23514/)
  await assert.rejects(db.claimCase.delete({ where: { id: diagnostic.id } }), /cannot be deleted|23514/)
  await assert.rejects(db.claimLine.delete({ where: { id: created.lines[0].id } }), /cannot be deleted|23514/)
  await assert.rejects(db.$executeRawUnsafe('TRUNCATE public."ClaimEvent"'), /append-only|23514/)
  await assert.rejects(db.claimCase.update({ where: { id: created.id }, data: { operationStatus: 'CLOSED' } }), /check|constraint|23514/i)
  console.log('D2A_CREATE_ASSIGN_REVIEW_PASS: draft/edit, assign, submit, independent director approve/reject, read-only closed/rejected, history events')
  console.log('D2A_STATUS_SPLIT_PASS: operationStatus independent settlementStatus; PENDING with lines blocks CLOSED (409 + DB CHECK); NOT_REQUIRED diagnostic closes')
  console.log('D2A_RBAC_SCOPE_PASS: manager own project/member, outsider 404, accountant read-only, creator cannot review, installer responsible can start/resolve, director closes')
  console.log('D2A_HISTORY_IMMUTABLE_PASS: ClaimEvent UPDATE/DELETE/TRUNCATE and ClaimCase/ClaimLine DELETE rejected by PostgreSQL triggers')
  console.log('D2A_CONCURRENCY_PASS: two concurrent review actions on one version yield one winner and one 409; one history event')
  console.log('D2A_INTEGRITY_PASS: versioned event coupling, immutable customer identity, draft-act denial, terminal cancellation and paginated scope')
}
main().catch(error => { console.error('FIN-D.2A claims verification failed:', error instanceof Error ? error.name : 'unknown', error instanceof Error ? error.message.slice(0, 1200) : ''); process.exitCode = 1 })
  .finally(() => db.$disconnect())
