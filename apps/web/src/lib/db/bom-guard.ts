import { lockFinancialWriter } from './financial-lock-order'
import type {Prisma} from '@prisma/client'
import {ConflictError,NotFoundError} from './errors'
import {requireBomAccess} from '@/lib/auth/bom-access'
export class BomAccessError extends Error {
 constructor(public response:Response){super('BOM access denied')}
}
export async function lockBomRows(tx:Prisma.TransactionClient,id:string){
 await lockFinancialWriter(tx)
 await tx.$queryRaw`SELECT id FROM "BOM" WHERE id=${id} FOR UPDATE`
 const row=await tx.bOM.findUnique({where:{id}})
 if(!row)throw new NotFoundError('Спецификация не найдена.')
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${row.projectId} FOR UPDATE`
 return row
}
export async function lockBom(tx:Prisma.TransactionClient,id:string,action:'write'|'delete'='write'){
 const row=await lockBomRows(tx,id)
 const denied=await requireBomAccess({bomId:id},action,tx)
 if(denied)throw new BomAccessError(denied)
 return row
}
export async function assertUnused(tx:Prisma.TransactionClient,id:string){
 const rows=await tx.$queryRaw<{used:boolean}[]>`SELECT bom_has_obligations(${id}) AS used`
 if(rows[0].used)throw new ConflictError('Спецификация используется в закупках или складских операциях. Требуется отдельная ревизия.')
}
export async function assertEditable(tx:Prisma.TransactionClient,row:{id:string;status:string}){
 if(row.status!=='draft')throw new ConflictError('Спецификация заблокирована.')
 await assertUnused(tx,row.id)
}
