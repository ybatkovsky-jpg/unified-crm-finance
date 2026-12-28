import {describe,it,expect,vi} from 'vitest'
vi.hoisted(()=>{process.env.AUTH_SECRET ||= 'unit-test-only-production-secret-not-for-runtime'})
import {parseAllocation,allocationRoles} from '@/lib/db/production-allocation'
describe('production allocation command',()=>{
 it('normalizes fractional demand exactly',()=>expect(parseAllocation({bomItemId:'bom-1',quantity:0.123456})).toEqual({bomItemId:'bom-1',quantityMicros:123456}))
 it.each([0,-1,0.0000001,NaN,Infinity,'1',null,undefined])('rejects invalid quantity %s',quantity=>expect(()=>parseAllocation({bomItemId:'bom-1',quantity})).toThrow())
 it.each([null,[],{}, {bomItemId:'',quantity:1},{bomItemId:' ',quantity:1},{bomItemId:'bom-1',quantity:1,productionId:'foreign'},{bomItemId:'bom-1',quantity:1,actorId:'admin'}])('rejects malformed or spoofed command %j',value=>expect(()=>parseAllocation(value)).toThrow())
 it('restricts allocation to leadership and supply',()=>expect([...allocationRoles].sort()).toEqual(['admin','director','supply']))
})
