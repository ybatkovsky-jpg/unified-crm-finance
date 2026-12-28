// E4 base fixtures. Run on a disposable D8 clone, never production.
import {PrismaClient} from '@prisma/client'
import * as bcrypt from 'bcryptjs'
import {randomUUID,randomBytes} from 'node:crypto'
import {writeFileSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
const dsn=process.env.DATABASE_URL
if(!dsn||dsn!==process.env.OPS03E_DSN)throw new Error('DSN mismatch')
const url=new URL(dsn)
if(url.hostname!=='127.0.0.1'||url.pathname!=='/unified_crm_03e_verify'||url.search||url.hash)throw new Error('Not disposable E4 database')
const output=resolve(process.env.OPS03E_ENV_FILE||'opsfix03e-local.env.ps1')
if(existsSync(output))throw new Error('Existing credentials file; restore clean clone before retry')
const prisma=new PrismaClient()
const roles=[['ADMIN','admin'],['OPS03E_D','director'],['OPS03E_M','manager_designer'],['OPS03E_M2','manager_designer'],['OPS03E_T','technologist'],['OPS03E_S','supply'],['OPS03E_W','storekeeper'],['OPS03E_I','installer'],['OPS03E_B','accountant']] as const
async function main(){
 const db=await prisma.$queryRaw<Array<{name:string}>>`SELECT current_database() AS name`
 if(db[0]?.name!=='unified_crm_03e_verify')throw new Error('Database mismatch')
 const run=randomUUID()
 const accounts=await Promise.all(roles.map(async ([prefix,role])=>{
  const password=randomBytes(24).toString('hex')
  return {prefix,role,password,email:prefix.toLowerCase()+'-'+run+'@example.test',passwordHash:await bcrypt.hash(password,12),id:randomUUID()}
 }))
 const fixture=await prisma.$transaction(async tx=>{
  for(const a of accounts){
   const role=await tx.role.findUniqueOrThrow({where:{code:a.role}})
   await tx.user.create({data:{id:a.id,email:a.email,name:'E4 '+a.prefix,passwordHash:a.passwordHash,isActive:true,updatedAt:new Date()}})
   await tx.userRole.create({data:{userId:a.id,roleId:role.id}})
  }
  const projects=[]
  for(const prefix of ['OPS03E_M','OPS03E_M2','OPS03E_I']){
   const owner=accounts.find(a=>a.prefix===prefix)!
   const id=randomUUID(), contactId=randomUUID(), contractId=randomUUID(), bomId=randomUUID(), partId=randomUUID()
   const article='E4-'+id
   const updatedAt=new Date()
   await tx.contact.create({data:{id:contactId,type:'person',firstName:'E4 synthetic',ownerId:owner.id,updatedAt}})
   await tx.contract.create({data:{id:contractId,number:'E4-'+id,contactId,title:'E4 synthetic signed contract',status:'signed',signedAt:updatedAt,amount:0,updatedAt}})
   await tx.project.create({data:{id,externalNumber:'E4-'+id,name:'E4 synthetic '+prefix,managerId:owner.id,contactId,contractId,status:'active',contractAmount:0,updatedAt}})
   await tx.bOM.create({data:{id:bomId,projectId:id,status:'draft',updatedAt}})
   await tx.bOMItem.create({data:{id:partId,bomId,rowNumber:1,name:article,article,quantity:50,unit:'шт',price:100,isFromWarehouse:true,updatedAt}})
   await tx.bOM.update({where:{id:bomId},data:{status:'locked',updatedAt}})
   const stockId=randomUUID()
   await tx.warehouseItem.create({data:{id:stockId,name:article,article,unit:'шт',quantity:0,reservedQty:0,availableQty:0,updatedAt}})
   projects.push({id,partId,stockId})
  }
  const partnerId=randomUUID()
  await tx.counterparty.create({data:{id:partnerId,name:'E4 synthetic partner '+run,type:'supplier',types:['plate'],email:'partner@example.test',updatedAt:new Date()}})
  const mailId=randomUUID(), attachmentId=randomUUID()
  const actor=accounts.find(a=>a.prefix==='ADMIN')!
  await tx.$queryRaw`SELECT set_config('crm.production_actor',${actor.id},true),set_config('crm.production_action','mail-receive',true)`
  const content=Buffer.from('E4 synthetic attachment','utf8')
  await tx.productionMail.create({data:{id:mailId,direction:'incoming',status:'received',addressFrom:'partner@example.test',addressTo:'factory@example.test',subject:'E4 synthetic reply '+run,body:'Synthetic fixture; no network delivery',Attachment:{create:{id:attachmentId,name:'e4.txt',content,size:content.length}}}})
  return {projects,partnerId,mailId,attachmentId}
 })
 const lines=accounts.flatMap(a=>[`$env:${a.prefix}_EMAIL = '${a.email}'`,`$env:${a.prefix}_PASSWORD = '${a.password}'`,`$env:${a.prefix}_ID = '${a.id}'`])
 for(const [i,p] of fixture.projects.entries()){
  const suffix=i===0?'':i===1?'_FOREIGN':'_INSTALLER'
  lines.push(`$env:OPS03E_PROJECT_ID${suffix} = '${p.id}'`,`$env:OPS03E_BOM_ITEM_ID${suffix} = '${p.partId}'`,`$env:OPS03E_STOCK_ID${suffix} = '${p.stockId}'`)
 }
 lines.push(`$env:OPS03E_PARTNER_ID = '${fixture.partnerId}'`,`$env:OPS03E_MAIL_ID = '${fixture.mailId}'`,`$env:OPS03E_ATTACHMENT_ID = '${fixture.attachmentId}'`)
 writeFileSync(output,lines.join('\n')+'\n',{flag:'wx',mode:0o600})
 console.log('E4_BASE_FIXTURE_SEED_PASS (9 accounts, 3 projects, 3 BOMs, 3 empty stock cards, partner); keep credentials file local, never commit it.')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect())
