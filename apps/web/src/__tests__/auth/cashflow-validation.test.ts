import { describe,expect,it } from 'vitest';
import { parsePaymentPlan,validPaymentDate,assertPlanTransition } from '@/lib/db/cashflow-validation';
const sample={date:'2026-12-16',type:'expense',amount:100.25};
describe('cashflow plan validation',()=>{
  it.each(['2026-12-16','2024-02-29','2026-12-16T12:30:00Z','2026-12-16T12:30:00.123+03:00'])('valid date %s',v=>expect(validPaymentDate(v)).toBe(true));
  it.each(['2026-02-29','2026-04-31','2026-13-01','2026-12-32','2026-1-1','2026-12-16T12:00:00','x',null])('rejects date %s',v=>expect(validPaymentDate(v)).toBe(false));
  it.each([0,-1,1.001,Infinity,NaN,'100',null])('rejects amount %s',amount=>expect(()=>parsePaymentPlan({...sample,amount})).toThrow());
  it.each(['paid','cancelled','unknown'])('rejects creation status %s',status=>expect(()=>parsePaymentPlan({...sample,status})).toThrow());
  it('rejects forged paid patch with conflict',()=>expect(()=>parsePaymentPlan({status:'paid'},true)).toThrow());
  it('rejects forged database fields',()=>expect(()=>parsePaymentPlan({id:'forged'},true)).toThrow());
  it('permits explicit cancellation',()=>expect(parsePaymentPlan({status:'cancelled'},true)).toEqual({status:'cancelled'}));
  it.each(['paid','cancelled','unknown'])('blocks mutation of %s',status=>expect(()=>assertPlanTransition(status,'planned')).toThrow());
  it('permits rescheduling',()=>expect(()=>assertPlanTransition('planned','scheduled')).not.toThrow());
  it('rejects direct paid transition',()=>expect(()=>assertPlanTransition('scheduled','paid')).toThrow());
});
