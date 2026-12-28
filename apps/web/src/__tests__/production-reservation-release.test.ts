import {describe,it,expect,vi,beforeEach} from 'vitest'
import type {Prisma} from '@prisma/client'
import {releaseProductionReservations} from '../lib/db/production-reservation-release'
import {warehouse} from '../lib/db/warehouse'
vi.mock('../lib/db/warehouse',()=>({warehouse:{applyTransaction:vi.fn()}}))
const row={id:'r1',warehouseItemId:'stock',productionId:'p1',projectId:'project',bomItemId:'bom',remaining:2,source:'production'}
function fixture(rows=[row],fresh=row){
 const tx={$queryRaw:vi.fn().mockResolvedValue([]),warehouseReservation:{findMany:vi.fn().mockResolvedValue(rows),findUniqueOrThrow:vi.fn().mockResolvedValue(fresh)}}
 return {tx,client:tx as unknown as Prisma.TransactionClient}
}
describe('terminal production reservation release',()=>{
 beforeEach(()=>vi.resetAllMocks())
 it('selects only positive owned reservations and releases exact remainder',async()=>{
  const {tx,client}=fixture()
  await releaseProductionReservations(client,'p1','project','actor','cancel')
  expect(tx.warehouseReservation.findMany).toHaveBeenCalledWith({where:{productionId:'p1',source:'production',remaining:{gt:0}},orderBy:[{warehouseItemId:'asc'},{id:'asc'}]})
  expect(warehouse.applyTransaction).toHaveBeenCalledWith('stock',{type:'release',quantity:2,bomItemId:'bom',reservationId:'r1',notes:'cancel'},client,undefined,undefined,undefined,{actorId:'actor'})
 })
 it('does not release an exhausted reservation after locking',async()=>{
  const {client}=fixture([row],{...row,remaining:0})
  await releaseProductionReservations(client,'p1','project','actor','cancel')
  expect(warehouse.applyTransaction).not.toHaveBeenCalled()
 })
 it('does not write on repeated empty selection',async()=>{
  const {client}=fixture([])
  await releaseProductionReservations(client,'p1','project','actor','cancel')
  expect(warehouse.applyTransaction).not.toHaveBeenCalled()
 })
 it('fails closed on inconsistent ownership',async()=>{
  const {client}=fixture([row],{...row,productionId:'foreign'})
  await expect(releaseProductionReservations(client,'p1','project','actor','cancel')).rejects.toThrow()
  expect(warehouse.applyTransaction).not.toHaveBeenCalled()
 })
 it('propagates failure to the enclosing transaction',async()=>{
  const {client}=fixture()
  vi.mocked(warehouse.applyTransaction).mockRejectedValueOnce(new Error('injected failure'))
  await expect(releaseProductionReservations(client,'p1','project','actor','cancel')).rejects.toThrow('injected failure')
 })
})
