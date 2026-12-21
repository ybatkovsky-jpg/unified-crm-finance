import {NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {requireSectionAccess,requireSectionWrite,isAdminOrDirector} from '@/lib/auth/permissions'
import {prisma} from '@/lib/db/prisma'
import {parseTrigger} from '@/lib/org/graph-trigger-input'
import type {Prisma} from '@prisma/client'
const error=(message:string,status=400)=>NextResponse.json({error:message},{status})
export async function GET(){
 const actor=await getSession()
 if(!actor)return error('Unauthorized',401)
 const denied=requireSectionAccess(actor,'org')||requireSectionAccess(actor,'tasks')
 if(denied)return denied
 if(!isAdminOrDirector(actor))return error('Forbidden',403)
 const [rules,versions,stages,actors]=await Promise.all([
 prisma.orgProcessGraphTrigger.findMany({orderBy:{id:'asc'}}),
 prisma.orgProcessGraphVersion.findMany({select:{id:true,title:true,number:true,draft:{select:{pausedAt:true}}},orderBy:{publishedAt:'desc'}}),
 prisma.dealStage.findMany({select:{id:true,name:true,pipelineId:true}}),
 prisma.user.findMany({where:{isActive:true,deletedAt:null,UserRole:{some:{Role:{code:{in:['admin','director']}}}}},select:{id:true,name:true}})
 ])
 return NextResponse.json({rules,versions,stages,actors})
}
export async function POST(request:Request){
 const actor=await getSession()
 if(!actor)return error('Unauthorized',401)
 const denied=requireSectionWrite(actor,'org')||requireSectionWrite(actor,'tasks')
 if(denied)return denied
 if(!isAdminOrDirector(actor))return error('Forbidden',403)
 const b=await request.json().catch(()=>null)
 if(!b||!['create','update','toggle'].includes(b.action))return error('Некорректное действие')
 if(b.action!=='create'&&(typeof b.id!=='string'||!b.id||b.id.length>200))return error('Некорректный ID')
 let data:ReturnType<typeof parseTrigger>|undefined
 if(b.action==='toggle'){if(typeof b.enabled!=='boolean')return error('Укажите состояние')}
 else{try{data=parseTrigger(b)}catch(e){return error(e instanceof Error?e.message:'Некорректное правило')}}
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 if(b.action!=='create'){
 await tx.$queryRaw`SELECT id FROM "OrgProcessGraphTrigger" WHERE id=${b.id} FOR UPDATE`
 const old=await tx.orgProcessGraphTrigger.findUnique({where:{id:b.id}})
 if(!old)return error('Правило не найдено',404)
 if(b.action==='toggle'&&!b.enabled)return NextResponse.json(await tx.orgProcessGraphTrigger.update({where:{id:b.id},data:{enabled:false}}))
 if(b.action==='toggle')data={versionId:old.versionId,actorId:old.actorId,stageId:old.stageId,nextAt:old.nextAt,intervalMinutes:old.intervalMinutes,enabled:true} as ReturnType<typeof parseTrigger>
 }
 if(!data)return error('Некорректное правило')
 if(!await tx.orgProcessGraphVersion.findUnique({where:{id:data.versionId}}))return error('Версия не найдена')
 if(data.stageId&&!await tx.dealStage.findUnique({where:{id:data.stageId}}))return error('Этап не найден')
 if(!await tx.user.findFirst({where:{id:data.actorId,isActive:true,deletedAt:null,UserRole:{some:{Role:{code:{in:['admin','director']}}}}}}))return error('Актор должен быть активным руководителем')
 return b.action==='create'?NextResponse.json(await tx.orgProcessGraphTrigger.create({data}),{status:201}):NextResponse.json(await tx.orgProcessGraphTrigger.update({where:{id:b.id},data}))
 },{isolationLevel:'ReadCommitted'})
}
