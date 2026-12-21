import {NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {requireSectionAccess,requireSectionWrite,isAdminOrDirector} from '@/lib/auth/permissions'
import {prisma} from '@/lib/db/prisma'
import {launchGraph,actGraph,stopGraph} from '@/lib/db/org-graph-runtime'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
import {scheduleCalendarReconcileForUsers} from '@/lib/google-calendar/schedule'
export async function GET(request:Request){
 const query=new URL(request.url).searchParams
 const draft=query.get('draft')
 const version=query.get('version')
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const denied=requireSectionAccess(actor,'org')||requireSectionAccess(actor,'tasks')
 if(denied)return denied
 const manage=isAdminOrDirector(actor)
 const scope = { ...(draft ? {draftId:draft} : {}), ...(version ? {id:version} : {}) }
 const runs=await prisma.orgProcessGraphRun.findMany({
  where:{
   ...(draft || version ? {version:scope} : {}),
   ...(manage ? {} : {OR:[{startedBy:actor.id},{work:{some:{OR:[{assigneeId:actor.id},{reviewerId:actor.id}]}}}]}),
  },
  include:{version:true,work:{include:{assignee:{select:{name:true}},reviewer:{select:{name:true}},task:{select:{checkedItems:true}}}}},orderBy:{createdAt:'desc'},take:100,
 })
 const versions=manage?await prisma.orgProcessGraphVersion.findMany({where:{...scope,draft:{pausedAt:null}},select:{id:true,title:true,number:true},orderBy:{publishedAt:'desc'}}):[]
 return NextResponse.json({runs,versions,actor:actor.id,manage})
}
export async function POST(request:Request){
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const denied=requireSectionWrite(actor,'org')||requireSectionWrite(actor,'tasks')
 if(denied)return denied
 const manage=isAdminOrDirector(actor)
 const b=await request.json().catch(()=>null)
 const valid=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=200
 if(!b)return NextResponse.json({error:'Invalid body'},{status:400})
 try{
  let run
  if(b.action==='launch'){
   if(!manage)return NextResponse.json({error:'Forbidden'},{status:403})
   if(!valid(b.versionId)||!valid(b.eventKey))return NextResponse.json({error:'Invalid key/version'},{status:400})
   run=await launchGraph(b.versionId,'manual:'+actor.id+':'+b.eventKey.trim(),actor.id)
  }else if(b.action==='stop'&&valid(b.runId)){
   if(!manage)return NextResponse.json({error:'Forbidden'},{status:403})
   run=await stopGraph(b.runId,actor.id,manage,b.reason)
  }else if(['decide','submit','approve','return','retry','checkItem'].includes(b.action)&&valid(b.runId)&&(b.action==='retry'||valid(b.nodeId))){
   if(b.action==='retry'&&!manage)return NextResponse.json({error:'Forbidden'},{status:403})
   if(b.reason!==undefined&&(typeof b.reason!=='string'||b.reason.length>4000))return NextResponse.json({error:'Invalid reason'},{status:400})
   run=await actGraph(b.runId,b.nodeId??'',b.action,actor.id,manage,b.reason,b.choice,
     b.action==='checkItem'?{index:b.index,checked:b.checked}:undefined)
  }else return NextResponse.json({error:'Invalid action'},{status:400})
  if(b.action!=='checkItem')scheduleCalendarReconcileForUsers(run.work.map(w=>w.assigneeId))
  return NextResponse.json(run)
 }catch(e){return mapErrorToResponse(e,'graph run')}
}
