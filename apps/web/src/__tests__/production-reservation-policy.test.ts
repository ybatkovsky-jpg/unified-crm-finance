import {vi} from 'vitest'
vi.hoisted(()=>{process.env.AUTH_SECRET ||= 'unit-test-only-production-secret-not-for-runtime'})
import {describe,it,expect} from 'vitest'
import {parseProductionReserve,productionReserveRoles} from '../lib/db/production-reservation'
const valid={warehouseItemId:'stock',bomItemId:'bom',quantity:1.25,reason:'Synthetic allocation',idempotencyKey:'reserve-test-00001'}
describe('explicit production reserve command',()=>{
 it('accepts fractional quantities',()=>expect(parseProductionReserve(valid)).toEqual(valid))
 it.each([0,-1,NaN,Infinity,0.0000001,'1',null])('rejects invalid quantity %s',quantity=>expect(()=>parseProductionReserve({...valid,quantity})).toThrow())
 it.each([{reason:''},{reason:' '},{idempotencyKey:'short'},{productionId:'foreign'},{source:'manual'},{reservationId:'legacy'},{bomItemId:''},{warehouseItemId:null}])('rejects invalid or injected fields %j',patch=>expect(()=>parseProductionReserve({...valid,...patch})).toThrow())
 it('excludes manager and accountant from allocation roles',()=>{
  expect(productionReserveRoles).toEqual(['admin','director','supply','storekeeper'])
 })
})
