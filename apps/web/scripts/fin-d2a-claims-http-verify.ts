/** Actual Next HTTP/RBAC/version/history workflow on an isolated local database and server. */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'

const database = new URL(process.env.DATABASE_URL ?? '')
const base = new URL(process.env.FIN_D2A_HTTP_URL ?? '')
assert(['127.0.0.1','localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname))
assert(['127.0.0.1','localhost'].includes(base.hostname) && base.protocol==='http:')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const now = new Date()
const password = randomBytes(24).toString('hex')

async function request(path: string, method: string, cookie: string | null, body?: unknown) {
  const response = await fetch(new URL(path,base), { method, redirect:'manual',
    headers: { ...(cookie ? { Cookie:cookie } : {}), ...(body === undefined ? {} : { 'Content-Type':'application/json' }) },
    ...(body === undefined ? {} : { body:JSON.stringify(body) }) })
  const data = await response.json().catch(()=>null)
  return { status:response.status,data,headers:response.headers }
}
async function rawRequest(path: string, method: string, cookie: string, raw: string) {
  const response = await fetch(new URL(path,base), { method, redirect:'manual', headers: { Cookie:cookie, 'Content-Type':'application/json' }, body:raw })
  const data = await response.json().catch(()=>null)
  return { status:response.status,data }
}
async function login(email: string) {
  const response = await request('/api/auth/login','POST',null,{email,password})
  assert.equal(response.status,200,'fixture login')
  const cookie = response.headers.get('set-cookie')?.match(/pro_session=[^;]+/)?.[0]
  assert(cookie,'session cookie issued')
  return cookie
}
async function main() {
  const actors = new Map<string,{id:string;email:string;cookie:string}>()
  const hash = await hashPassword(password)
  for (const [name,code] of [['manager','manager_designer'],['director','director'],['admin','admin'],['installer','installer'],['accountant','accountant'],['other','manager_designer']]) {
    const role = await db.role.upsert({ where:{code},update:{},create:{id:randomUUID(),code,name:code,updatedAt:now} })
    const email = 'd2a-http-'+name+'@invalid'
    const user = await db.user.create({data:{id:randomUUID(),email,name,passwordHash:hash,updatedAt:now}})
    await db.userRole.create({data:{userId:user.id,roleId:role.id}})
    actors.set(name,{id:user.id,email,cookie:await login(email)})
  }
  const manager=actors.get('manager')!,director=actors.get('director')!,admin=actors.get('admin')!,installer=actors.get('installer')!,accountant=actors.get('accountant')!,other=actors.get('other')!
  const contact=await db.contact.create({ data:{id:randomUUID(),type:'company',companyName:'Клиент проверки',updatedAt:now} })
  const project=await db.project.create({data:{id:randomUUID(),externalNumber:'D2A-HTTP',name:'HTTP claim fixture',managerId:manager.id,
    contactId:contact.id,updatedAt:now}})
  await db.projectMember.create({data:{id:randomUUID(),projectId:project.id,userId:installer.id,role:'installer'}})
  const date=now.toISOString().slice(0,10)
  const payload={projectId:project.id,caseType:'NON_WARRANTY',reasonCode:'DEFECT',description:'Проверка рекламации',discoveredAt:date,
    responsibleUserId:installer.id,lines:[{lineKind:'ADDITIONAL_MATERIAL',amountKopecks:'15000',description:'Замена детали'}]}
  assert.equal((await request('/api/claims','POST',accountant.cookie,payload)).status,403)
  assert.equal((await request('/api/claims','POST',other.cookie,payload)).status,403)
  const created=await request('/api/claims','POST',manager.cookie,payload)
  assert.equal(created.status,201)
  assert.equal(created.data.data.contactId,contact.id)
  assert.equal(created.data.data.lines[0].amountKopecks,'15000')
  assert.equal(created.data.data.mutationTxid,undefined)
  const id=created.data.data.id
  assert.equal((await request('/api/claims/'+id,'GET',other.cookie)).status,404)
  assert.equal((await request('/api/claims?operationStatus=BAD','GET',manager.cookie)).status,400)
  const list=await request('/api/claims?page=1&pageSize=1','GET',manager.cookie)
  assert.equal(list.status,200);assert.equal(list.data.count,1);assert.equal(list.data.totalCount,1)

  // D2A-R04: malformed JSON action is 400 and leaves state/history untouched.
  const beforeBad = await request('/api/claims/'+id,'GET',manager.cookie)
  const malformed = await rawRequest('/api/claims/'+id+'/submit','POST',manager.cookie,'{"expectedVersion":1,')
  assert.equal(malformed.status,400)
  const arrayBody = await rawRequest('/api/claims/'+id+'/submit','POST',manager.cookie,'[]')
  assert.equal(arrayBody.status,400)
  const afterBad = await request('/api/claims/'+id,'GET',manager.cookie)
  assert.deepEqual(afterBad.data.data,beforeBad.data.data)
  assert.equal((await request('/api/claims/'+id,'PATCH',manager.cookie,{description:'Нет версии'})).status,400)
  assert.equal((await request('/api/claims/'+id,'PATCH',manager.cookie,{description:'Устаревшая версия',expectedVersion:99})).status,409)
  assert.deepEqual((await request('/api/claims/'+id,'GET',manager.cookie)).data.data,beforeBad.data.data)

  // D2A-R02/R06 HTTP: two concurrent draft edits with the same viewed version; one wins, loser gets 409.
  const raceCreated=await request('/api/claims','POST',manager.cookie,{...payload,description:'Черновик для гонки'})
  assert.equal(raceCreated.status,201)
  const raceId=raceCreated.data.data.id
  const raceResults=await Promise.all([
    request('/api/claims/'+raceId,'PATCH',manager.cookie,{expectedVersion:1,description:'HTTP правка A'}),
    request('/api/claims/'+raceId,'PATCH',manager.cookie,{expectedVersion:1,description:'HTTP правка B'}),
  ])
  assert.deepEqual(raceResults.map(row=>row.status).sort(),[200,409])
  const raceWinner=raceResults.find(row=>row.status===200)!
  const raceDetail=await request('/api/claims/'+raceId,'GET',manager.cookie)
  assert.equal(raceDetail.data.data.version,2)
  assert.equal(raceDetail.data.data.description,raceWinner.data.data.description)
  assert.equal(raceDetail.data.data.events.length,2)
  assert.equal(raceDetail.data.data.events.filter((event:any)=>event.eventType==='UPDATED').length,1)
  assert.equal((await request('/api/claims/'+raceId+'/submit','POST',manager.cookie,{expectedVersion:1})).status,409)
  assert.equal((await request('/api/claims/'+raceId,'GET',manager.cookie)).data.data.operationStatus,'DRAFT')

  // D2A-R03: rich line edit history with before/after amounts/kind/status.
  const patch=await request('/api/claims/'+id,'PATCH',manager.cookie,{expectedVersion:1,lines:[{id:created.data.data.lines[0].id,
    lineKind:'ADDITIONAL_MATERIAL',amountKopecks:'20000',description:'Уточнённая сумма'}]})
  assert.equal(patch.status,200);assert.equal(patch.data.data.lines[0].amountKopecks,'20000')
  const updatedLineHistory=patch.data.data.events.find((event:any)=>event.claimVersion===2).payload.lines.updated[0]
  assert.equal(updatedLineHistory.id,created.data.data.lines[0].id)
  assert.equal(updatedLineHistory.before.amountKopecks,'15000');assert.equal(updatedLineHistory.after.amountKopecks,'20000')
  assert.equal(updatedLineHistory.before.lineKind,'ADDITIONAL_MATERIAL');assert.equal(updatedLineHistory.after.status,'DRAFT')

  assert.equal((await request('/api/claims/'+id+'/submit','POST',manager.cookie,{expectedVersion:1})).status,409)
  assert.equal((await request('/api/claims/'+id,'GET',manager.cookie)).data.data.operationStatus,'DRAFT')
  assert.equal((await request('/api/claims/'+id+'/submit','POST',manager.cookie,{expectedVersion:2})).status,200)
  assert.equal((await request('/api/claims/'+id+'/approve','POST',admin.cookie,{expectedVersion:3})).status,403)
  assert.equal((await request('/api/claims/'+id+'/reject','POST',admin.cookie,{expectedVersion:3,reason:'admin reject'})).status,403)
  assert.equal((await request('/api/claims/'+id+'/approve','POST',accountant.cookie,{expectedVersion:3})).status,403)
  assert.equal((await request('/api/claims/'+id+'/approve','POST',manager.cookie,{expectedVersion:3})).status,403)
  assert.equal((await request('/api/claims/'+id+'/approve','POST',director.cookie,{expectedVersion:3})).status,200)
  assert.equal((await request('/api/claims/'+id+'/start','POST',installer.cookie,{expectedVersion:4})).status,200)
  assert.equal((await request('/api/claims/'+id+'/resolve','POST',installer.cookie,{expectedVersion:5})).status,200)
  assert.equal((await request('/api/claims/'+id+'/close','POST',director.cookie,{expectedVersion:6})).status,409)
  const detail=await request('/api/claims/'+id,'GET',accountant.cookie)
  assert.deepEqual(detail.data.data.events.map((event:{claimVersion:number})=>event.claimVersion),[1,2,3,4,5,6])
  const approvalEvent=detail.data.data.events.find((event:any)=>event.eventType==='APPROVED')
  assert.equal(approvalEvent.payload.lineStatusChanges[0].toStatus,'APPROVED')
  assert.equal(approvalEvent.payload.lineStatusChanges[0].lineKind,'ADDITIONAL_MATERIAL')

  // D2A-R05 over HTTP: standalone reject with financial line; all lines cancelled, settlement NOT_REQUIRED.
  const financialCreated=await request('/api/claims','POST',manager.cookie,{...payload,description:'Финансовая рекламация',
    lines:[{lineKind:'CLIENT_COMPENSATION',amountKopecks:'70000',description:'Компенсация клиенту'}]})
  assert.equal(financialCreated.status,201)
  assert.equal(financialCreated.data.data.lines[0].status,'DRAFT');assert.equal(financialCreated.data.data.settlementStatus,'PENDING')
  const financialId=financialCreated.data.data.id
  assert.equal((await request('/api/claims/'+financialId+'/submit','POST',manager.cookie,{expectedVersion:1})).status,200)
  const rejected=await request('/api/claims/'+financialId+'/reject','POST',director.cookie,{expectedVersion:2,reason:'Отказ по финансовой строке'})
  assert.equal(rejected.status,200);assert.equal(rejected.data.data.operationStatus,'REJECTED')
  assert.equal(rejected.data.data.settlementStatus,'NOT_REQUIRED');assert.equal(rejected.data.data.lines[0].status,'CANCELLED')
  assert.equal(rejected.data.data.events.find((event:any)=>event.eventType==='REJECTED').payload.lineStatusChanges[0].toStatus,'CANCELLED')

  assert.equal((await request('/api/auth/logout','POST',manager.cookie,{})).status,200)
  assert.equal((await request('/api/claims','POST',manager.cookie,payload)).status,401)
  console.log('D2A HTTP PASS: real cookies/session, pagination, draft lines, RBAC, approval, blocked financial close, logout rejection')
  console.log('D2A_R01_HTTP_DIRECTOR_ONLY_PASS: admin/accountant/creator HTTP approve or reject 403; director succeeds')
  console.log('D2A_R02_R06_HTTP_VERSION_CONCURRENCY_PASS: missing/stale expectedVersion 400/409; concurrent PATCH one200 one409; loser no state/history')
  console.log('D2A_R03_HTTP_HISTORY_DETAIL_PASS: line before/after amount/kind/status in actual API event; approval line status detail')
  console.log('D2A_R04_HTTP_INVALID_JSON_PASS: malformed/non-object action body 400, detail snapshot identical')
  console.log('D2A_R05_HTTP_REJECT_FINANCIAL_PASS: standalone rejected financial claim, line cancelled, settlement NOT_REQUIRED')
}
main().catch(error=>{console.error('D2A HTTP verification failed:',error instanceof Error?error.message.slice(0,500) : 'unknown');process.exitCode=1})
  .finally(()=>db.$disconnect())
