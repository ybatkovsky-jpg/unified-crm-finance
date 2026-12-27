/** Actual Next HTTP/RBAC workflow on an isolated local database and server. */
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
  for (const [name,code] of [['manager','manager_designer'],['director','director'],['installer','installer'],['accountant','accountant'],['other','manager_designer']]) {
    const role = await db.role.upsert({ where:{code},update:{},create:{id:randomUUID(),code,name:code,updatedAt:now} })
    const email = 'd2a-http-'+name+'@invalid'
    const user = await db.user.create({data:{id:randomUUID(),email,name,passwordHash:hash,updatedAt:now}})
    await db.userRole.create({data:{userId:user.id,roleId:role.id}})
    actors.set(name,{id:user.id,email,cookie:await login(email)})
  }
  const manager=actors.get('manager')!,director=actors.get('director')!,installer=actors.get('installer')!,accountant=actors.get('accountant')!,other=actors.get('other')!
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
  const patch=await request('/api/claims/'+id,'PATCH',manager.cookie,{lines:[{id:created.data.data.lines[0].id,
    lineKind:'ADDITIONAL_MATERIAL',amountKopecks:'20000',description:'Уточнённая сумма'}]})
  assert.equal(patch.status,200);assert.equal(patch.data.data.lines[0].amountKopecks,'20000')
  assert.equal((await request('/api/claims/'+id+'/submit','POST',manager.cookie,{})).status,200)
  assert.equal((await request('/api/claims/'+id+'/approve','POST',manager.cookie,{})).status,403)
  assert.equal((await request('/api/claims/'+id+'/approve','POST',director.cookie,{})).status,200)
  assert.equal((await request('/api/claims/'+id+'/start','POST',installer.cookie,{})).status,200)
  assert.equal((await request('/api/claims/'+id+'/resolve','POST',installer.cookie,{})).status,200)
  assert.equal((await request('/api/claims/'+id+'/close','POST',director.cookie,{})).status,409)
  const detail=await request('/api/claims/'+id,'GET',accountant.cookie)
  assert.deepEqual(detail.data.data.events.map((event:{claimVersion:number})=>event.claimVersion),[1,2,3,4,5,6])
  assert.equal((await request('/api/auth/logout','POST',manager.cookie,{})).status,200)
  assert.equal((await request('/api/claims','POST',manager.cookie,payload)).status,401)
  console.log('D2A HTTP PASS: real cookies and session guard, pagination, draft lines, RBAC, approval, blocked financial close, logout rejection')
}
main().catch(error=>{console.error('D2A HTTP verification failed:',error instanceof Error ? error.message.slice(0,300) : 'unknown');process.exitCode=1})
  .finally(()=>db.$disconnect())
