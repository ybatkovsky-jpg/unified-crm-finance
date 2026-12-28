/** Run before and after the 133->134 migration on the same disposable database. */
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { claims } from '@/lib/db/claims'
import { disconnectPrisma } from '@/lib/db/prisma'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1','localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const at = new Date('2026-12-27T06:00:00.000Z')
const userId = 'd2a-upgrade-user', projectId = 'd2a-upgrade-project', contactId = 'd2a-upgrade-contact'
const claimId = 'd2a-upgrade-claim', eventId = 'd2a-upgrade-event', lineId = 'd2a-upgrade-line'

async function before() {
  await db.user.create({ data: { id: userId,email:'d2a-upgrade@invalid',name:'Legacy manager',passwordHash:'no-login',updatedAt:at } })
  await db.role.create({ data: { id:'d2a-upgrade-role',code:'manager_designer',name:'Manager',updatedAt:at } })
  await db.userRole.create({ data: { userId,roleId:'d2a-upgrade-role' } })
  await db.contact.create({ data: { id:contactId,type:'company',companyName:'Original customer',updatedAt:at } })
  await db.project.create({ data: { id:projectId,externalNumber:'D2A-UPGRADE',name:'Legacy project',contactId,managerId:userId,updatedAt:at } })
  await db.$executeRaw`INSERT INTO "ClaimCase" (id,number,"projectId","caseType","reasonCode",description,"discoveredAt","businessDate",
    "operationStatus","settlementStatus","createdBy","updatedAt")
    VALUES(${claimId},'CLM-2026-00001',${projectId},'NON_WARRANTY','LEGACY','Historical draft','2026-12-27','2026-12-27','DRAFT','PENDING',${userId},${at})`
  await db.$executeRaw`INSERT INTO "ClaimLine" (id,"claimId","lineKind","amountKopecks",description,"updatedAt")
    VALUES(${lineId},${claimId},'ADDITIONAL_MATERIAL',12345,'Historical line',${at})`
  await db.$executeRaw`INSERT INTO "ClaimEvent" (id,"claimId","eventType","toStatus","actorId",reason)
    VALUES(${eventId},${claimId},'CREATED','DRAFT',${userId},'Historical event')`
  console.log('D2A upgrade fixture: schema133 historical claim/line/event created')
}

async function after() {
  const claim = await db.claimCase.findUniqueOrThrow({ where:{id:claimId},include:{Lines:true,Events:true} })
  assert.equal(claim.contactId,contactId)
  assert.equal(claim.mutationTxid,null)
  assert.equal(claim.description,'Historical draft')
  assert.equal(claim.Lines[0].id,lineId)
  assert.equal(claim.Lines[0].amountKopecks,12345n)
  assert.equal(claim.Events[0].id,eventId)
  assert.equal(claim.Events[0].reason,'Historical event')
  assert.equal(claim.Events[0].claimVersion,null)
  const updated = await claims.updateDraft(claimId,{id:userId,email:'d2a-upgrade@invalid',name:'Legacy manager',
    roleCodes:['manager_designer'],isActive:true},{description:'Updated after migration',expectedVersion:1})
  assert.equal(updated.version,2)
  assert.equal(updated.events.find(e=>e.id===eventId)?.claimVersion,null)
  assert.equal(updated.events.find(e=>e.eventType==='UPDATED')?.claimVersion,2)
  console.log('D2A filled 133->134 upgrade PASS: original claim/amount/history unchanged, customer snapshot added, new versioned event valid')
}

const phase = process.argv[2]
assert(phase==='before'||phase==='after','choose before or after')
;(phase==='before' ? before() : after()).catch(error=>{
  console.error('D2A upgrade verification failed:',error instanceof Error ? error.message.slice(0,300) : 'unknown')
  process.exitCode=1
}).finally(async()=>{ await db.$disconnect(); await disconnectPrisma() })
