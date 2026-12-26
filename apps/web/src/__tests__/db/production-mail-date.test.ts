import {beforeEach,describe,it,expect,vi} from 'vitest'
import type {SessionUser} from '@/lib/auth/session'
// This DB unit test does not authenticate requests. Supply a test-only secret
// before transitive session imports are evaluated, even in a clean worker.
vi.hoisted(()=>{process.env.AUTH_SECRET ||= 'unit-test-only-production-mail-date-secret-not-for-runtime'})
const mocks=vi.hoisted(()=>({query:vi.fn(),find:vi.fn(),reply:vi.fn(),incoming:vi.fn(),createMail:vi.fn(),attach:vi.fn(),list:vi.fn(),attachment:vi.fn(),update:vi.fn(),transaction:vi.fn(),session:vi.fn(),userLock:vi.fn()}))
vi.mock('@/lib/auth/session',()=>({getSession:mocks.session,getSessionForUpdate:mocks.session}))
vi.mock('@/lib/auth/user-mutation',()=>({lockUserAdministration:mocks.userLock}))
vi.mock('@/lib/db/prisma',()=>({prisma:{$transaction:mocks.transaction,productionMail:{findMany:mocks.list},productionMailAttachment:{findFirst:mocks.attachment}}}))
import {confirmProductionMailDate,authorizeManualMailbox,findOutgoingMail,storeIncomingMail,attachIncomingMail,listProductionMail,getProductionMailAttachment} from '@/lib/db/production-mail'
const actor={id:'owner',roleCodes:['supply']} as SessionUser
const tx={$queryRaw:mocks.query,production:{findFirst:mocks.find,update:mocks.update},productionMail:{findFirst:mocks.reply,findUnique:mocks.incoming,create:mocks.createMail,updateMany:mocks.attach}}
beforeEach(()=>{
 vi.resetAllMocks()
 mocks.session.mockResolvedValue(actor)
 mocks.transaction.mockImplementation(async fn=>fn(tx))
 mocks.find.mockResolvedValue({projectId:'p',status:'planning',Project:{managerId:'owner',status:'active'},plannedStartDate:new Date('2099-06-01')})
 mocks.reply.mockResolvedValue({id:'reply'})
})
describe('production mail date transaction',()=>{
 it('rejects revoked session before financial lock',async()=>{mocks.session.mockResolvedValue(null);await expect(confirmProductionMailDate('x','2099-06-20',actor)).rejects.toMatchObject({status:401});expect(mocks.query).not.toHaveBeenCalled();expect(mocks.update).not.toHaveBeenCalled()})
 it('rejects invalid date before writes',async()=>{await expect(confirmProductionMailDate('x','2099-02-29',actor)).rejects.toMatchObject({statusCode:400});expect(mocks.transaction).not.toHaveBeenCalled()})
 it('checks current dates and refuses invalid range',async()=>{await expect(confirmProductionMailDate('x','2099-05-31',actor)).rejects.toMatchObject({statusCode:400});expect(mocks.reply).not.toHaveBeenCalled();expect(mocks.update).not.toHaveBeenCalled()})
 it('rejects manager mail mutation under lock',async()=>{mocks.session.mockResolvedValue({...actor,roleCodes:['manager_designer']});mocks.find.mockResolvedValue({projectId:'p',status:'planning',Project:{managerId:'other',status:'completed'},plannedStartDate:null});await expect(confirmProductionMailDate('x','2099-06-20',actor)).rejects.toMatchObject({statusCode:404});expect(mocks.update).not.toHaveBeenCalled()})
 it('rejects confirmation on a closed project before checking mail or writing',async()=>{mocks.find.mockResolvedValue({projectId:'p',status:'planning',Project:{managerId:'owner',status:'completed'},plannedStartDate:null});await expect(confirmProductionMailDate('x','2099-06-20',actor)).rejects.toMatchObject({statusCode:409,message:'Заказ уже закрыт.'});expect(mocks.query).toHaveBeenCalledTimes(4);expect(mocks.reply).not.toHaveBeenCalled();expect(mocks.update).not.toHaveBeenCalled()})
 it('requires incoming mail',async()=>{
  mocks.reply.mockResolvedValue(null)
  await expect(confirmProductionMailDate('x','2099-06-20',actor)).rejects.toMatchObject({
   statusCode:409,message:'Сначала получите подтверждение от партнёра.'
  })
  expect(mocks.reply).toHaveBeenCalledTimes(1)
  expect(mocks.reply).toHaveBeenCalledWith({where:{productionId:'x',direction:'incoming'},select:{id:true}})
  expect(mocks.update).not.toHaveBeenCalled()
 })
 for(const status of ['completed','cancelled','unknown',undefined]){
  it('refuses date confirmation under an open project for status '+String(status),async()=>{
   mocks.find.mockResolvedValueOnce({projectId:'p'}).mockResolvedValueOnce({
    projectId:'p',status,Project:{managerId:'owner',status:'active'},plannedStartDate:null
   })
   await expect(confirmProductionMailDate('x','2099-06-20',actor)).rejects.toMatchObject({
    statusCode:409,message:'Нельзя изменить срок закрытого наряда.'
   })
   expect(mocks.query).toHaveBeenCalledTimes(4)
   expect(mocks.find).toHaveBeenCalledTimes(2)
   expect(mocks.reply).not.toHaveBeenCalled()
   expect(mocks.update).not.toHaveBeenCalled()
  })
 }
 for(const status of ['active','paused']){
  it('allows confirmation on an open '+status+' production',async()=>{
   mocks.find.mockResolvedValueOnce({projectId:'p'}).mockResolvedValueOnce({
    projectId:'p',status,Project:{managerId:'owner',status:'active'},plannedStartDate:null
   })
   await confirmProductionMailDate('x','2099-06-20',actor)
   expect(mocks.reply).toHaveBeenCalledTimes(1)
   expect(mocks.update).toHaveBeenCalledTimes(1)
  })
 }
 it('locks then checks fresh row and commits both fields together',async()=>{await confirmProductionMailDate('x','2099-06-20',actor);expect(mocks.query).toHaveBeenCalledTimes(5)
  expect(mocks.query.mock.calls[4].slice(1)).toEqual(['owner','confirm-date'])
  expect(mocks.query.mock.invocationCallOrder[4]).toBeLessThan(mocks.update.mock.invocationCallOrder[0])
  const sql=mocks.query.mock.calls.map(([strings])=>strings.join(' ').replace(/\s+/g,' '))
  expect(sql[0]).toContain("pg_advisory_xact_lock(hashtext('crm-user-administration'))")
  expect(sql[1]).toContain('pg_advisory_xact_lock_shared(19261216,45)')
  expect(sql[2]).toMatch(/FROM "Production".*FOR UPDATE/)
  expect(sql[3]).toMatch(/FROM "Project".*FOR UPDATE/)
  expect(mocks.query.mock.calls[2][1]).toBe('x')
  expect(mocks.query.mock.calls[3][1]).toBe('p')
  const locks=mocks.query.mock.invocationCallOrder
  const reads=mocks.find.mock.invocationCallOrder
  expect(mocks.find).toHaveBeenCalledTimes(2)
  expect(locks[0]).toBeLessThan(locks[1])
  expect(locks[1]).toBeLessThan(locks[2])
  expect(locks[2]).toBeLessThan(reads[0])
  expect(reads[0]).toBeLessThan(locks[3])
  expect(locks[3]).toBeLessThan(reads[1])
  expect(reads[1]).toBeLessThan(mocks.reply.mock.invocationCallOrder[0])
  expect(locks[1]).toBeLessThan(reads[0]);expect(mocks.reply.mock.invocationCallOrder[0]).toBeLessThan(mocks.update.mock.invocationCallOrder[0]);expect(mocks.update).toHaveBeenCalledWith({where:{id:'x',deletedAt:null},data:{plannedEndDate:new Date('2099-06-20'),partnerConfirmedAt:expect.any(Date),updatedAt:expect.any(Date)}})})
})

