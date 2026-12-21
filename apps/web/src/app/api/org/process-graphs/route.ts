import { graphFunctions, validateGraphPeople } from '@/lib/db/org-graph-people'
import { setGraphPaused } from '@/lib/db/org-graph-activity'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess,requireSectionWrite,isAdminOrDirector } from '@/lib/auth/permissions'
import { prisma } from '@/lib/db/prisma'
import type { Prisma } from '@prisma/client'
import { validateGraph,previewGraph } from '@/lib/org/process-graph'
export async function GET(){
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const denied=requireSectionAccess(actor,'org')||requireSectionAccess(actor,'tasks')
 if(denied)return denied
 if(!isAdminOrDirector(actor))return NextResponse.json({error:'Forbidden'},{status:403})
 return NextResponse.json({drafts:await prisma.orgProcessGraphDraft.findMany({include:{versions:{include:{_count:{select:{runs:{where:{status:{in:['active','blocked']}}}}}},orderBy:{number:'desc'}}},orderBy:{updatedAt:'desc'}}),functions:await graphFunctions()})
}
export async function POST(request:Request){
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const denied=requireSectionWrite(actor,'org')||requireSectionWrite(actor,'tasks')
 if(denied)return denied
 if(!isAdminOrDirector(actor))return NextResponse.json({error:'Forbidden'},{status:403})
 const b=await request.json().catch(()=>null)
 if(!b)return NextResponse.json({error:'Invalid body'},{status:400})
 try{
  if(b.action==='activity'){
   if(typeof b.id!=='string'||!b.id||typeof b.expectedUpdatedAt!=='string'||typeof b.paused!=='boolean')
    return NextResponse.json({error:'Invalid body',message:'Укажите схему, время изменения и состояние'},{status:400})
   try{return NextResponse.json(await setGraphPaused(b.id,b.expectedUpdatedAt,b.paused,actor.id))}
   catch(error){return mapErrorToResponse(error,'change graph activity')}
  }
  if(b.action==='preview')return NextResponse.json(previewGraph(b.graph,b.choices))
  if(b.action==='save'){
   if(typeof b.title!=='string'||!b.title.trim()||b.title.length>200||!Array.isArray(b.graph?.nodes)||!Array.isArray(b.graph?.edges)||b.graph.nodes.length>100||b.graph.edges.length>200||JSON.stringify(b.graph).length>200000)return NextResponse.json({error:'Invalid draft'},{status:400})
   const data={title:b.title.trim(),graph:b.graph}
   if(b.id){const draft=await prisma.orgProcessGraphDraft.updateMany({where:{id:b.id,updatedAt:b.expectedUpdatedAt},data});if(!draft.count)return NextResponse.json({error:'Not found'},{status:404});return NextResponse.json({id:b.id})}
   return NextResponse.json(await prisma.orgProcessGraphDraft.create({data:{...data,createdBy:actor.id}}),{status:201})
  }
  if(b.action==='publish'&&typeof b.id==='string'){
   const version=await prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    await tx.$queryRaw`SELECT id FROM "OrgProcessGraphDraft" WHERE id=${b.id} FOR UPDATE`
    const draft=await tx.orgProcessGraphDraft.findUnique({where:{id:b.id}})
    if(!draft)return null
    if(b.expectedUpdatedAt && draft.updatedAt.toISOString()!==b.expectedUpdatedAt)throw Error('Черновик изменён. Обновите страницу.')
    const graph=validateGraph(draft.graph)
    const ids=[...new Set(graph.nodes.filter(n=>n.kind==='task').map(n=>n.functionId!))]
    if(await tx.orgFunction.count({where:{id:{in:ids},deletedAt:null}})!==ids.length)throw Error('Функция недоступна')
    await validateGraphPeople(tx,graph)
    const latest=await tx.orgProcessGraphVersion.findFirst({where:{draftId:draft.id},orderBy:{number:'desc'}})
    return tx.orgProcessGraphVersion.create({data:{draftId:draft.id,title:draft.title,graph:graph as unknown as Prisma.InputJsonValue,number:(latest?.number??0)+1,publishedBy:actor.id}})
   },{isolationLevel:'ReadCommitted'})
   return version?NextResponse.json(version,{status:201}):NextResponse.json({error:'Not found'},{status:404})
  }
  return NextResponse.json({error:'Invalid action'},{status:400})
 }catch(e){return NextResponse.json({error:'Validation failed',message:e instanceof Error&&e.name==='Error'?e.message:'Операция недоступна'},{status:400})}
}
