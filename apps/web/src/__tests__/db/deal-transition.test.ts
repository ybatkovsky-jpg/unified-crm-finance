import {beforeEach,expect,it,vi} from 'vitest'
import type {Deal,Prisma} from '@prisma/client'
const db=vi.hoisted(()=>{
 const tx={
  $queryRaw:vi.fn(),deal:{findFirst:vi.fn(),update:vi.fn(),create:vi.fn()},
  dealStage:{findUnique:vi.fn()},dealHistory:{findFirst:vi.fn(),create:vi.fn()},
  orgProcessGraphTrigger:{findMany:vi.fn()},auditLog:{create:vi.fn()},user:{findFirst:vi.fn()},
 }
 return {tx,prisma:{...tx,$transaction:vi.fn((run:(t:typeof tx)=>unknown)=>run(tx))}}
})
vi.mock('@/lib/db/prisma',()=>({prisma:db.prisma}))
vi.mock('@/lib/notifications/events',()=>({notifyDealStageChange:vi.fn(),notifyDealLost:vi.fn()}))
import {deals} from '@/lib/db/deals'
import {transitionLockedDeal,stageCloseFields} from '@/lib/db/deal-transition'
import {notifyDealStageChange,notifyDealLost} from '@/lib/notifications/events'
const open={id:'open',pipelineId:'p',name:'Открыта',isWonStage:false,isLostStage:false}
const next={...open,id:'next',name:'Согласование'}
const lost={...open,id:'lost',name:'Отказ',isLostStage:true}
const won={...open,id:'won',name:'Успех',isWonStage:true}
const foreign={...open,id:'foreign',pipelineId:'q'}
const current=(overrides:Partial<Deal>={})=>({id:'d',title:'Сделка',managerId:'m',stageId:'open',pipelineId:'p',deletedAt:null,lossReason:null,closedAt:null,actualCloseDate:null,...overrides}) as Deal
const tx=db.tx as unknown as Prisma.TransactionClient
beforeEach(()=>{
 vi.clearAllMocks()
 db.tx.orgProcessGraphTrigger.findMany.mockResolvedValue([])
 db.tx.$queryRaw.mockResolvedValue([{id:'d'}])
 db.tx.deal.findFirst.mockResolvedValue(current())
 db.tx.dealStage.findUnique.mockImplementation(async ({where:{id}})=>[open,next,lost,won,foreign].find(s=>s.id===id)??null)
 db.tx.dealHistory.findFirst.mockResolvedValue(null)
 db.tx.deal.update.mockImplementation(async ({data})=>({...current(),...data}))
 db.tx.user.findFirst.mockResolvedValue({id:'director'})
})
it('locks before reading, creates one history and audit, notifies real change',async()=>{
 const result=await deals.moveStageWithResult('d','next','actor','comment')
 expect(result.changed).toBe(true)
 expect(db.tx.orgProcessGraphTrigger.findMany).toHaveBeenCalledWith({where:{stageId:'next',enabled:true},orderBy:{id:'asc'}})
 expect(db.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.tx.deal.findFirst.mock.invocationCallOrder[0])
 expect(db.tx.dealHistory.create).toHaveBeenCalledWith({data:expect.objectContaining({fromStageId:'open',toStageId:'next',changedBy:'actor',comment:'comment'})})
 expect(db.tx.auditLog.create).toHaveBeenCalledWith({data:expect.objectContaining({entityId:'d',action:'stage_transition',userId:'actor',metadata:{historyId:result.historyId}})})
 expect(notifyDealStageChange).toHaveBeenCalledExactlyOnceWith('m','Сделка','Открыта','Согласование','d')
})
it('same-stage is a true no-op even if caller supplies replacement reason',async()=>{
 const closed=new Date('2026-01-02')
 const old=current({stageId:'lost',lossReason:'competitor',closedAt:closed,actualCloseDate:closed})
 db.tx.deal.findFirst.mockResolvedValue(old)
 expect(await deals.moveStage('d','lost','actor',undefined,'other')).toEqual(old)
 expect(db.tx.deal.update).not.toHaveBeenCalled();expect(db.tx.dealHistory.create).not.toHaveBeenCalled()
 expect(db.tx.orgProcessGraphTrigger.findMany).not.toHaveBeenCalled()
 expect(db.tx.auditLog.create).not.toHaveBeenCalled();expect(notifyDealLost).not.toHaveBeenCalled();expect(notifyDealStageChange).not.toHaveBeenCalled()
})
it.each(['foreign','missing','',null,42,[],{},'  '])('rejects invalid or foreign stage %j in service',async stage=>{
 await expect(deals.moveStageWithResult('d',stage,'actor')).rejects.toMatchObject({statusCode:400})
 expect(db.tx.deal.update).not.toHaveBeenCalled();expect(db.tx.dealHistory.create).not.toHaveBeenCalled();expect(notifyDealStageChange).not.toHaveBeenCalled()
})
it.each([undefined,'','arbitrary',42,null])('lost requires valid reason %j',async reason=>{
 await expect(deals.moveStageWithResult('d','lost','actor',undefined,reason)).rejects.toMatchObject({statusCode:400})
 expect(db.tx.deal.update).not.toHaveBeenCalled();expect(db.tx.auditLog.create).not.toHaveBeenCalled()
})
it('lost sets one close timestamp and dictionary reason, notifies director only',async()=>{
 const result=await deals.moveStageWithResult('d','lost','actor',undefined,'competitor')
 expect(result.deal.lossReason).toBe('competitor');expect(result.deal.closedAt).toBeInstanceOf(Date)
 expect(result.deal.actualCloseDate).toEqual(result.deal.closedAt)
 expect(notifyDealLost).toHaveBeenCalledExactlyOnceWith('director','Сделка','Выбрал конкурента','d')
 expect(notifyDealStageChange).not.toHaveBeenCalled()
})
it.each(['lost','won'])('reopening %s clears active fields but preserves prior reason/dates in audit',async stageId=>{
 const before=current({stageId,closedAt:new Date('2026-01-01'),actualCloseDate:new Date('2026-01-01'),lossReason:stageId==='lost'?'competitor':null})
 const result=await transitionLockedDeal(tx,before,'open','actor')
 expect(result.deal).toMatchObject({closedAt:null,actualCloseDate:null,lossReason:null,stageId:'open'})
 expect(db.tx.auditLog.create).toHaveBeenCalledWith({data:expect.objectContaining({changes:{before:{stageId,closedAt:'2026-01-01T00:00:00.000Z',actualCloseDate:'2026-01-01T00:00:00.000Z',lossReason:before.lossReason},after:{stageId:'open',closedAt:null,actualCloseDate:null,lossReason:null}}})})
})
it('winning clears supplied or previous lost reason',()=>{
 const now=new Date()
 expect(stageCloseFields(won,'other',now)).toEqual({lossReason:null,closedAt:now,actualCloseDate:now})
})
it('ownership is checked after lock and before any mutation',async()=>{
 db.tx.deal.findFirst.mockResolvedValue(null)
 await expect(deals.moveStageWithResult('d','next','actor',undefined,undefined,{managerId:'actor'})).rejects.toMatchObject({statusCode:404})
 expect(db.tx.deal.findFirst).toHaveBeenCalledWith({where:{id:'d',managerId:'actor',deletedAt:null}})
 expect(db.tx.deal.update).not.toHaveBeenCalled()
})
it('rejects patch bypass under lock, allows unchanged reason for old clients',async()=>{
 db.tx.deal.findFirst.mockResolvedValue(current({stageId:'lost',lossReason:'other'}))
 await expect(deals.update('d',{lossReason:'competitor'})).rejects.toMatchObject({statusCode:409})
 expect(db.tx.deal.update).not.toHaveBeenCalled()
 await deals.update('d',{lossReason:'other',title:'Updated'})
 expect(db.tx.deal.update).toHaveBeenCalledWith({where:{id:'d'},data:{title:'Updated',updatedAt:expect.any(Date)}})
})
it('does not notify when transaction fails',async()=>{
 db.prisma.$transaction.mockRejectedValueOnce(new Error('rollback'))
 await expect(deals.moveStageWithResult('d','next','actor')).rejects.toThrow('rollback')
 expect(notifyDealStageChange).not.toHaveBeenCalled();expect(notifyDealLost).not.toHaveBeenCalled()
})
it('rejects internally inconsistent source stage',async()=>{
 await expect(transitionLockedDeal(tx,current({stageId:'foreign'}),'open','actor')).rejects.toMatchObject({statusCode:409})
 expect(db.tx.deal.update).not.toHaveBeenCalled()
})