describe('E2 manual mail admission and replay',()=>{
 const incoming={mailbox:'test',uid:1,addressFrom:'partner@example.test',addressTo:'crm@example.test',subject:'reply',body:'reply',references:[],attachments:[]}
 for(const role of ['manager_designer','technologist','storekeeper','installer','accountant']){
  it('denies manual sync and replay after demotion to '+role,async()=>{
   mocks.session.mockResolvedValue({...actor,roleCodes:[role]})
   await expect(authorizeManualMailbox(actor.id,'x')).rejects.toMatchObject({status:403})
   await expect(findOutgoingMail('mail','x',actor.id)).rejects.toMatchObject({status:403})
   await expect(storeIncomingMail(incoming,actor.id,'x')).rejects.toMatchObject({status:403})
   expect(mocks.find).not.toHaveBeenCalled()
   expect(mocks.reply).not.toHaveBeenCalled()
   expect(mocks.incoming).not.toHaveBeenCalled()
   expect(mocks.createMail).not.toHaveBeenCalled()
  })
 }
 it('rejects revoked session before UID replay or attach',async()=>{
  mocks.session.mockResolvedValue(null)
  await expect(storeIncomingMail(incoming,actor.id,'x')).rejects.toMatchObject({status:401})
  await expect(findOutgoingMail('mail','x',actor.id)).rejects.toMatchObject({status:401})
  await expect(attachIncomingMail('mail','x',actor)).rejects.toMatchObject({status:401})
  expect(mocks.query).not.toHaveBeenCalled()
  expect(mocks.incoming).not.toHaveBeenCalled()
  expect(mocks.attach).not.toHaveBeenCalled()
 })
 it('permits supply manual admission and scoped outgoing replay',async()=>{
  await authorizeManualMailbox(actor.id,'x')
  await expect(findOutgoingMail('mail','x',actor.id)).resolves.toEqual({id:'reply'})
  expect(mocks.reply).toHaveBeenCalledWith(expect.objectContaining({where:{id:'mail',productionId:'x',direction:'outgoing'}}))
 })
 it('permits admitted UID replay without duplicate creation',async()=>{
  mocks.incoming.mockResolvedValue({id:'existing',productionId:'x'})
  await expect(storeIncomingMail(incoming,actor.id,'x')).resolves.toEqual({id:'existing',productionId:'x'})
  expect(mocks.createMail).not.toHaveBeenCalled()
 })
})

