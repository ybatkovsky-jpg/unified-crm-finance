import type { Deal,DealStage,Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { ConflictError,NotFoundError,ValidationError } from './errors'
import { isValidLossReason } from '../loss-reasons'

type Tx=Prisma.TransactionClient
export type StageTransitionResult={deal:Deal;changed:boolean;fromStage:DealStage;toStage:DealStage;historyId:string|null}

/** All stage writers lock the same row before reading the current stage.
 * PostgreSQL READ COMMITTED gives the second writer the first writer's result.
 */
export async function lockDealForTransition(tx:Tx,id:string,scope:Prisma.DealWhereInput={}):Promise<Deal>{
  const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Deal" WHERE id=${id} FOR UPDATE`
  if(!rows.length)throw new NotFoundError(`Deal with id ${id} not found`)
  const deal=await tx.deal.findFirst({where:{...scope,id,deletedAt:null}})
  if(!deal)throw new NotFoundError(`Deal with id ${id} not found`)
  return deal
}

export function validStageId(id:unknown):id is string{
  return typeof id==='string'&&id.trim().length>0&&id.length<=200
}
export function stageCloseFields(stage:Pick<DealStage,'isLostStage'|'isWonStage'>,lossReason:unknown,now:Date){
  if(stage.isLostStage&&stage.isWonStage)throw new ConflictError('Стадия не может одновременно означать успех и отказ.')
  if(stage.isLostStage&&(typeof lossReason!=='string'||!isValidLossReason(lossReason)))throw new ValidationError('Укажите причину отказа из справочника.')
  return {lossReason:stage.isLostStage?lossReason as string:null,closedAt:stage.isLostStage||stage.isWonStage?now:null,actualCloseDate:stage.isLostStage||stage.isWonStage?now:null}
}
const snapshot=(d:Deal)=>({stageId:d.stageId,closedAt:d.closedAt?.toISOString()??null,actualCloseDate:d.actualCloseDate?.toISOString()??null,lossReason:d.lossReason})

/** Requires the caller to hold the Deal row lock in this transaction.
 * Additional order links remain in the caller's atomic transaction.
 * Loss reason evidence remains in append-only AuditLog after reopening.
 */
export async function transitionLockedDeal(tx:Tx,deal:Deal,toStageId:unknown,actorId:string,comment?:unknown,lossReason?:unknown):Promise<StageTransitionResult>{
  if(!validStageId(toStageId))throw new ValidationError('Укажите корректную стадию.')
  const fromStage=await tx.dealStage.findUnique({where:{id:deal.stageId}})
  if(!fromStage||fromStage.pipelineId!==deal.pipelineId)throw new ConflictError('Текущая стадия сделки не принадлежит её воронке.')
  const toStage=toStageId===deal.stageId?fromStage:await tx.dealStage.findUnique({where:{id:toStageId}})
  if(!toStage||toStage.pipelineId!==deal.pipelineId)throw new ValidationError('Стадия не принадлежит воронке сделки.')
  if(toStageId===deal.stageId)return {deal,changed:false,fromStage,toStage,historyId:null}
  if(comment!==undefined&&comment!==null&&(typeof comment!=='string'||comment.length>10000))throw new ValidationError('Некорректный комментарий перехода.')
  // Preserve strict chronology even when two serialized writes share a millisecond.
  const previous=await tx.dealHistory.findFirst({where:{dealId:deal.id},orderBy:{changedAt:'desc'},select:{changedAt:true}})
  const now=new Date()
  const historyAt=new Date(Math.max(now.getTime(),(previous?.changedAt.getTime()??0)+1))
  const fields=stageCloseFields(toStage,lossReason,now)
  const updated=await tx.deal.update({where:{id:deal.id},data:{stageId:toStage.id,...fields,updatedAt:now}})
  const historyId=randomUUID()
  await tx.dealHistory.create({data:{id:historyId,dealId:deal.id,fromStageId:fromStage.id,toStageId:toStage.id,comment:typeof comment==='string'?comment:null,changedBy:actorId,changedAt:historyAt}})
  await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'deal',entityId:deal.id,action:'stage_transition',changes:{before:snapshot(deal),after:snapshot(updated)},metadata:{historyId},createdAt:now}})
  return {deal:updated,changed:true,fromStage,toStage,historyId}
}
