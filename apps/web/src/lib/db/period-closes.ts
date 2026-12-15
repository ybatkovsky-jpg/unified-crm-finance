import { prisma } from './prisma'
import { ConflictError,NotFoundError,ValidationError } from './errors'
import { validBudgetPeriod } from './budget-validation'
import { randomUUID } from 'node:crypto'

export function parseCloseInput(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ValidationError('Некорректные данные периода.')
  const body=value as Record<string,unknown>
  if(!validBudgetPeriod(body.period)||Object.keys(body).some(k=>!['period','note'].includes(k))||
    (body.note!==undefined&&(typeof body.note!=='string'||body.note.length>2000)))throw new ValidationError('Период: ГГГГ, ГГГГ-Q1…Q4 или ГГГГ-ММ; примечание до 2000 символов.')
  return {period:body.period,note:typeof body.note==='string'?body.note.trim()||null:null}
}
export function parseReopenInput(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ValidationError('Укажите причину переоткрытия.')
  const body=value as Record<string,unknown>
  if(Object.keys(body).some(k=>k!=='reason')||typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>2000)throw new ValidationError('Укажите причину переоткрытия (до 2000 символов).')
  return body.reason.trim()
}
export const periodCloses={
  list:()=>prisma.periodClose.findMany({orderBy:[{period:'desc'}]}),
  async close(input:unknown,actorId:string){
    const {period,note}=parseCloseInput(input)
    return prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,45)`
      const old=await tx.periodClose.findUnique({where:{period}})
      if(old?.isClosed)return {period:old,replayed:true}
      const now=new Date(),data={isClosed:true,isReopened:false,closedBy:actorId,closedAt:now,note,updatedAt:now}
      const row=old?await tx.periodClose.update({where:{id:old.id},data}):await tx.periodClose.create({data:{id:randomUUID(),period,...data}})
      return {period:row,replayed:false}
    })
  },
  async reopen(id:string,input:unknown,actorId:string){
    const reason=parseReopenInput(input)
    return prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,45)`
      const old=await tx.periodClose.findUnique({where:{id}})
      if(!old)throw new NotFoundError('Период не найден.')
      if(!old.isClosed)throw new ConflictError('Период уже открыт.')
      const now=new Date()
      return tx.periodClose.update({where:{id},data:{isClosed:false,isReopened:true,reopenedBy:actorId,reopenedAt:now,reason,updatedAt:now}})
    })
  }
}
