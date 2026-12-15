import {beforeEach,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {toKopecks,fromKopecks,sumKopecks,percent,roundRatio} from '@/lib/finance/money';
import {validReportPeriod,parsePeriodToDateRange,monthsInRange} from '@/lib/periods';
const {db,session}=vi.hoisted(()=>({db:{transaction:{findMany:vi.fn()},budget:{findMany:vi.fn()},cashFlowPayment:{findMany:vi.fn()}},session:{getSession:vi.fn()}}));
vi.mock('@/lib/db/prisma',()=>({prisma:db}));
vi.mock('@/lib/auth/session',()=>session);
import {GET as pnl} from '@/app/api/accounting/pnl/route';
import {GET as cashflow} from '@/app/api/accounting/cashflow/route';
import {GET as planFact} from '@/app/api/accounting/plan-fact/route';
const req=(path:string,period:string)=>new NextRequest('http://localhost/api/accounting/'+path+'?period='+encodeURIComponent(period));
const category={id:'expense',name:'Expense',order:1};
const entry=(amount:number,date=new Date(2026,0,15))=>({amount,type:'expense',projectId:null,categoryId:category.id,Category:category,date});
beforeEach(()=>{vi.resetAllMocks();session.getSession.mockResolvedValue({id:'a',roleCodes:['accountant']});db.transaction.findMany.mockResolvedValue([]);db.budget.findMany.mockResolvedValue([]);db.cashFlowPayment.findMany.mockResolvedValue([]);});
describe('strict reporting periods',()=>{
 it.each(['','0m','121m','999999m','01m','2026-00','2026-13','2026-Q0','2026-Q5','0000','0099','garbage'])('rejects invalid period %s',value=>{expect(validReportPeriod(value,true)).toBe(false);expect(parsePeriodToDateRange(value)).toBeNull();});
 it.each(['2026','2026-01','2026-Q4','1m','120m'])('accepts valid period %s',value=>expect(validReportPeriod(value)).toBe(true));
 it('unbounded report requires explicit all',()=>{expect(validReportPeriod('all',true)).toBe(true);expect(validReportPeriod('all')).toBe(false);expect(parsePeriodToDateRange('all')).toBeNull();});
 it('leap year month includes final millisecond',()=>{const r=parsePeriodToDateRange('2024-02')!;expect(r.start).toEqual(new Date(2024,1,1));expect(r.end).toEqual(new Date(2024,1,29,23,59,59,999));});
 it('quarter and year boundaries',()=>{expect(monthsInRange('2026-Q4')).toEqual(['2026-10','2026-11','2026-12']);expect(monthsInRange('2026')).toHaveLength(12);});
 it('rolling window uses one fixed reference date',()=>expect(monthsInRange('3m',new Date(2026,0,15))).toEqual(['2025-11','2025-12','2026-01']));
});
describe('exact money',()=>{
 it('sums fractions without binary float artifacts',()=>expect(fromKopecks(sumKopecks([0.1,0.2],toKopecks))).toBe(0.3));
 it('preserves negative net',()=>expect(fromKopecks(-30n)).toBe(-0.3));
 it('preserves existing percentage rounding for ties',()=>{expect(percent(1n,8n)).toBe(13);expect(percent(-1n,8n)).toBe(-12);expect(percent(1n,0n)).toBe(0);});
 it.each([null,undefined,'',true,1.001,Infinity,NaN])('rejects invalid value %s',value=>expect(()=>toKopecks(value)).toThrow());
 it('rejects aggregates beyond exact JSON numeric representation',()=>expect(()=>fromKopecks(9007199254740993n)).toThrow());
 it.each([9007199254740991n,-9007199254740991n])('rejects JSON decimal loss even when binary multiply-back matches: %s',c=>expect(()=>fromKopecks(c)).toThrow());
 it('preserves exact decimal spelling of large valid amounts',()=>{expect(fromKopecks(999999999999999n)).toBe(9999999999999.99);expect(toKopecks(9999999999999.99)).toBe(999999999999999n);});
 it('rounds average percentage ratios without floating sums',()=>{expect(roundRatio(3n,2n)).toBe(2);expect(roundRatio(-3n,2n)).toBe(-1);expect(roundRatio(-4n,3n)).toBe(-1);});
});
describe('report regression tests',()=>{
 it.each([['pnl',pnl],['cashflow',cashflow],['plan-fact',planFact]] as const)('rejects malformed %s period before query',async(path,get)=>{expect((await get(req(path,'2026-13'))).status).toBe(400);expect(db.transaction.findMany).not.toHaveBeenCalled();expect(db.budget.findMany).not.toHaveBeenCalled();expect(db.cashFlowPayment.findMany).not.toHaveBeenCalled();});
 it('P&L accepts all explicitly, not malformed period',async()=>{expect((await pnl(req('pnl','all'))).status).toBe(200);expect(db.transaction.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{deletedAt:null,status:'confirmed'}}));});
 it('P&L sum and negative result reconcile to the kopeck',async()=>{db.transaction.findMany.mockResolvedValue([entry(0.1),entry(0.2),{...entry(0.01),projectId:'p'},{...entry(0.12),type:'income',categoryId:'i',Category:{id:'i',name:'Income',order:1}}]);const res=await pnl(req('pnl','2026-01'));expect(res.status).toBe(200);const {data}=await res.json();expect(data.summary).toMatchObject({totalIncome:0.12,totalConstantExpenses:0.3,totalProjectExpenses:0.01,totalExpenses:0.31,netProfit:-0.19,marginPct:-158});expect(data.constantExpenses[0].amount).toBe(0.3);});
 it('cashflow combines month buckets in integer kopecks',async()=>{db.transaction.findMany.mockResolvedValue([entry(0.1),entry(0.2,new Date(2026,1,15))]);db.cashFlowPayment.findMany.mockResolvedValue([entry(0.4),entry(0.5,new Date(2026,1,15))]);const res=await cashflow(req('cashflow','2026-Q1'));expect(res.status).toBe(200);const {data}=await res.json();expect(data.summary).toMatchObject({planned:{income:0,expense:0.9,net:-0.9},actual:{income:0,expense:0.3,net:-0.3},monthCount:3});expect(data.monthly[2].actual.net).toBe(0);});
 it('plan/fact reconciles cents and unbudgeted expenses',async()=>{db.transaction.findMany.mockResolvedValue([entry(0.1),entry(0.2),{...entry(0.01),categoryId:'unplanned',Category:{name:'Unplanned'}}]);db.budget.findMany.mockResolvedValue([{id:'budget-1',projectId:null,period:'2026-01',categoryId:category.id,Category:category,amount:0.5}]);const res=await planFact(req('plan-fact','2026-01'));expect(res.status).toBe(200);const {data}=await res.json();expect(data.rows.find((r:{categoryId:string})=>r.categoryId==='expense')).toMatchObject({planned:0.5,actual:0.3,variance:0.2,percentUsed:60});expect(data.summary).toMatchObject({totalPlanned:0.5,totalActual:0.31,totalVariance:0.19,percentUsed:62});});
});
