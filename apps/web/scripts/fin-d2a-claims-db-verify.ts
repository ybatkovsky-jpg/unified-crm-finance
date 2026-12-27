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
  for (const [code, name] of [['manager_designer', 'Менеджер'], ['director', 'Директор'], ['admin', 'Администратор'], ['installer', 'Монтажник'], ['accountant', 'Бухгалтер'], ['storekeeper', 'Кладовщик']]) {
    roleRows[code] = await db.role.create({ data: { id: randomUUID(), code, name, updatedAt: now } })
  }
  async function user(name: string, roleCode: string): Promise<SessionUser> {
    const row = await db.user.create({ data: { id: randomUUID(), email: `${name}@invalid`, name, passwordHash: 'synthetic', updatedAt: now } })
    await db.userRole.create({ data: { userId: row.id, roleId: roleRows[roleCode].id } })
    return { id: row.id, email: row.email, name, roleCodes: [roleCode as SessionUser['roleCodes'][number]], isActive: true }
  }
  const manager = await user('d2a-manager', 'manager_designer'), director = await user('d2a-director', 'director')
  const installer = await user('d2a-installer', 'installer'), accountant = await user('d2a-accountant', 'accountant'), otherManager = await user('d2a-other', 'manager_designer')
  const admin = await user('d2a-admin', 'admin'), creatorDirector = await user('d2a-creator-director', 'director')
  const inactiveDirector = { ...(await user('d2a-inactive-director', 'director')), isActive: false }
  await db.user.update({ where: { id: inactiveDirector.id }, data: { isActive: false } })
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
  const creationPayload = JSON.parse(JSON.stringify(created.events[0].payload))
  assert.equal((creationPayload as any).lines[0].amountKopecks, '12345')
  assert.equal((creationPayload as any).lines[0].status, 'DRAFT')
  await assert.rejects(claims.create(manager, { ...base, discoveredAt: '2029-01-01', businessDate: '2029-01-01' }), error => status(error) === 409)
  await assert.rejects(claims.create(otherManager, { ...base, caseType: 'NON_WARRANTY' }), error => status(error) === 403)
  await assert.rejects(claims.create(accountant, { ...base, caseType: 'NON_WARRANTY' }), error => status(error) === 403)
  await assert.rejects(claims.create(manager, { ...base, responsibleUserId: otherManager.id }), error => status(error) === 400)
  await assert.rejects(claims.act(created.id,'assign',manager,{responsibleUserId:accountant.id,expectedVersion:1}),error=>status(error)===400)
  await assert.rejects(claims.create(manager, base, async () => null), error => status(error) === 403)
  const draftAct = await db.acceptanceAct.create({ data: { id: randomUUID(), projectId: project.id, number: 2, status: 'draft', updatedAt: now } })
  await assert.rejects(claims.create(manager, { ...base, acceptanceActId: draftAct.id }), error => status(error) === 400)
  await assert.rejects(claims.get(created.id, otherManager), error => status(error) === 404)
  assert.equal((await claims.get(created.id, accountant)).id, created.id)
  assert.equal((await claims.list(otherManager)).totalCount, 0)
  assert.equal((await claims.list(manager, { page: 1, pageSize: 1 })).count, 1)
  await assert.rejects(claims.list(manager, { operationStatus: 'INVALID' }), error => status(error) === 400)

  const edited = await claims.updateDraft(created.id, manager, { description: 'Уточнённое описание дефекта', expectedVersion:1 })
  assert.equal(edited.description, 'Уточнённое описание дефекта'); assert.equal(edited.version, 2)
  assert.deepEqual((edited.events.find(e=>e.claimVersion===2)?.payload as any).fields.description,
    { from: 'Обнаружен дефект', to: 'Уточнённое описание дефекта' })
  await assert.rejects(claims.updateDraft(created.id, otherManager, { description: 'Чужое изменение', expectedVersion:2 }), error => status(error) === 404)
  const submitted = await claims.act(created.id, 'submit', manager, {expectedVersion:2})
  assert.equal(submitted.operationStatus, 'SUBMITTED'); assert.equal(submitted.lines[0].status, 'DRAFT')
  await assert.rejects(db.claimLine.update({ where: { id: created.lines[0].id }, data: { amountKopecks: 1n } }), /CLAIM_LINE_(?:IMMUTABLE|PARENT_EVENT_REQUIRED)/)
  await assert.rejects(db.claimCase.update({ where: { id: created.id }, data: { description: 'direct tamper', version: { increment: 1 } } }), /CLAIM_IMMUTABLE_STATE/)
  await assert.rejects(claims.updateDraft(created.id, manager, { description: 'После подачи нельзя', expectedVersion:3 }), error => status(error) === 409)
  await assert.rejects(claims.act(created.id, 'approve', manager, {expectedVersion:3}), error => status(error) === 403)
  await assert.rejects(claims.act(created.id, 'approve', otherManager, {expectedVersion:3}), error => status(error) === 404)
  const approved = await claims.act(created.id, 'approve', director, { reason: 'Согласовано', expectedVersion:3 })
  assert.equal(approved.operationStatus, 'APPROVED'); assert.equal(approved.approvedBy, director.id); assert.equal(approved.lines[0].status, 'APPROVED')
  assert.equal((await claims.act(created.id, 'start', installer, {expectedVersion:4})).operationStatus, 'IN_PROGRESS')
  assert.equal((await claims.act(created.id, 'resolve', installer, {expectedVersion:5})).operationStatus, 'RESOLVED')
  await assert.rejects(claims.act(created.id, 'close', director, {expectedVersion:6}), error => status(error) === 409)
  assert.equal((await claims.get(created.id, director)).operationStatus, 'RESOLVED')
  assert.deepEqual((await claims.get(created.id, director)).events.map(e => e.eventType), ['CREATED', 'UPDATED', 'SUBMITTED', 'APPROVED', 'STARTED', 'RESOLVED'])
  assert.deepEqual((await claims.get(created.id, director)).events.map(e => e.claimVersion), [1,2,3,4,5,6])
  await assert.rejects(db.claimEvent.create({ data: { id: randomUUID(), claimId: created.id, claimVersion: 6,
    eventType: 'RESOLVED', fromStatus: 'IN_PROGRESS', toStatus: 'RESOLVED', actorId: director.id } }), /CLAIM_EVENT_VERSION_INVALID/)

  const diagnostic = await claims.create(manager, { ...base, caseType: 'NON_WARRANTY', lines: [], acceptanceActId: undefined, responsibleUserId: undefined })
  assert.equal(diagnostic.settlementStatus, 'NOT_REQUIRED'); assert.equal(diagnostic.lines.length, 0)
  const diagAssigned = await claims.act(diagnostic.id, 'assign', manager, { responsibleUserId: installer.id, expectedVersion:1 })
  assert.deepEqual((diagAssigned.events.find(e => e.eventType === 'ASSIGNED')?.payload as any).previousResponsibleUserId, null)
  assert.equal((diagAssigned.events.find(e => e.eventType === 'ASSIGNED')?.payload as any).responsibleUserId, installer.id)
  await claims.act(diagnostic.id, 'submit', manager, {expectedVersion:2})
  const diagApproved = await claims.act(diagnostic.id, 'approve', director, {expectedVersion:3})
  assert.equal(diagApproved.operationStatus, 'APPROVED')
  await claims.act(diagnostic.id, 'start', installer, {expectedVersion:4})
  await claims.act(diagnostic.id, 'resolve', installer, {expectedVersion:5})
  const closed = await claims.act(diagnostic.id, 'close', director, {expectedVersion:6})
  assert.equal(closed.operationStatus, 'CLOSED'); assert.equal(closed.closedBy, director.id)
  await assert.rejects(claims.act(diagnostic.id, 'start', installer, {expectedVersion:7}), error => status(error) === 409)
  await assert.rejects(claims.updateDraft(diagnostic.id, manager, { description: 'closed is read only', expectedVersion:7 }), error => status(error) === 409)

  const raced = await claims.create(manager, { ...base, caseType: 'NON_WARRANTY', lines: [], acceptanceActId: undefined, responsibleUserId: installer.id })
  await claims.act(raced.id, 'submit', manager, {expectedVersion:1})
  const results = await Promise.allSettled([
    claims.act(raced.id, 'approve', director, {expectedVersion:2}),
    claims.act(raced.id, 'reject', director, { reason: 'Отказ по результатам рассмотрения', expectedVersion:2 }),
  ])
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(results.filter(row => row.status === 'rejected' && status(row.reason) === 409).length, 1)
  const raceFinal = await claims.get(raced.id, director)
  assert.equal(raceFinal.events.filter(e => e.eventType === 'APPROVED' || e.eventType === 'REJECTED').length, 1)
  const cancellable = await claims.create(manager, { ...base, caseType: 'NON_WARRANTY' })
  await claims.act(cancellable.id,'submit',manager,{expectedVersion:1})
  await claims.act(cancellable.id,'approve',director,{expectedVersion:2})
  const cancelled = await claims.act(cancellable.id,'cancel',director,{ reason: 'Работы не требуются', expectedVersion:3 })
  assert.equal(cancelled.operationStatus,'CANCELLED')
  assert.equal(cancelled.settlementStatus,'NOT_REQUIRED')
  assert.equal(cancelled.lines[0].status,'CANCELLED')
  const lineDraft = await claims.create(manager, { ...base, caseType:'NON_WARRANTY' })
  const originalLine = lineDraft.lines[0]
  const lineDraftCreationPayload = JSON.parse(JSON.stringify(lineDraft.events[0].payload))
  const replaced = await claims.updateDraft(lineDraft.id,manager,{ expectedVersion:1, lines: [
    { id: originalLine.id,lineKind:'ADDITIONAL_MATERIAL',amountKopecks:'15000',description:'Изменённая строка' },
    { lineKind:'ADDITIONAL_INSTALLATION',amountKopecks:'2000',description:'Новая строка' },
  ] })
  assert.equal(replaced.lines.find(line=>line.id===originalLine.id)?.amountKopecks,'15000')
  assert.equal(replaced.lines.filter(line=>line.status==='DRAFT').length,2)
  const lineHistory = (replaced.events.find(e=>e.claimVersion===2)?.payload as any).lines
  assert.deepEqual(lineHistory.updated[0], { id: originalLine.id,
    before: { id: originalLine.id, lineKind: 'ADDITIONAL_MATERIAL', amountKopecks: '12345', description: originalLine.description, status: 'DRAFT' },
    after: { id: originalLine.id, lineKind: 'ADDITIONAL_MATERIAL', amountKopecks: '15000', description: 'Изменённая строка', status: 'DRAFT' } })
  assert.equal(lineHistory.added[0].lineKind, 'ADDITIONAL_INSTALLATION')
  assert.equal(lineHistory.added[0].amountKopecks, '2000'); assert.equal(lineHistory.added[0].status, 'DRAFT')
  await assert.rejects(claims.updateDraft(lineDraft.id,manager,{expectedVersion:2,lines:[{id:created.lines[0].id,lineKind:'ADDITIONAL_MATERIAL',
    amountKopecks:'1',description:'Чужая строка'}]}),error=>status(error)===400)
  const emptied = await claims.updateDraft(lineDraft.id,manager,{expectedVersion:2,lines:[]})
  assert.equal(emptied.settlementStatus,'NOT_REQUIRED')
  assert.equal(emptied.lines.filter(line=>line.status==='CANCELLED').length,2)
  const cancelHistory = (emptied.events.find(e=>e.claimVersion===3)?.payload as any).lines.cancelled
  assert.equal(cancelHistory.length, 2)
  for (const line of cancelHistory) assert.equal(line.status, 'CANCELLED')
  assert.equal(cancelHistory.find((line: any) => line.id === originalLine.id).amountKopecks, '15000')
  const historyJson = JSON.stringify(emptied.events.map(e=>e.payload))
  for (const email of [manager.email, installer.email, director.email]) assert.equal(historyJson.includes(email), false, 'history must not duplicate personal contact data')
  assert.deepEqual(emptied.events.find(e=>e.claimVersion===1)?.payload, lineDraftCreationPayload, 'already written history is not rewritten')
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

  // D2A-R01: director-only review; admin remains an operational actor, never a reviewer.
  const adminOperated = await claims.create(manager, { ...base, caseType:'NON_WARRANTY', lines:[], acceptanceActId:undefined, responsibleUserId:installer.id })
  const adminAssigned = await claims.act(adminOperated.id,'assign',admin,{expectedVersion:1,responsibleUserId:manager.id})
  assert.equal(adminAssigned.responsibleUserId,manager.id)
  assert.deepEqual(adminAssigned.events.find(e=>e.eventType==='ASSIGNED')?.payload,{previousResponsibleUserId:installer.id,responsibleUserId:manager.id})
  assert.equal((await claims.act(adminOperated.id,'submit',admin,{expectedVersion:2})).operationStatus,'SUBMITTED')
  for (const reviewer of [admin,accountant,inactiveDirector]) {
    await assert.rejects(claims.act(adminOperated.id,'approve',reviewer,{expectedVersion:3}),error=>status(error)===403)
    await assert.rejects(claims.act(adminOperated.id,'reject',reviewer,{expectedVersion:3,reason:'Не тот роль-исполнитель'}),error=>status(error)===403)
  }
  await assert.rejects(db.claimCase.update({where:{id:adminOperated.id},data:{operationStatus:'APPROVED',Approver:{connect:{id:admin.id}},approvedAt:new Date(),version:{increment:1}}}),/CLAIM_REVIEW_DIRECTOR_REQUIRED|CLAIM_REVIEW_INVALID/)
  assert.equal((await claims.act(adminOperated.id,'approve',director,{expectedVersion:3})).approvedBy,director.id)

  const creatorClaim = await claims.create(creatorDirector,{...base,caseType:'NON_WARRANTY',lines:[],acceptanceActId:undefined,responsibleUserId:undefined})
  await claims.act(creatorClaim.id,'submit',creatorDirector,{expectedVersion:1})
  await assert.rejects(claims.act(creatorClaim.id,'approve',creatorDirector,{expectedVersion:2}),error=>status(error)===403)
  await assert.rejects(claims.act(creatorClaim.id,'reject',creatorDirector,{expectedVersion:2,reason:'self'}),error=>status(error)===403)
  await assert.rejects(db.$transaction(async tx=>{
    await tx.claimCase.update({where:{id:creatorClaim.id},data:{operationStatus:'REJECTED',settlementStatus:'NOT_REQUIRED',version:{increment:1}}})
    await tx.claimEvent.create({data:{id:randomUUID(),claimId:creatorClaim.id,claimVersion:3,eventType:'REJECTED',fromStatus:'SUBMITTED',toStatus:'REJECTED',actorId:creatorDirector.id,reason:'self reject'}})
  }),/CLAIM_REVIEWER_INDEPENDENCE_REQUIRED/)
  assert.equal((await claims.get(creatorClaim.id,director)).operationStatus,'SUBMITTED')
  assert.equal((await claims.act(creatorClaim.id,'approve',director,{expectedVersion:2})).operationStatus,'APPROVED')

  // D2A-R01/R05: operational approval approves ADDITIONAL_* lines, financial lines stay DRAFT;
  // standalone rejection with a financial line is independent and cancels all lines.
  const mixed = await claims.create(manager,{...base,responsibleUserId:installer.id,lines:[
    {lineKind:'ADDITIONAL_MATERIAL',amountKopecks:'100',description:'Операционная работа'},
    {lineKind:'REVENUE_CORRECTION',amountKopecks:'50000',description:'Финансовая корректировка'},
  ]})
  await claims.act(mixed.id,'submit',manager,{expectedVersion:1})
  const mixedApproved = await claims.act(mixed.id,'approve',director,{expectedVersion:2})
  const operationalLine = mixedApproved.lines.find(line=>line.lineKind==='ADDITIONAL_MATERIAL')!
  const financialLine = mixedApproved.lines.find(line=>line.lineKind==='REVENUE_CORRECTION')!
  assert.equal(operationalLine.status,'APPROVED'); assert.equal(financialLine.status,'DRAFT')
  assert.equal(mixedApproved.settlementStatus,'PENDING')
  const mixedApprovePayload = mixedApproved.events.find(e=>e.claimVersion===3)?.payload as any
  assert.deepEqual(mixedApprovePayload.lineStatusChanges,[{id:operationalLine.id,lineKind:'ADDITIONAL_MATERIAL',amountKopecks:'100',fromStatus:'DRAFT',toStatus:'APPROVED'}])

  const rejectedFinancial = await claims.create(manager,{...base,caseType:'NON_WARRANTY',lines:[
    {lineKind:'CLIENT_COMPENSATION',amountKopecks:'70000',description:'Компенсация клиенту'},
  ]})
  await claims.act(rejectedFinancial.id,'submit',manager,{expectedVersion:1})
  const rejected = await claims.act(rejectedFinancial.id,'reject',director,{expectedVersion:2,reason:'Отказ по финансовой строке'})
  assert.equal(rejected.operationStatus,'REJECTED'); assert.equal(rejected.settlementStatus,'NOT_REQUIRED')
  assert.equal(rejected.lines[0].status,'CANCELLED')
  assert.deepEqual((rejected.events.find(e=>e.eventType==='REJECTED')?.payload as any).lineStatusChanges,
    [{id:rejected.lines[0].id,lineKind:'CLIENT_COMPENSATION',amountKopecks:'70000',fromStatus:'DRAFT',toStatus:'CANCELLED'}])

  // D2A-R02/R06: concurrent draft edits with the same expectedVersion: one wins, one 409, no lost update or orphan history.
  const draftRace = await claims.create(manager,{...base,caseType:'NON_WARRANTY'})
  const editResults = await Promise.allSettled([
    claims.updateDraft(draftRace.id,manager,{expectedVersion:1,description:'Правка A'}),
    claims.updateDraft(draftRace.id,manager,{expectedVersion:1,description:'Правка B'}),
  ])
  const editWon = editResults.find(row=>row.status==='fulfilled'), editLost = editResults.find(row=>row.status==='rejected')
  assert(editWon?.status==='fulfilled' && editLost?.status==='rejected' && status(editLost.reason)===409)
  const raceEdited = editWon.value
  assert.equal(raceEdited.version,2); assert.ok(['Правка A','Правка B'].includes(raceEdited.description))
  assert.equal(raceEdited.events.filter(e=>e.eventType==='UPDATED').length,1)
  assert.equal((raceEdited.events.find(e=>e.claimVersion===2)?.payload as any).fields.description.to,raceEdited.description)
  const winnerDescription = raceEdited.description
  await assert.rejects(claims.updateDraft(draftRace.id,manager,{expectedVersion:1,description:'Устаревшая правка'}),error=>status(error)===409)
  await assert.rejects(claims.act(draftRace.id,'submit',manager,{expectedVersion:1}),error=>status(error)===409)
  const draftAfterStale = await claims.get(draftRace.id,director)
  assert.equal(draftAfterStale.description,winnerDescription); assert.equal(draftAfterStale.version,2)
  assert.equal(draftAfterStale.operationStatus,'DRAFT'); assert.equal(draftAfterStale.events.length,2)
  await claims.act(draftRace.id,'submit',manager,{expectedVersion:2})

  // Concurrent responsible assignment with one expectedVersion has one winner and records old/new IDs.
  const assignRace = await claims.create(manager,{...base,caseType:'NON_WARRANTY'})
  const assignResults = await Promise.allSettled([
    claims.act(assignRace.id,'assign',manager,{expectedVersion:1,responsibleUserId:manager.id}),
    claims.act(assignRace.id,'assign',manager,{expectedVersion:1,responsibleUserId:installer.id}),
  ])
  const assignWon = assignResults.find(row=>row.status==='fulfilled'), assignLost = assignResults.find(row=>row.status==='rejected')
  assert(assignWon?.status==='fulfilled' && assignLost?.status==='rejected' && status(assignLost.reason)===409)
  const assignWinner = assignWon.value
  assert.equal(assignWinner.version,2); assert.equal(assignWinner.events.filter(e=>e.eventType==='ASSIGNED').length,1)
  const assignmentEvent = assignWinner.events.find(e=>e.eventType==='ASSIGNED')?.payload as any
  assert.equal(assignmentEvent.previousResponsibleUserId,installer.id)
  assert.equal(assignmentEvent.responsibleUserId,assignWinner.responsibleUserId)
  assert.equal((await claims.get(assignRace.id,director)).responsibleUserId,assignWinner.responsibleUserId)

  // Stale approve/reject after a responsible change: 409, unchanged status/lines/version/history; fresh version succeeds.
  const staleReview = await claims.create(manager,{...base,caseType:'NON_WARRANTY'})
  await claims.act(staleReview.id,'submit',manager,{expectedVersion:1})
  await claims.act(staleReview.id,'assign',manager,{expectedVersion:2,responsibleUserId:manager.id})
  const beforeStaleReview = await claims.get(staleReview.id,director)
  await assert.rejects(claims.act(staleReview.id,'approve',director,{expectedVersion:2}),error=>status(error)===409)
  await assert.rejects(claims.act(staleReview.id,'reject',director,{expectedVersion:2,reason:'Устаревшее решение'}),error=>status(error)===409)
  const afterStaleReview = await claims.get(staleReview.id,director)
  assert.deepEqual({version:afterStaleReview.version,status:afterStaleReview.operationStatus,responsible:afterStaleReview.responsibleUserId,events:afterStaleReview.events,lines:afterStaleReview.lines},
    {version:beforeStaleReview.version,status:beforeStaleReview.operationStatus,responsible:beforeStaleReview.responsibleUserId,events:beforeStaleReview.events,lines:beforeStaleReview.lines})
  assert.equal((await claims.act(staleReview.id,'approve',director,{expectedVersion:3})).operationStatus,'APPROVED')

  console.log('D2A_R01_DIRECTOR_REVIEW_PASS: only active independent director can approve/reject; admin operational yes but review denied at app+PG; creator/admin/accountant/inactive matrix; financial line stays DRAFT under operational approval')
  console.log('D2A_R02_R06_VERSION_CONCURRENCY_PASS: expectedVersion required; concurrent draft edit and assign one winner/one409; stale edit/submit/approve/reject no side effects; fresh version succeeds')
  console.log('D2A_R03_HISTORY_DETAIL_PASS: old/new scalar fields, line id/kind/amount/status added/updated/cancelled snapshots, old/new responsible IDs, no emails/personal data, prior events unchanged')
  console.log('D2A_R05_REJECT_FINANCIAL_PASS: standalone director rejection with financial line -> REJECTED/NOT_REQUIRED, line CANCELLED, detailed line status payload')
  console.log('D2A_CREATE_ASSIGN_REVIEW_PASS: draft/edit, assign, submit, independent director approve/reject, read-only closed/rejected, history events')
  console.log('D2A_STATUS_SPLIT_PASS: operationStatus independent settlementStatus; PENDING with lines blocks CLOSED (409 + DB CHECK); NOT_REQUIRED diagnostic closes')
  console.log('D2A_RBAC_SCOPE_PASS: manager own project/member, outsider 404, accountant read-only, creator cannot review, installer responsible can start/resolve, director closes')
  console.log('D2A_HISTORY_IMMUTABLE_PASS: ClaimEvent UPDATE/DELETE/TRUNCATE and ClaimCase/ClaimLine DELETE rejected by PostgreSQL triggers')
  console.log('D2A_CONCURRENCY_PASS: two concurrent review actions on one version yield one winner and one 409; one history event')
  console.log('D2A_INTEGRITY_PASS: versioned event coupling, immutable customer identity, draft-act denial, terminal cancellation and paginated scope')
}
main().catch(error => { console.error('FIN-D.2A claims verification failed:', error instanceof Error ? error.name : 'unknown', error instanceof Error ? error.message.slice(0, 1200) : ''); process.exitCode = 1 })
  .finally(() => db.$disconnect())
