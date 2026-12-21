import {vi} from 'vitest'
vi.hoisted(()=>{process.env.AUTH_SECRET ||= 'unit-test-only-production-secret-not-for-runtime'})
import {describe,it,expect} from 'vitest'
import {parseDate,validateProgress,objectBody} from '@/lib/db/production-lifecycle'
describe('production validation',()=>{
 it('rejects invalid and nonfinite progress',()=>{for(const n of [-1,101,NaN,Infinity,'10',null])expect(()=>validateProgress(n)).toThrow();expect(validateProgress(0)).toBe(0);expect(validateProgress(100)).toBe(100)})
 it('rejects invalid calendar dates',()=>{for(const d of ['2026-02-30','garbage',123])expect(()=>parseDate(d)).toThrow();expect(parseDate('2026-12-16')).toEqual(new Date('2026-12-16'))})
 it('rejects unknown fields and malformed bodies',()=>{for(const b of [null,[],{id:'spoof'}])expect(()=>objectBody(b,['name'])).toThrow();expect(objectBody({name:'x'},['name'])).toEqual({name:'x'})})
})
