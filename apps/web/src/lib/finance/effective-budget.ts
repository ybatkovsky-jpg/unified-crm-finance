import {monthsInRange,validReportPeriod,parsePeriodToDateRange} from '@/lib/periods';
import {validBudgetPeriod} from '@/lib/db/budget-validation';
import {toKopecks,fromKopecks,sumKopecks,percent} from './money';

export const BUDGET_RULE='month_over_quarter_over_year' as const;
export type BudgetInput={id:string;projectId:string|null;categoryId:string;period:string;amount:unknown};
export type BudgetShare={budgetId:string;projectId:string|null;categoryId:string;month:string;amount:bigint;priority:number};
export const monthKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`;
const key=(projectId:string|null,categoryId:string,month:string)=>JSON.stringify([projectId,categoryId,month]);
export function budgetWindow(period:string,now=new Date()){
  if(!validReportPeriod(period,true))throw new Error('Unsupported budget comparison period');
  return period==='all'?null:{range:parsePeriodToDateRange(period,now)!,months:monthsInRange(period,now)};
}
/** Distribute the original budget before clipping; earlier months receive remaining kopecks. */
export function distributeBudget(budget:BudgetInput):BudgetShare[]{
  if(!validBudgetPeriod(budget.period))return [];
  const months=monthsInRange(budget.period);
  const total=toKopecks(budget.amount);
  if(total<0n)throw new Error('Negative budget');
  const count=BigInt(months.length), quotient=total/count, remainder=total%count;
  const priority=months.length===1?3:months.length===3?2:1;
  return months.map((month,i)=>({budgetId:budget.id,projectId:budget.projectId,categoryId:budget.categoryId,month,amount:quotient+(BigInt(i)<remainder?1n:0n),priority}));
}
/** Resolve by scope, category and calendar month. No redistribution of overridden shares. */
export function effectiveBudget(budgets:readonly BudgetInput[],months?:readonly string[]){
  const selected=months?new Set(months):null;
  const winners=new Map<string,BudgetShare>();
  const candidates:BudgetShare[]=[];
  const levels=new Set<string>();
  const invalidBudgetIds:string[]=[];
  for(const budget of budgets){
    const shares=distributeBudget(budget);
    if(!shares.length){invalidBudgetIds.push(budget.id);continue;}
    for(const share of shares){
      if(selected&&!selected.has(share.month))continue;
      candidates.push(share);
      const k=key(share.projectId,share.categoryId,share.month);
      const level=JSON.stringify([k,share.priority]);
      if(levels.has(level))throw new Error('Duplicate budget for scope, category and period');
      levels.add(level);
      const prior=winners.get(k);
      if(!prior||prior.priority<share.priority)winners.set(k,share);
    }
  }
  const allocations=[...winners.values()];
  const overridden=candidates.filter(s=>winners.get(key(s.projectId,s.categoryId,s.month))?.budgetId!==s.budgetId);
  return {allocations,overridden,invalidBudgetIds,total:sumKopecks(allocations,s=>s.amount),winners};
}
export function budgetMeta(plan:ReturnType<typeof effectiveBudget>){
  return {rule:BUDGET_RULE,overriddenMonthShares:plan.overridden.length,invalidBudgetIds:plan.invalidBudgetIds,effectiveBudgetCount:new Set(plan.allocations.map(s=>s.budgetId)).size};
}
/** A transaction is assigned once, only to the winning budget of its scope/category/month. */
export function compareBudgetRows(budgets:readonly BudgetInput[],actuals:readonly {projectId:string|null;categoryId:string;date:Date;amount:unknown;type?:string}[],months?:readonly string[]){
  const plan=effectiveBudget(budgets,months);
  const byBudget=new Map<string,bigint>(),actualByBudget=new Map<string,bigint>(),unallocated={amount:0n,count:0};
  const unallocatedByType=new Map<string,{amount:bigint;count:number}>();
  for(const s of plan.allocations)byBudget.set(s.budgetId,(byBudget.get(s.budgetId)??0n)+s.amount);
  const selected=months?new Set(months):null;
  for(const t of actuals){
    const month=monthKey(t.date);
    if(selected&&!selected.has(month))continue;
    const winner=plan.winners.get(key(t.projectId,t.categoryId,month));
    const amount=toKopecks(t.amount);
    if(winner)actualByBudget.set(winner.budgetId,(actualByBudget.get(winner.budgetId)??0n)+amount);
    else{
      unallocated.amount+=amount;unallocated.count++;
      const type=t.type??'unknown';
      const bucket=unallocatedByType.get(type)??{amount:0n,count:0};
      bucket.amount+=amount;bucket.count++;
      unallocatedByType.set(type,bucket);
    }
  }
  const allocatedActual=sumKopecks([...actualByBudget.values()],v=>v);
  const rows=budgets.map(b=>{
    const budgeted=byBudget.get(b.id)??0n,actual=actualByBudget.get(b.id)??0n;
    return {budgetId:b.id,originalBudgeted:fromKopecks(toKopecks(b.amount)),budgeted:fromKopecks(budgeted),actual:fromKopecks(actual),variance:fromKopecks(budgeted-actual),percentUsed:percent(actual,budgeted),invalidPeriod:plan.invalidBudgetIds.includes(b.id),effectiveMonths:plan.allocations.filter(s=>s.budgetId===b.id).map(s=>s.month).sort(),overriddenMonths:plan.overridden.filter(s=>s.budgetId===b.id).map(s=>s.month).sort()};
  });
  return {rows,plan,allocatedActual,actualByBudget,unallocated,unallocatedByType};
}

/** Project widget: exact effective amounts from the same resolver, grouped by calendar year and category type. */
export function projectBudgetView(budgets: readonly (BudgetInput & { Category?: { type: string } | null })[]) {
  const comparison = compareBudgetRows(budgets, [])
  const types = new Map(budgets.map(b => [b.id, b.Category?.type]))
  const years = new Map<string, { income: bigint; expense: bigint }>()
  for (const share of comparison.plan.allocations) {
    const year = share.month.slice(0, 4)
    const totals = years.get(year) ?? { income: 0n, expense: 0n }
    const type = types.get(share.budgetId)
    if (type !== 'income' && type !== 'expense') throw new Error('Invalid budget category type')
    totals[type] += share.amount
    years.set(year, totals)
  }
  return {
    ...budgetMeta(comparison.plan),
    years: [...years].sort(([a],[b]) => b.localeCompare(a)).map(([year,t]) => ({ year, income: fromKopecks(t.income), expense: fromKopecks(t.expense) })),
    rows: comparison.rows.map(row => ({ budgetId: row.budgetId, effectiveAmount: row.budgeted, overriddenMonths: row.overriddenMonths, invalidPeriod: row.invalidPeriod })),
  }
}
