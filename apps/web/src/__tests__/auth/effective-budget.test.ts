import {describe,it,expect} from 'vitest';
import {budgetWindow,distributeBudget,effectiveBudget,compareBudgetRows,budgetMeta,projectBudgetView,type BudgetInput} from '@/lib/finance/effective-budget';
import {fromKopecks,sumKopecks} from '@/lib/finance/money';
const b=(id:string,period:string,amount:number,projectId:string|null='p',categoryId='c'):BudgetInput=>({id,period,amount,projectId,categoryId});
const annual=b('y','2097',120.05),quarter=b('q','2097-Q1',60.01),month=b('m','2097-02',30.03);
const selected=(period:string)=>budgetWindow(period)!.months;
const tx=(month:number,amount:number,categoryId='c',projectId:string|null='p')=>({date:new Date(2097,month-1,15),amount,categoryId,projectId});
describe('effective budget',()=>{
 it('annual distributes residual to first five months',()=>{const rows=distributeBudget(annual);expect(rows.map(s=>s.amount)).toEqual([1001n,1001n,1001n,1001n,1001n,1000n,1000n,1000n,1000n,1000n,1000n,1000n]);expect(sumKopecks(rows,s=>s.amount)).toBe(12005n)});
 it('quarter distributes a residual kopeck to January',()=>expect(distributeBudget(quarter).map(s=>s.amount)).toEqual([2001n,2000n,2000n]));
 it('month overrides quarter and year',()=>{const p=effectiveBudget([annual,quarter,month],selected('2097-02'));expect(p.total).toBe(3003n);expect(p.allocations[0].budgetId).toBe('m');expect(budgetMeta(p).overriddenMonthShares).toBe(2)});
 it('quarter effective total excludes overridden share',()=>expect(effectiveBudget([annual,quarter,month],selected('2097-Q1')).total).toBe(7004n));
 it('year effective total uses unmodified remaining shares',()=>expect(effectiveBudget([annual,quarter,month],selected('2097')).total).toBe(16006n));
 it('zero replaces broader budget',()=>expect(effectiveBudget([annual,quarter,b('zero','2097-02',0)],selected('2097-02')).total).toBe(0n));
 it('isolates categories and project/org scopes',()=>expect(effectiveBudget([annual,quarter,month,b('org','2097-02',1,null),b('another','2097-02',2,'p2'),b('category','2097-02',3,'p','other')],selected('2097-02')).total).toBe(3603n));
 it('clips after distribution, not before',()=>expect(effectiveBudget([annual],selected('2097-12')).total).toBe(1000n));
 it('rolling window crosses year and uses same months',()=>{const w=budgetWindow('3m',new Date(2097,0,15))!;expect(w.months).toEqual(['2096-11','2096-12','2097-01']);expect(effectiveBudget([annual,b('last','2096-Q4',30.01)],w.months).total).toBe(3001n)});
 it('all has no comparison window',()=>expect(budgetWindow('all')).toBeNull());
 it.each(['2097-00','2097-13','0m','121m','2097-Q5'])('invalid window %s rejected',p=>expect(()=>budgetWindow(p)).toThrow());
 it('flags invalid legacy period without allocating',()=>{const p=effectiveBudget([b('bad','2097-13',1),annual]);expect(p.invalidBudgetIds).toEqual(['bad']);expect(p.total).toBe(12005n)});
 it('rejects duplicate same-level even behind monthly winner',()=>expect(()=>effectiveBudget([month,annual,b('dup','2097',100)],selected('2097-02'))).toThrow());
 it('independent of input order',()=>expect(effectiveBudget([month,quarter,annual],selected('2097')).total).toBe(16006n));
 it('assigns each fact exactly once and reports unallocated separately',()=>{const c=compareBudgetRows([annual,quarter,month],[tx(1,0.1),tx(2,0.2),tx(3,0.3),tx(4,0.4),tx(2,0.5,'no-plan')],selected('2097'));expect(c.rows.map(r=>[r.budgetId,r.budgeted,r.actual])).toEqual([['y',90.02,0.4],['q',40.01,0.4],['m',30.03,0.2]]);expect(c.allocatedActual).toBe(100n);expect(c.unallocated).toEqual({amount:50n,count:1});expect(c.rows[0].overriddenMonths).toEqual(['2097-01','2097-02','2097-03']);expect(c.rows[2].originalBudgeted).toBe(30.03)});
 it('bounded comparison ignores facts outside months',()=>{const c=compareBudgetRows([annual,quarter,month],[tx(1,1),tx(2,2),tx(3,3)],selected('2097-02'));expect(c.allocatedActual).toBe(200n);expect(c.rows[0].budgeted).toBe(0);expect(c.unallocated.count).toBe(0)});
 it('all rows keep covered facts separate from unbudgeted history',()=>{const c=compareBudgetRows([month],[tx(2,0.2),tx(3,0.3)]);expect(fromKopecks(c.allocatedActual)).toBe(0.2);expect(fromKopecks(c.unallocated.amount)).toBe(0.3)});
});

it('project widget reports effective annual totals, explicit zero and invalid legacy rows',()=>{
 const view=projectBudgetView([annual,quarter,month,b('invalid','2097-13',1),b('zero','2097-03',0),b('income','2097',100,'p','income'),b('previous','2096',2)].map(row=>({...row,Category:{type:row.categoryId==='income'?'income':'expense'}})))
 expect(view.years).toEqual([{year:'2097',income:100,expense:140.06},{year:'2096',income:0,expense:2}])
 expect(view.invalidBudgetIds).toEqual(['invalid'])
 expect(view.rows.find(r=>r.budgetId==='y')).toMatchObject({effectiveAmount:90.02,overriddenMonths:['2097-01','2097-02','2097-03']})
 expect(view.rows.find(r=>r.budgetId==='zero')).toMatchObject({effectiveAmount:0,invalidPeriod:false})
 expect(view.rows.find(r=>r.budgetId==='invalid')).toMatchObject({effectiveAmount:0,invalidPeriod:true})
})
