import {describe,it,expect,vi} from 'vitest'
// Validator tests do not require a live session or JWT signing secret.
vi.mock('@/lib/auth/session',()=>({getSession:vi.fn()}))
import {installationFields,money,deliveryFields,logisticsProjectScope} from '@/lib/db/logistics-access'
describe('logistics validation',()=>{
 it('keeps the existing delivery read, create/status and metadata roles separate',()=>{
  const actor={id:'owner',name:'Test',email:'test@example.test',isActive:true}
  const supply={...actor,roleCodes:['supply' as const]}
  const director={...actor,roleCodes:['director' as const]}
  const manager={...actor,roleCodes:['manager_designer' as const]}
  const admin={...actor,roleCodes:['admin' as const]}
  const own={deletedAt:null,managerId:'owner'},all={deletedAt:null}
  for(const user of [supply,director]){expect(logisticsProjectScope(user,'read')).toEqual(all);expect(logisticsProjectScope(user,'create')).toEqual(all);expect(logisticsProjectScope(user,'delivery-status')).toEqual(all);expect(logisticsProjectScope(user,'metadata')).toEqual(own)}
  for(const mode of ['read','create','delivery-status','metadata'] as const){expect(logisticsProjectScope(manager,mode)).toEqual(own);expect(logisticsProjectScope(admin,mode)).toEqual(all)}
 })
 it('rejects invalid monetary values',()=>{for(const x of [-1,NaN,Infinity,'5',0.001])expect(()=>money(x)).toThrow();expect(money(5.25)).toBe(5.25)})
 it('rejects invalid installation fields',()=>{for(const b of [{status:'completed'},{advancePercent:101},{plannedStartDate:'2099-02-29'},{notes:5}])expect(()=>installationFields(b)).toThrow();expect(installationFields({cost:0,advancePercent:30})).toEqual({cost:0,advancePercent:30})})
 it('rejects spoofed delivery fields and invalid dates',()=>{for(const b of [{status:'delivered'},{estimatedDate:'bad'},{cost:-1}])expect(()=>deliveryFields(b)).toThrow();expect(deliveryFields({trackingNumber:'A'}).fields).toEqual({trackingNumber:'A'})})
})
