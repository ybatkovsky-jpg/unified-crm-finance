import {randomUUID} from 'node:crypto'
import type {Prisma} from '@prisma/client'
import {prisma} from './prisma'
import {validateGraph,type ProcessGraph} from '@/lib/org/process-graph'
import {initialize,completeNode,isComplete,type RuntimeState} from '@/lib/org/process-graph-runtime'
import {ConflictError,NotFoundError,ValidationError} from './errors'
type Tx=Prisma.TransactionClient
const json=(s:RuntimeState)=>s as unknown as Prisma.InputJsonValue
async function sync(tx:Tx,runId:string,graph:ProcessGraph,state:RuntimeState,actorId:string){
 let reason:string|null=null
 const run=await tx.orgProcessGraphRun.findUniqueOrThrow({where:{id:runId}})
 const journal=Array.isArray(run.journal)?[...run.journal]:[]
 for(const n of graph.nodes.filter(n=>state.nodes[n.id]==='active'&&n.kind==='task')){
  if(await tx.orgProcessGraphWork.findUnique({where:{runId_nodeId:{runId,nodeId:n.id}}}))continue
  const rows=await tx.functionAssignment.findMany({where:{functionId:n.functionId,OrgFunction:{deletedAt:null},User:{isActive:true,deletedAt:null}},orderBy:[{createdAt:'asc'},{id:'asc'}]})
  const worker=rows.find(r=>r.role==='responsible'),reviewer=rows.find(r=>r.role==='head'&&r.userId!==worker?.userId)
  if(!worker||!reviewer){reason='Нет исполнителя или согласующего: '+n.title;continue}
  journal.push({action:'assign',nodeId:n.id,assigneeId:worker.userId,reviewerId:reviewer.userId,actorId,at:new Date().toISOString()})
  const dueDate=new Date(Date.now()+n.hours!*3600000)
  const task=await tx.task.create({data:{id:randomUUID(),title:n.title,type:'org',status:'todo',orgFunctionId:n.functionId,assigneeId:worker.userId,createdBy:actorId,dueDate,updatedAt:new Date()}})
  await tx.orgProcessGraphWork.create({data:{runId,nodeId:n.id,taskId:task.id,assigneeId:worker.userId,reviewerId:reviewer.userId,dueDate,journal:[{action:'activate',actorId,at:new Date().toISOString()}]}})
 }
 return tx.orgProcessGraphRun.update({where:{id:runId},data:{state:json(state),journal,reason,status:reason?'blocked':isComplete(state)?'done':'active'},include:{work:true,version:true}})
}
export async function launchGraphTx(tx:Tx,versionId:string,eventKey:string,actorId:string){
 await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${eventKey}))::text`
 const existing=await tx.orgProcessGraphRun.findUnique({where:{eventKey},include:{work:true,version:true}})
 if(existing){if(existing.versionId!==versionId||existing.startedBy!==actorId)throw new ConflictError('Ключ уже занят');return existing}
 const version=await tx.orgProcessGraphVersion.findUnique({where:{id:versionId}})
 if(!version)throw new NotFoundError('Версия недоступна')
 const graph=validateGraph(version.graph),state=initialize(graph)
 const run=await tx.orgProcessGraphRun.create({data:{versionId,eventKey,startedBy:actorId,state:json(state)}})
 return sync(tx,run.id,graph,state,actorId)
}
export function launchGraph(versionId:string,eventKey:string,actorId:string){
 return prisma.$transaction(tx=>launchGraphTx(tx as unknown as Tx,versionId,eventKey,actorId),{isolationLevel:'ReadCommitted'})
}
export async function actGraph(runId:string,nodeId:string,action:string,actorId:string,manage:boolean,reason?:string,choice?:'yes'|'no'){
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Tx
 await tx.$queryRaw`SELECT id FROM "OrgProcessGraphRun" WHERE id=${runId} FOR UPDATE`
 const run=await tx.orgProcessGraphRun.findUnique({where:{id:runId},include:{version:true,work:true}})
 if(!run)throw new NotFoundError('Запуск недоступен')
 const graph=validateGraph(run.version.graph),state=run.state as unknown as RuntimeState
 if(action==='retry'&&manage&&run.status==='blocked')return sync(tx,runId,graph,state,actorId)
 if(run.status==='done'||run.status==='stopped'||state.nodes[nodeId]!=='active')throw new ConflictError('Шаг не активен')
 const node=graph.nodes.find(n=>n.id===nodeId)
 if(node?.kind==='decision'){
  if(!manage&&run.startedBy!==actorId)throw new NotFoundError('Решение недоступно')
  if(action!=='decide'||!['yes','no'].includes(choice??''))throw new ValidationError('Выберите Да или Нет')
  await tx.orgProcessGraphRun.update({where:{id:runId},data:{journal:[...(Array.isArray(run.journal)?run.journal:[]),{action:'decide',nodeId,choice:choice!,actorId,at:new Date().toISOString()}]}})
  return sync(tx,runId,graph,completeNode(graph,state,nodeId,choice),actorId)
 }
 const work=run.work.find(w=>w.nodeId===nodeId)
 if(!work||![work.assigneeId,work.reviewerId].includes(actorId))throw new NotFoundError('Поручение недоступно')
 let status:string
 if(action==='submit'&&actorId===work.assigneeId&&['working','returned'].includes(work.status))status='review'
 else if(action==='approve'&&actorId===work.reviewerId&&work.status==='review')status='done'
 else if(action==='return'&&actorId===work.reviewerId&&work.status==='review')status='returned'
 else throw new ConflictError('Переход недоступен')
 if(action==='return'&&(!reason?.trim()||reason.length>4000))throw new ValidationError('Укажите причину')
 await tx.orgProcessGraphWork.update({where:{id:work.id},data:{status,journal:[...(Array.isArray(work.journal)?work.journal:[]),{action,actorId,reason:reason??'',at:new Date().toISOString()}]}})
 if(work.taskId)await tx.task.update({where:{id:work.taskId},data:{status:status==='done'?'done':'in_progress',completedAt:status==='done'?new Date():null}})
 return sync(tx,runId,graph,status==='done'?completeNode(graph,state,nodeId):state,actorId)
 },{isolationLevel:'ReadCommitted'})
}

export async function stopGraph(runId:string,actorId:string,manage:boolean,reason:string){
 if(!manage)throw new NotFoundError('Запуск недоступен')
 if(typeof reason!=='string'||!reason.trim()||reason.length>4000)throw new ValidationError('Укажите причину остановки')
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Tx
 await tx.$queryRaw`SELECT id FROM "OrgProcessGraphRun" WHERE id=${runId} FOR UPDATE`
 const run=await tx.orgProcessGraphRun.findUnique({where:{id:runId},include:{work:true,version:true}})
 if(!run)throw new NotFoundError('Запуск недоступен')
 if(run.status==='stopped')return run
 if(!['active','blocked'].includes(run.status))throw new ConflictError('Запуск уже завершён')
 const event={action:'stop',actorId,reason:reason.trim(),at:new Date().toISOString()}
 for(const w of run.work.filter(w=>w.status!=='done')){
  await tx.orgProcessGraphWork.update({where:{id:w.id},data:{status:'cancelled',journal:[...(Array.isArray(w.journal)?w.journal:[]),event]}})
  if(w.taskId)await tx.task.update({where:{id:w.taskId},data:{status:'cancelled',completedAt:null}})
 }
 return tx.orgProcessGraphRun.update({where:{id:runId},data:{status:'stopped',reason:reason.trim(),journal:[...(Array.isArray(run.journal)?run.journal:[]),event]},include:{work:true,version:true}})
 },{isolationLevel:'ReadCommitted'})
}
