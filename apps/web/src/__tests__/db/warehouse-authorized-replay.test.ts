import {createHash} from 'node:crypto'
import {beforeEach,describe,it,expect,vi} from 'vitest'
vi.hoisted(()=>{process.env.AUTH_SECRET ??= 'warehouse-replay-unit-test-only-secret'})
const m=vi.hoisted(()=>({transaction:vi.fn(),query:vi.fn(),lookup:vi.fn(),movement:vi.fn(),stock:vi.fn(),write:vi.fn(),session:vi.fn(),object:vi.fn(),valuation:vi.fn()}))
vi.mock('@/lib/db/prisma',()=>({prisma:{$transaction:m.transaction}}))
import {warehouse} from '@/lib/db/warehouse'
const input={type:'out' as const,quantity:1,bomItemId:'b',productionId:'p'}
const key='warehouse-replay-test-001'
const hash=createHash('sha256').update(JSON.stringify({warehouseItemId:'w',...input,notes:null})).digest('hex')
const tx={$queryRaw:m.query,inventoryValuation:{findUnique:m.valuation},warehouseOperationIdempotency:{findUnique:m.lookup,create:m.write},warehouseTransaction:{findUnique:m.movement,create:m.write},warehouseItem:{findUnique:m.stock,update:m.write}}
function call(quantity=1,idempotencyKey=key){
 return warehouse.applyTransaction('w',{...input,quantity},undefined,undefined,undefined,undefined,{actorId:'actor',idempotencyKey,authorizeSession:m.session,authorizeObject:m.object})
}
beforeEach(()=>{
 vi.resetAllMocks()
 m.transaction.mockImplementation(async fn=>fn(tx))
 m.lookup.mockResolvedValue({requestHash:hash,transactionId:'movement'})
 m.movement.mockResolvedValue({id:'movement'})
 m.stock.mockResolvedValue({id:'w'})
 m.valuation.mockResolvedValue(null)
})
describe('actual warehouse repository authorized replay',()=>{
 it('returns same movement for same key and payload without writes',async()=>{
  await expect(call()).resolves.toEqual({item:{id:'w'},transaction:{id:'movement'}})
  await expect(call()).resolves.toEqual({item:{id:'w'},transaction:{id:'movement'}})
  expect(m.write).not.toHaveBeenCalled()
  expect(m.session.mock.invocationCallOrder[0]).toBeLessThan(m.query.mock.invocationCallOrder[0])
  expect(m.object.mock.invocationCallOrder[0]).toBeLessThan(m.lookup.mock.invocationCallOrder[0])
 })
 it('rejects changed payload with same key',async()=>{
  await expect(call(2)).rejects.toMatchObject({statusCode:409})
  expect(m.movement).not.toHaveBeenCalled();expect(m.write).not.toHaveBeenCalled()
 })
 it('does not disclose replay after revoked session',async()=>{
  m.session.mockRejectedValue(Object.assign(new Error('revoked'),{status:401}))
  await expect(call()).rejects.toMatchObject({status:401})
  expect(m.query).not.toHaveBeenCalled();expect(m.lookup).not.toHaveBeenCalled()
 })
 it('does not disclose replay after object permission loss',async()=>{
  m.object.mockRejectedValue(Object.assign(new Error('forbidden'),{status:403}))
  await expect(call()).rejects.toMatchObject({status:403})
  expect(m.lookup).not.toHaveBeenCalled();expect(m.write).not.toHaveBeenCalled()
 })
 it('rechecks authorization on P2002 fallback',async()=>{
  m.transaction.mockRejectedValueOnce({code:'P2002'})
  m.session.mockRejectedValueOnce(Object.assign(new Error('revoked'),{status:401}))
  await expect(call()).rejects.toMatchObject({status:401})
  expect(m.transaction).toHaveBeenCalledTimes(2)
  expect(m.lookup).not.toHaveBeenCalled()
 })
 it('uses the requested key in the replay lookup',async()=>{
  await call(1,'warehouse-replay-test-002')
  expect(m.lookup).toHaveBeenCalledWith({where:{actorId_operation_idempotencyKey:expect.objectContaining({actorId:'actor',idempotencyKey:'warehouse-replay-test-002'})}})
 })
})
