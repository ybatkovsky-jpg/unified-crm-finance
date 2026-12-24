import {beforeEach,describe,expect,it,vi} from 'vitest'
const m=vi.hoisted(()=>({transaction:vi.fn(),lock:vi.fn(),leader:vi.fn(),session:vi.fn()}))
vi.mock('@/lib/auth/session',()=>({getSessionForUpdate:m.session,getSession:m.session}))
vi.mock('@/lib/db/prisma',()=>({prisma:{$transaction:m.transaction}}))
vi.mock('@/lib/auth/user-mutation',()=>({lockUserAdministration:m.lock,hasLiveLeadership:m.leader}))
import {cancelProduction} from '@/lib/db/production-cancellation'
const input={productionId:'p',actorId:'a',command:{reason:'reason',idempotencyKey:'cancel-test-000001'}}
const record={...input.command,productionId:'p',actorId:'a',previousStatus:'active',createdAt:new Date()}
const tx={$queryRaw:vi.fn(),productionCancellation:{findUnique:vi.fn(),create:vi.fn()},production:{update:vi.fn()},workshopWipMovement:{aggregate:vi.fn()}}
const deps={lockFinancialWriter:vi.fn(),setHistoryContext:vi.fn(),enqueueOutbox:vi.fn(),processOutbox:vi.fn()}
beforeEach(()=>{
 vi.resetAllMocks()
 m.transaction.mockImplementation(async fn=>fn(tx))
 m.leader.mockResolvedValue(true)
 m.session.mockResolvedValue({id:'a',roleCodes:['director']})
 tx.$queryRaw.mockResolvedValueOnce([{one:1}]).mockResolvedValueOnce([{id:'p',projectId:'j',status:'active',deletedAt:null}]).mockResolvedValueOnce([{id:'j',status:'active',deletedAt:null}])
 tx.productionCancellation.findUnique.mockResolvedValue(null)
 tx.productionCancellation.create.mockResolvedValue(record)
 tx.workshopWipMovement.aggregate.mockResolvedValue({_sum:{quantityMicros:0n,valueKopecks:0n}})
 deps.enqueueOutbox.mockResolvedValue('event')
})
describe('cancelProduction orchestration',()=>{
 it('writes metadata, terminal state and event in order',async()=>{
  const result=await cancelProduction(input,deps)
  expect(result).toMatchObject({status:'cancelled',replayed:false})
  expect(result.cancellation).not.toHaveProperty('idempotencyKey')
  expect(tx.production.update).toHaveBeenCalledWith({where:{id:'p'},data:{status:'cancelled',updatedAt:expect.any(Date)}})
  expect(deps.setHistoryContext.mock.invocationCallOrder[0]).toBeLessThan(tx.productionCancellation.create.mock.invocationCallOrder[0])
  expect(tx.productionCancellation.create.mock.invocationCallOrder[0]).toBeLessThan(tx.production.update.mock.invocationCallOrder[0])
  expect(tx.production.update.mock.invocationCallOrder[0]).toBeLessThan(deps.enqueueOutbox.mock.invocationCallOrder[0])
  expect(deps.processOutbox).toHaveBeenCalledWith('event')
 })
 it('rejects revoked leadership before writes',async()=>{
  m.session.mockResolvedValue({id:'a',roleCodes:['supply']})
  await expect(cancelProduction(input,deps)).rejects.toMatchObject({statusCode:403})
  expect(tx.productionCancellation.create).not.toHaveBeenCalled()
  expect(deps.lockFinancialWriter).not.toHaveBeenCalled()
 })
 it('rejects revoked session before replay lookup',async()=>{
  m.session.mockResolvedValue(null)
  await expect(cancelProduction(input,deps)).rejects.toMatchObject({status:401})
  expect(tx.productionCancellation.findUnique).not.toHaveBeenCalled()
  expect(deps.lockFinancialWriter).not.toHaveBeenCalled()
 })
 it('does not process event after transaction failure',async()=>{
  deps.enqueueOutbox.mockRejectedValue(new Error('injected'))
  await expect(cancelProduction(input,deps)).rejects.toThrow('injected')
  expect(deps.processOutbox).not.toHaveBeenCalled()
 })
 it('returns committed cancellation despite consumer failure',async()=>{
  deps.processOutbox.mockRejectedValue(new Error('consumer unavailable'))
  const spy=vi.spyOn(console,'error').mockImplementation(()=>{})
  try{await expect(cancelProduction(input,deps)).resolves.toMatchObject({status:'cancelled'})}finally{spy.mockRestore()}
 })
  it('replays without new writes',async()=>{
  tx.$queryRaw.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([{id:'p',projectId:'j',status:'cancelled',deletedAt:null}]).mockResolvedValueOnce([{id:'j',status:'completed',deletedAt:null}])
  tx.productionCancellation.findUnique.mockResolvedValueOnce(record)
  await expect(cancelProduction(input,deps)).resolves.toMatchObject({replayed:true})
  expect(tx.production.update).not.toHaveBeenCalled()
  expect(deps.enqueueOutbox).not.toHaveBeenCalled()
  })
  it('rejects cancellation while the production has positive WIP',async()=>{
   tx.workshopWipMovement.aggregate.mockResolvedValue({_sum:{quantityMicros:1_000_000n,valueKopecks:0n}})
   await expect(cancelProduction(input,deps)).rejects.toMatchObject({statusCode:409,message:expect.stringContaining('НЗП')})
   expect(tx.productionCancellation.create).not.toHaveBeenCalled()
   expect(tx.production.update).not.toHaveBeenCalled()
  })
})
