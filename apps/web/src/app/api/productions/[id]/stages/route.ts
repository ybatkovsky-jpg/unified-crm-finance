import {NextRequest,NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {prisma} from '@/lib/db/prisma'
import type {Prisma} from '@prisma/client'
import {productionActor,productionAccess,productionError,createProductionStage} from '@/lib/db/production-lifecycle'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;const data=await prisma.$transaction(async extended=>{const tx=extended as unknown as Prisma.TransactionClient;await productionAccess(id,actor,false,tx);return tx.productionStage.findMany({where:{productionId:id},orderBy:{order:'asc'}})},{isolationLevel:'RepeatableRead'});return NextResponse.json({data})}catch(e){return productionError(e,'list production stages')}
}
export async function POST(request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;return NextResponse.json({data:await createProductionStage(id,actor,await request.json().catch(()=>null))},{status:201})}catch(e){return productionError(e,'create production stage')}
}
