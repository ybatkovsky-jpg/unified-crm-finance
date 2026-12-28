import {NextRequest,NextResponse} from 'next/server'
import type {Prisma} from '@prisma/client'
import {getSession} from '@/lib/auth/session'
import {prisma} from '@/lib/db/prisma'
import {productionActor,productionAccess,productionError} from '@/lib/db/production-lifecycle'
import {readProductionReadiness} from '@/lib/db/production-readiness-query'
export async function GET(_request:NextRequest,{params}:{params:Promise<{id:string}>}){
 try{
  const actor=productionActor(await getSession())
  const {id}=await params
  const data=await prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   const p=await productionAccess(id,actor,false,tx)
   return readProductionReadiness(tx,p.projectId,p.id)
  },{isolationLevel:'RepeatableRead'})
  return NextResponse.json({data},{headers:{'Cache-Control':'no-store'}})
 }catch(e){return productionError(e,'fetch production readiness')}
}
