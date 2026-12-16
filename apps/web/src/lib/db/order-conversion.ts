import {lockFinancialWriter} from './financial-lock-order'
import { prisma } from './prisma'
import type { Prisma } from '@prisma/client'
import type { SessionUser } from '@/lib/auth/session'
import { isAdminOrDirector } from '@/lib/auth/permissions'
import { contactScope } from '@/lib/auth/crm-scope'
import { ConflictError,NotFoundError,ValidationError } from './errors'
import { validBudgetAmount } from './budget-validation'
import { fromKopecks,toKopecks,roundRatio } from '@/lib/finance/money'
import { nextProjectNumber } from './sequence'
import { DEFAULT_PROJECT_STAGES } from './project-stages'
import { randomUUID } from 'node:crypto'
import { transitionLockedDeal } from './deal-transition'

export type OrderMode='canonical'|'convert'|'create-project'|'projects'|'contracts'
export class OrderExistsError extends ConflictError{
  constructor(public projectId:string|null,public contractId:string|null){
    super(projectId&&contractId?'По этой сделке уже оформлен заказ.':'По сделке существует неполная или архивная связь. Требуется сверка, новый заказ не создан.')
  }
}
export class OrderForbiddenError extends Error{}
const date=(v:unknown,otherwise:Date|null)=>{
  if(v===undefined||v===null||v==='')return otherwise
  if(typeof v!=='string'||!Number.isFinite(Date.parse(v)))throw new ValidationError('Некорректная дата заказа.')
  return new Date(v)
}
const str=(v:unknown,otherwise:string|null)=>{
  if(v===undefined||v===null||v==='')return otherwise
  if(typeof v!=='string')throw new ValidationError('Некорректное текстовое поле заказа.')
  return v
}

/** All public deal/order creation entry points enter this transaction.
 * Reverse links include soft-deleted rows; never create a second order over
 * historical partial/corrupt relationships. No automatic renumbering.
 */
export async function convertOrder(dealId:string,input:unknown,actor:SessionUser,mode:OrderMode){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new ValidationError('Некорректные данные заказа.')
  const body=input as Record<string,unknown>
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    await lockFinancialWriter(tx)
    const locked=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Deal" WHERE id=${dealId} FOR UPDATE`
    if(!locked.length)throw new NotFoundError('Сделка не найдена.')
    const deal=await tx.deal.findFirst({where:{id:dealId,deletedAt:null}})
    if(!deal)throw new NotFoundError('Сделка не найдена.')
    const leadership=isAdminOrDirector(actor)
    if(!leadership&&deal.managerId!==actor.id){
      if(mode==='canonical')throw new OrderForbiddenError('Оформить заказ может ответственный за сделку или руководитель.')
      throw new NotFoundError('Сделка не найдена.')
    }
    const [existingProject,existingContract]=await Promise.all([
      tx.project.findUnique({where:{dealId},select:{id:true,contractId:true}}),
      tx.contract.findUnique({where:{dealId},select:{id:true}}),
    ])
    if(deal.projectId||deal.contractId||existingProject||existingContract){
      throw new OrderExistsError(existingProject?.id??deal.projectId??null,existingContract?.id??deal.contractId??existingProject?.contractId??null)
    }
    if(body.externalNumber!==undefined||body.number!==undefined||body.contractId)throw new ValidationError('Номер заказа и связи назначаются автоматически.')
    if(!leadership&&mode!=='canonical'&&body.managerId!==undefined&&body.managerId!==actor.id)throw new OrderForbiddenError('Недостаточно прав для назначения ответственного.')
    const managerId=leadership?str(body.managerId,deal.managerId??actor.id):deal.managerId??actor.id
    let contactId=deal.contactId
    if(mode==='projects'||mode==='create-project'){
      const requested=str(body.contactId,contactId)
      if(requested&&requested!==contactId&&!await tx.contact.findFirst({where:{id:requested,...contactScope(actor)},select:{id:true}}))throw new NotFoundError('Контакт не найден.')
      contactId=requested
    }
    if(!contactId)throw new ValidationError('Сначала укажите заказчика в карточке сделки.')
    const contact=await tx.contact.findFirst({where:{id:contactId,deletedAt:null},select:{id:true}})
    if(!contact)throw new ValidationError('Заказчик недоступен.')
    const stage=await tx.dealStage.findFirst({where:{pipelineId:deal.pipelineId,code:'contract'}})
    if(!stage)throw new ConflictError('В воронке отсутствует стадия договора.')
    const amount=body.contractAmount??body.amount??Number(deal.amount??0)
    if(!validBudgetAmount(amount))throw new ValidationError('Сумма заказа должна быть неотрицательной, до двух знаков после запятой.')
    const cents=toKopecks(amount),pre=BigInt(roundRatio(cents*7n,10n)),bonus=BigInt(roundRatio(cents,10n))
    const now=new Date(),sharedNumber=await nextProjectNumber(tx,now.getFullYear())
    const name=str(body.name,deal.title)!,description=str(body.description,str(body.notes,deal.description))
    const currency=str(body.currency,deal.currency)!
    const startDate=date(body.startDate,now),endDate=date(body.endDate,null)
    const contract=await tx.contract.create({data:{
      id:randomUUID(),number:sharedNumber,dealId,contactId,title:str(body.title,`Договор: ${name}`)!,
      amount,currency,notes:description,status:mode==='contracts'?str(body.status,'draft')!:'draft',
      ...(mode==='contracts'?{templateId:str(body.templateId,null),attributes:body.attributes as Prisma.InputJsonValue|undefined}:{}),
      ...((mode==='contracts'||mode==='convert')?{startDate:date(body.startDate,null),endDate}:{}),
      createdAt:now,updatedAt:now,
    }})
    const project=await tx.project.create({data:{
      id:randomUUID(),externalNumber:sharedNumber,name,description,dealId,contactId,contractId:contract.id,
      managerId,contractAmount:amount,currency,startDate,endDate,
      status:mode==='projects'&&typeof body.status==='string'&&!['completed','closed'].includes(body.status)?body.status:'lead',
      ...(mode==='projects'?{marginTarget:typeof body.marginTarget==='number'?body.marginTarget:undefined,attributes:body.attributes as Prisma.InputJsonValue|undefined}:{}),
      updatedAt:now,
    }})
    await tx.projectStage.createMany({data:DEFAULT_PROJECT_STAGES.map(s=>({id:randomUUID(),projectId:project.id,code:s.code,name:s.name,order:s.order,status:'pending'}))})
    await tx.projectPayment.createMany({data:[
      {id:randomUUID(),projectId:project.id,paymentType:'prepayment',plannedPercent:0.7,plannedAmount:fromKopecks(pre),updatedAt:now},
      {id:randomUUID(),projectId:project.id,paymentType:'final',plannedPercent:0.3,plannedAmount:fromKopecks(cents-pre),updatedAt:now},
    ]})
    await tx.designerBonus.create({data:{id:randomUUID(),projectId:project.id,designerId:project.managerId??null,percent:0.1,amount:fromKopecks(bonus),status:'pending',updatedAt:now}})
    await transitionLockedDeal(tx,deal,stage.id,actor.id,'Auto: created project & contract')
    await tx.deal.update({where:{id:dealId},data:{projectId:project.id,contractId:contract.id,contactId}})
    return {project,contract,sharedNumber}
  })
}
