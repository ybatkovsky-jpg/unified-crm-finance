import {NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {requireSectionAccess,requireSectionWrite,isAdminOrDirector} from '@/lib/auth/permissions'
import {hasLiveLeadership,lockUserAdministration} from '@/lib/auth/user-mutation'
import {prisma} from '@/lib/db/prisma'
import {weekDate} from '@/lib/db/org-week-plans'
import {installationKpi,validTargets} from '@/lib/org/installation-kpi'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
import type {Prisma} from '@prisma/client'
const metric='installation_on_time'
const error=(message:string,status=400)=>NextResponse.json({error:message},{status})
export async function GET(request:Request){
 const actor=await getSession()
 if(!actor)return error('Unauthorized',401)
 const denied=requireSectionAccess(actor,'org')||requireSectionAccess(actor,'projects')
 if(denied)return denied
 if(!isAdminOrDirector(actor))return error('Forbidden',403)
 try{
 const week=weekDate(new URL(request.url).searchParams.get('week'))
 const [rows,functions,targets]=await Promise.all([
 prisma.installation.findMany({where:{Project:{deletedAt:null}},select:{id:true,number:true,status:true,actualEndDate:true,Project:{select:{name:true}},deadlineHistory:{orderBy:[{recordedAt:'asc'},{id:'asc'}]}}}),
 prisma.orgFunction.findMany({where:{deletedAt:null},select:{id:true,name:true}}),
 prisma.orgKpiTarget.findMany({where:{metric}})
 ])
 return NextResponse.json({result:installationKpi(rows,week),rows,functions,targets})
 }catch(e){return mapErrorToResponse(e,'installation KPI')}
}
export async function POST(request:Request){
 const actor=await getSession()
 if(!actor)return error('Unauthorized',401)
 const denied=requireSectionWrite(actor,'org')||requireSectionWrite(actor,'projects')
 if(denied)return denied
 if(!isAdminOrDirector(actor))return error('Forbidden',403)
 const b=await request.json().catch(()=>null)
 if(!b)return error('Некорректный запрос')
 try{return await prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 await lockUserAdministration(tx)
 if(!await hasLiveLeadership(tx,actor.id))return error('Forbidden',403)
 if(b.action==='target'){
 if(typeof b.functionId!=='string'||!validTargets(b.target,b.minimum))return error('0 ≤ минимум ≤ цель ≤ 100')
 if(!await tx.orgFunction.findFirst({where:{id:b.functionId,deletedAt:null}}))return error('Функция не найдена',404)
 const data={target:b.target,minimum:Number(b.minimum),updatedBy:actor.id}
 return NextResponse.json(await tx.orgKpiTarget.upsert({where:{functionId_metric:{functionId:b.functionId,metric}},create:{functionId:b.functionId,metric,...data},update:data}))
 }
 if(b.action!=='deadline'||typeof b.installationId!=='string'||typeof b.agreedDue!=='string'||typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>4000)return error('Укажите монтаж, срок и основание согласования')
 const due=new Date(b.agreedDue)
 if(!Number.isFinite(+due)||!b.agreedDue.endsWith('Z'))return error('Укажите срок UTC')
 await tx.$queryRaw`SELECT id FROM "Installation" WHERE id=${b.installationId} FOR UPDATE`
 const row=await tx.installation.findFirst({where:{id:b.installationId,Project:{deletedAt:null}},include:{deadlineHistory:{orderBy:[{recordedAt:'desc'},{id:'desc'}],take:1}}})
 if(!row)return error('Монтаж не найден',404)
 if(['completed','cancelled'].includes(row.status))return error('Монтаж завершён или отменён',409)
 if(row.deadlineHistory[0]&&+row.deadlineHistory[0].agreedDue===+due)return NextResponse.json(row.deadlineHistory[0])
 if(+due<=Date.now())return error('Срок должен быть в будущем')
 return NextResponse.json(await tx.installationDeadline.create({data:{installationId:row.id,agreedDue:due,actorId:actor.id,reason:b.reason.trim()}}),{status:201})
 },{isolationLevel:'ReadCommitted'})}catch(e){return mapErrorToResponse(e,'installation KPI update')}
}
