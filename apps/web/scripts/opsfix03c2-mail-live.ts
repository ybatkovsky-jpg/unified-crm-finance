// Isolated service integration. No SMTP/IMAP connections.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {Prisma} from '@prisma/client'
import {prisma} from '../src/lib/db/prisma'
import {createProductionIdempotent} from '../src/lib/db/production-integrity'
import {productionContext} from '../src/lib/db/production-history'
import {attachIncomingMail, storeIncomingMail, finishOutgoingMail, confirmProductionMailDate} from '../src/lib/db/production-mail'
import {projectAccess, deleteProduction} from '../src/lib/db/production-lifecycle'
import type {SessionUser} from '../src/lib/auth/session'

async function main(){
 const url=new URL(process.env.DATABASE_URL!)
 assert(['postgres:','postgresql:'].includes(url.protocol) && url.hostname==='127.0.0.1' && url.pathname==='/unified_crm_03c2_verify' && !url.search)
 const [db]=await prisma.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
 assert.equal(db.name,'unified_crm_03c2_verify')
 const projectId=process.env.OPS03C_PROJECT_ID!
 const email=process.env.ADMIN_EMAIL?.trim().toLowerCase()
 assert(projectId && email && process.env.OPS03C_SHA)
 const u=await prisma.user.findFirstOrThrow({where:{email,isActive:true,deletedAt:null,UserRole:{some:{Role:{code:'admin'}}}},select:{id:true,name:true}})
 const actor:SessionUser={id:u.id,name:u.name,email,roleCodes:['admin'],isActive:true}
 const create=async()=>{
  const key=randomUUID()
  const r=await createProductionIdempotent({actorId:u.id,projectId,idempotencyKey:key,
   authorize:(tx,id)=>projectAccess(tx,id,actor,true),
   command:{title:'C2-'+key,type:'PLATE',materialMode:'our_materials',partnerId:null,
    plannedStartDate:null,plannedEndDate:null,notes:null}})
  return r.production.id
 }
 const a=await create(), b=await create()
 const mailbox=randomUUID(), secret='NOT-IN-HISTORY-'+randomUUID()
 const incoming=(uid:number, references:string[]=[])=>storeIncomingMail({
   mailbox,uid,addressFrom:'fixture@example.invalid',addressTo:'box@example.invalid',references,
   body:secret,subject:secret,attachments:[{name:'fixture.txt',content:new Uint8Array([1,2,3])}]
 },u.id)
 const count=(entityId:string,action:string)=>prisma.productionHistory.count({where:{entityId,action,actorId:u.id}})
 const [m,n]=await Promise.all([incoming(1),incoming(1)])
 assert.deepEqual(m,n)
 assert.equal(m.productionId,null)
 assert.equal(await count(m.id,'mail-receive'),1)
 assert.equal(await prisma.productionMailAttachment.count({where:{mailId:m.id}}),1)
 const status=async(p:Promise<unknown>)=>{
   try {await p;return 200} catch(e){
     const code=(e as {statusCode?:number}).statusCode
     if(code===404||code===409)return code
     throw e
   }
 }
 const attach=await Promise.all([status(attachIncomingMail(m.id,a,actor)),status(attachIncomingMail(m.id,b,actor))])
 assert.deepEqual([...attach].sort(),[200,409])
 const winner=attach[0]===200?a:b
 assert.equal((await incoming(1)).productionId,winner)
 assert.equal(await count(m.id,'mail-attach'),1)
 assert.equal(await status(deleteProduction(winner,actor)),409)
 await confirmProductionMailDate(winner,'2099-06-20',actor)
 assert.equal(await count(winner,'confirm-date'),1)
 const draft=await create(), loose=await incoming(2)
 const race=await Promise.all([status(attachIncomingMail(loose.id,draft,actor)),status(deleteProduction(draft,actor))])
 const linked=(await prisma.productionMail.findUniqueOrThrow({where:{id:loose.id}})).productionId
 const removed=(await prisma.production.findUniqueOrThrow({where:{id:draft}})).deletedAt
 if(race[0]===200){
   assert.equal(race[1],409);assert.equal(linked,draft);assert.equal(removed,null)
 }else{
   assert.equal(race[0],404);assert.equal(race[1],200);assert.equal(linked,null);assert(removed)
 }
 assert.equal(await count(loose.id,'mail-attach'),linked?1:0)
 assert.equal(await count(draft,'delete'),removed?1:0)
 // A single synthetic outgoing row replaces network transport, only on this clone.
 const mid=randomUUID(), ref='<'+mid+'@example.invalid>'
 await prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   await productionContext(tx,u.id,'mail-send')
   await tx.productionMail.create({data:{id:mid,productionId:winner,direction:'outgoing',status:'sending',
    messageId:ref,addressFrom:'box@example.invalid',addressTo:'fixture@example.invalid',body:secret,subject:secret}})
 })
 await finishOutgoingMail(mid,u.id,'sent')
 assert.equal(await count(mid,'mail-result'),1)
 const [auto,again]=await Promise.all([incoming(3,[ref]),incoming(3,[ref])])
 assert.deepEqual(auto,again)
 assert.equal(auto.productionId,winner)
 assert.equal(await count(auto.id,'mail-receive'),1)
 const closed=await prisma.production.findFirstOrThrow({where:{projectId,status:'completed',deletedAt:null},select:{id:true}})
 const late=await incoming(4)
 assert.equal(await status(attachIncomingMail(late.id,closed.id,actor)),409)
 assert.equal((await incoming(4)).productionId,null)
 assert.equal(await count(late.id,'mail-attach'),0)
 const leaks=await prisma.$queryRaw<{n:number}[]>`SELECT count(*)::int AS n FROM "ProductionHistory" h WHERE strpos(to_jsonb(h)::text,${secret})>0`
 assert.equal(leaks[0].n,0)
 console.log(JSON.stringify({sha:process.env.OPS03C_SHA,mailbox,winner,attach,race,auto: auto.id,leaks:0,result:'PASS'}))
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect())
