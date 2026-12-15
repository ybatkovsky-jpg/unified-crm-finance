import {describe,it,expect,vi} from 'vitest'
// Validator tests do not require a live session or JWT signing secret.
vi.mock('@/lib/auth/session',()=>({getSession:vi.fn()}))
import {installationFields,money,deliveryFields} from '@/lib/db/logistics-access'
describe('logistics validation',()=>{
 it('rejects invalid monetary values',()=>{for(const x of [-1,NaN,Infinity,'5',0.001])expect(()=>money(x)).toThrow();expect(money(5.25)).toBe(5.25)})
 it('rejects invalid installation fields',()=>{for(const b of [{status:'completed'},{advancePercent:101},{plannedStartDate:'2099-02-29'},{notes:5}])expect(()=>installationFields(b)).toThrow();expect(installationFields({cost:0,advancePercent:30})).toEqual({cost:0,advancePercent:30})})
 it('rejects spoofed delivery fields and invalid dates',()=>{for(const b of [{status:'delivered'},{estimatedDate:'bad'},{cost:-1}])expect(()=>deliveryFields(b)).toThrow();expect(deliveryFields({trackingNumber:'A'}).fields).toEqual({trackingNumber:'A'})})
})