describe('E2 scoped mail reads',()=>{
 const owner={...actor,roleCodes:['manager_designer']} as SessionUser
 it('filters messages by current project ownership in the data query',async()=>{
  await listProductionMail('x',owner)
  expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({where:{productionId:'x',Production:{deletedAt:null,Project:{deletedAt:null,managerId:owner.id}}}}))
 })
 it('filters attachment content by current ownership in the same query',async()=>{
  mocks.attachment.mockResolvedValue(null)
  await expect(getProductionMailAttachment('foreign',owner)).resolves.toBeNull()
  expect(mocks.attachment).toHaveBeenCalledWith(expect.objectContaining({where:{id:'foreign',Mail:{Production:{deletedAt:null,Project:{deletedAt:null,managerId:owner.id}}}}}))
 })
 it('denies unmatched triage to manager before query',()=>{
  expect(()=>listProductionMail(null,owner)).toThrow()
  expect(mocks.list).not.toHaveBeenCalled()
 })
 it('allows supply unmatched incoming only',async()=>{
  await listProductionMail(null,actor)
  expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({where:{productionId:null,direction:'incoming'}}))
 })
 for(const role of ['storekeeper','accountant']){
  it('denies attachment and list for '+role,async()=>{
   const denied={...actor,roleCodes:[role]} as SessionUser
   await expect(getProductionMailAttachment('x',denied)).rejects.toMatchObject({statusCode:404})
   expect(()=>listProductionMail('x',denied)).toThrow()
   expect(mocks.attachment).not.toHaveBeenCalled()
   expect(mocks.list).not.toHaveBeenCalled()
  })
 }
})

describe('F2 mail calendar parity',()=>{
 it.each(['2026-02-29','2026-04-31','2026-01-01T00:00:00Z','2026-01-01T00:00:00+10:00',42,true,null,''])('rejects invalid confirmation %j before writes',async value=>{
  await expect(confirmProductionMailDate('x',value,actor)).rejects.toMatchObject({statusCode:400})
  expect(mocks.transaction).not.toHaveBeenCalled()
  expect(mocks.update).not.toHaveBeenCalled()
 })
 it('stores leap date at UTC midnight',async()=>{
  mocks.find.mockResolvedValue({projectId:'p',status:'planning',Project:{managerId:'owner',status:'active'},plannedStartDate:new Date('2028-02-01')})
  await confirmProductionMailDate('x','2028-02-29',actor)
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({plannedEndDate:new Date('2028-02-29T00:00:00Z')})}))
 })
})
