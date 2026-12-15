import {describe,it,expect,vi} from 'vitest'
vi.mock('@/lib/auth/session',()=>({getSession:vi.fn()}))
import {stagePatch} from '@/lib/db/project-stage-lifecycle'
const current={status:'active',startDate:new Date('2099-06-01'),endDate:new Date('2099-06-30'),completedAt:null}
describe('project stage patch',()=>{
 it('validates merged dates and calendar days',()=>{
  for(const body of [{startDate:'2099-07-01'},{endDate:'2099-05-31'},{startDate:'2099-02-29'},{endDate:'2099-06-01T24:00:00Z'}])expect(()=>stagePatch(current,body)).toThrow()
  expect(stagePatch(current,{endDate:'2099-06-01'}).endDate).toEqual(current.startDate)
 })
 it('sets server or explicit completion time and preserves existing timestamp',()=>{
  const now=new Date('2099-06-15')
  expect(stagePatch(current,{status:'completed'},now).completedAt).toEqual(now)
  expect(stagePatch(current,{status:'completed',completedAt:'2099-06-20'},now).completedAt).toEqual(new Date('2099-06-20'))
  expect(stagePatch({...current,status:'completed',completedAt:now},{},new Date('2099-06-21')).completedAt).toEqual(now)
 })
 it('clears completion on reopen and rejects independent completion metadata',()=>{
  expect(stagePatch({...current,status:'completed',completedAt:new Date()},{status:'blocked'}).completedAt).toBeNull()
  for(const body of [{completedAt:'2099-06-20'},{status:'completed',completedAt:null},{status:null},{status:'fake'},{projectId:'fake'}])expect(()=>stagePatch(current,body)).toThrow()
 })
})
