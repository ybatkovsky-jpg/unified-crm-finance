// E4 account fixture only. Run on a disposable D8 clone, never production.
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
 await prisma.$transaction(async tx=>{
  for(const a of accounts){
   const role=await tx.role.findUniqueOrThrow({where:{code:a.role}})
   await tx.user.create({data:{id:a.id,email:a.email,name:'E4 '+a.prefix,passwordHash:a.passwordHash,isActive:true,updatedAt:new Date()}})
   await tx.userRole.create({data:{userId:a.id,roleId:role.id}})
  }
 })
 const lines=accounts.flatMap(a=>[`$env:${a.prefix}_EMAIL = '${a.email}'`,`$env:${a.prefix}_PASSWORD = '${a.password}'`,`$env:${a.prefix}_ID = '${a.id}'`])
 writeFileSync(output,lines.join('\n')+'\n',{flag:'wx',mode:0o600})
 console.log('E4_ACCOUNT_SEED_PASS (9 accounts); keep credentials file local, never commit it.')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect())
