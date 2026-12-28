import {vi} from 'vitest'
vi.hoisted(()=>{process.env.AUTH_SECRET ||= 'unit-test-only-production-secret-not-for-runtime'})
import {describe,it,expect} from 'vitest'
import {parseDate,validateProgress,objectBody,stageFields} from '@/lib/db/production-lifecycle'
describe('production validation',()=>{
 it('rejects invalid and nonfinite progress',()=>{for(const n of [-1,101,NaN,Infinity,'10',null])expect(()=>validateProgress(n)).toThrow();expect(validateProgress(0)).toBe(0);expect(validateProgress(100)).toBe(100)})
 it('rejects invalid calendar dates',()=>{for(const d of ['2026-02-30','garbage',123])expect(()=>parseDate(d)).toThrow();expect(parseDate('2026-12-16')).toEqual(new Date('2026-12-16'))})
 it('rejects unknown fields and malformed bodies',()=>{for(const b of [null,[],{id:'spoof'}])expect(()=>objectBody(b,['name'])).toThrow();expect(objectBody({name:'x'},['name'])).toEqual({name:'x'})})
})

describe('F3 stage and mutation validation',()=>{
 const base={code:'CUSTOM',name:'Custom',order:9}
 it('rejects empty and mixed unknown commands',()=>{
  expect(()=>objectBody({},['notes'],true)).toThrow()
  expect(objectBody({},['notes'])).toEqual({})
  expect(()=>objectBody({notes:'ok',id:'spoof'},['notes'])).toThrow()
 })
 it.each([null,'',false,42])('rejects explicit invalid stage status %j',status=>{
  expect(()=>stageFields({...base,status})).toThrow()
 })
 it('defaults omitted status to pending',()=>{expect(stageFields(base)).toMatchObject({status:'pending',completedAt:null})})
 it('rejects empty completion timestamp',()=>{expect(()=>stageFields({...base,status:'completed',completedAt:''})).toThrow()})
 it('rejects completion before start',()=>{expect(()=>stageFields({...base,status:'completed',startDate:'2028-03-01',completedAt:'2028-02-29'})).toThrow()})
 it('rejects completion timestamp for active stage',()=>{expect(()=>stageFields({...base,status:'active',completedAt:'2028-02-29'})).toThrow()})
 it('generates completion timestamp when omitted or null',()=>{
  for(const payload of [{...base,status:'completed'},{...base,status:'completed',completedAt:null}])expect(stageFields(payload).completedAt).toBeInstanceOf(Date)
 })
 it('preserves fractional progress',()=>{expect(validateProgress(12.5)).toBe(12.5)})
})
