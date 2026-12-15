import {beforeEach,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {GET as planFact} from '@/app/api/accounting/plan-fact/route';
import {GET as budgetActual} from '@/app/api/analytics/budget-vs-actual/route';
import {GET as margin} from '@/app/api/analytics/margin/route';
import {GET as summary} from '@/app/api/finance/summary/route';
const {db,session}=vi.hoisted(()=>({db:{budget:{findMany:vi.fn()},project:{findUnique:vi.fn(),findMany:vi.fn()},transaction:{findMany:vi.fn(),aggregate:vi.fn(),count:vi.fn(),groupBy:vi.fn()},cashFlowPayment:{findMany:vi.fn()},category:{findMany:vi.fn()}},session:{getSession:vi.fn()}}));
vi.mock('@/lib/db/prisma',()=>({prisma:db}));
vi.mock('@/lib/auth/session',()=>session);
// Avoid importing the database repository in this route-only test.
vi.mock('@/lib/db/warehouse',()=>({warehouseIssueSelect:{}}));
const user=(role:string)=>({id:'m1',roleCodes:[role],isActive:true});
const req=(path:string,period:string)=>new NextRequest('http://localhost/api/'+path+(path.includes('?')?'&':'?')+'period='+encodeURIComponent(period));
const routes=[['accounting/plan-fact',planFact],['analytics/budget-vs-actual?projectId=p',budgetActual],['analytics/margin',margin],['finance/summary?projectId=p',summary]] as const;
const category={id:'c',name:'Expense',type:'expense'};
const budgets=[{id:'y',period:'2097',amount:120.05},{id:'q',period:'2097-Q1',amount:60.01},{id:'m',period:'2097-02',amount:30.03}].map(b=>({...b,categoryId:'c',projectId:'p',Category:category}));
const actuals=[{projectId:'p',categoryId:'c',Category:category,type:'expense',date:new Date(2097,1,15),amount:0.2},{projectId:'p',categoryId:'unplanned',Category:{name:'Unplanned'},type:'expense',date:new Date(2097,1,15),amount:0.5}];
beforeEach(()=>{vi.resetAllMocks();session.getSession.mockResolvedValue(user('accountant'));db.budget.findMany.mockResolvedValue(budgets);db.project.findUnique.mockResolvedValue({managerId:'m1',deletedAt:null});db.project.findMany.mockResolvedValue([]);db.transaction.findMany.mockResolvedValue(actuals);db.transaction.aggregate.mockImplementation(async ({where}:{where:{type:string}})=>({_sum:{amount:where.type==='expense'?0.7:0}}));db.transaction.count.mockResolvedValue(0);db.transaction.groupBy.mockResolvedValue([]);db.cashFlowPayment.findMany.mockResolvedValue([]);db.category.findMany.mockResolvedValue([]);});
describe('effective plan report API contract',()=>{
 it.each(routes)('rejects invalid period before data read: %s',async(path,get)=>{expect((await get(req(path,'2097-13'))).status).toBe(400);expect(db.budget.findMany).not.toHaveBeenCalled();expect(db.transaction.findMany).not.toHaveBeenCalled();expect(db.transaction.aggregate).not.toHaveBeenCalled();expect(db.project.findMany).not.toHaveBeenCalled();});
 it.each(routes)('retains role denial: %s',async(path,get)=>{session.getSession.mockResolvedValue(user('installer'));expect((await get(req(path,'2097'))).status).toBe(403);expect(db.budget.findMany).not.toHaveBeenCalled();expect(db.transaction.findMany).not.toHaveBeenCalled();});
 it('plan/fact has one category row and uses parent budgets',async()=>{const res=await planFact(req('accounting/plan-fact?scope=project&projectId=p','2097-Q1'));expect(res.status).toBe(200);const {data}=await res.json();expect(data.summary).toMatchObject({totalPlanned:70.04,totalActual:0.7,totalVariance:69.34,rowCount:2});expect(data.rows.filter((r:{categoryId:string})=>r.categoryId==='c')).toHaveLength(1);expect(db.budget.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{projectId:'p',Project:{deletedAt:null},Category:{type:'expense'}}}));});
 it('retains owner isolation',async()=>{session.getSession.mockResolvedValue(user('manager_designer'));db.project.findUnique.mockResolvedValue({managerId:'other',deletedAt:null});expect((await budgetActual(req('analytics/budget-vs-actual?projectId=p','2097'))).status).toBe(403);expect(db.budget.findMany).not.toHaveBeenCalled();});
 it('row comparison preserves raw budget and reconciles unallocated fact by type',async()=>{const res=await budgetActual(req('analytics/budget-vs-actual?projectId=p','2097-02'));expect(res.status).toBe(200);const body=await res.json();expect(body.data.find((r:{budgetId:string})=>r.budgetId==='y')).toMatchObject({originalBudgeted:120.05,budgeted:0,actual:0,overriddenMonths:['2097-02']});expect(body.summary.byType.find((r:{type:string})=>r.type==='expense')).toMatchObject({planned:30.03,allocatedActual:0.2,unallocatedActual:0.5,totalActual:0.7,variance:29.33});});
 it('row comparison all does not compare lifetime actual to covered plan',async()=>{const res=await budgetActual(req('analytics/budget-vs-actual?projectId=p','all'));expect(res.status).toBe(200);const body=await res.json();expect(body.summary.basis).toBe('budget_covered_months_only');expect(body.summary.byType.find((r:{type:string})=>r.type==='expense').totalActual).toBeNull();});
 it('finance summary filters actual and expense budget in same range',async()=>{const res=await summary(req('finance/summary?projectId=p','2097-02'));expect(res.status).toBe(200);const {data}=await res.json();expect(data.budgets).toMatchObject({totalBudgeted:30.03,budgetCount:1,budgetHealth:2,comparisonAvailable:true});expect(data.totals.expense).toBe(0.7);expect(db.transaction.aggregate).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({projectId:'p',status:'confirmed',date:{gte:new Date(2097,1,1),lte:new Date(2097,1,28,23,59,59,999)}})}));expect(db.budget.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({projectId:'p',Category:{type:'expense'}})}));});
 it('finance summary all never loads or compares budgets',async()=>{const res=await summary(req('finance/summary','all'));expect(res.status).toBe(200);const {data}=await res.json();expect(data.budgets).toMatchObject({totalBudgeted:null,budgetHealth:null,comparisonAvailable:false});expect(db.budget.findMany).not.toHaveBeenCalled();});
 it('plan/fact rejects unbounded and rolling periods explicitly',async()=>{for(const p of ['all','3m'])expect((await planFact(req('accounting/plan-fact',p))).status).toBe(400);expect(db.budget.findMany).not.toHaveBeenCalled();});
});

const marginDate=new Date(2097,1,15);
const ledger=(type:string,amount:number,invoiceId:string|null=null,source='manual',externalId:string|null=null)=>({type,amount,date:marginDate,invoiceId,source,externalId});
const marginProject=(id:string,status:string,transactions:ReturnType<typeof ledger>[])=>({id,name:id,status,marginTarget:0.25,Transaction:transactions,Budget:[],Invoice:[],Delivery:[],Installation:[],DesignerBonus:null,WarehouseTransaction:[]});
it('margin summaries and closed/open partitions use exact kopecks',async()=>{
 db.project.findMany.mockResolvedValue([marginProject('a','closed',[ledger('income',0.1),ledger('expense',0.2)]),marginProject('b','completed',[ledger('income',0.2),ledger('expense',0.1)]),marginProject('c','active',[ledger('income',0.3),ledger('expense',0.4)])]);
 const res=await margin(req('analytics/margin','2097-02'));expect(res.status).toBe(200);
 const {data}=await res.json();
 expect(data.summary).toMatchObject({totalRevenue:0.6,totalCost:0.7,totalProfit:-0.1});
 expect(data.marginByStatus.closed).toMatchObject({revenue:0.3,profit:0});
 expect(data.marginByStatus.open).toMatchObject({revenue:0.3,profit:-0.1});
 expect(data.projects.find((p:{projectId:string})=>p.projectId==='a')).toMatchObject({margin:-100,profit:-0.1});
});
it('reconciles direct project ledger with linked organizational expense and all surviving additional costs',async()=>{
 const p={...marginProject('p','active',[ledger('expense',0.1),ledger('expense',0.2,null,'delivery_cost','dup')]),
 Invoice:[{id:'linked',paidAt:marginDate,totalAmount:0.3,status:'paid',InvoiceItem:[],Transaction:[ledger('expense',0.3,'linked')]},{id:'fallback',paidAt:marginDate,totalAmount:0.4,status:'paid',InvoiceItem:[],Transaction:[]}],
 Delivery:[{id:'dup',status:'delivered',actualDate:marginDate,cost:0.2},{id:'extra',status:'delivered',actualDate:marginDate,cost:0.5}],
 Installation:[{id:'i',status:'completed',actualEndDate:marginDate,cost:0.6}],
 DesignerBonus:{id:'b',status:'paid',paidAt:marginDate,amount:0.7},
 WarehouseTransaction:[{id:'w',bomItemId:null,quantity:1,unitCost:0.8,createdAt:marginDate,WarehouseItem:{id:'w',name:'w',unit:'шт'},BOMItem:null}]};
 db.project.findMany.mockResolvedValue([p]);
 db.transaction.aggregate.mockImplementation(async ({where}:{where:{type:string}})=>({_sum:{amount:where.type==='expense'?0.3:0}}));
 const a=await margin(req('analytics/margin','2097-02'));expect(a.status).toBe(200);
 const {data}=await a.json();
 const f=await summary(req('finance/summary?projectId=p','2097-02'));expect(f.status).toBe(200);const cash=(await f.json()).data;
 expect(cash.expenseBasis).toBe('confirmed_transactions_direct_scope');
 expect(data.expenseBasis).toBe('management_project_cost');
 expect(data.expenseBridge).toEqual({directLedger:cash.totals.expense,linkedOrgLedger:0.3,operationalAdditions:3,managementExpense:3.6});
 expect(data.projects[0].expenseBreakdown).toEqual({ledger:0.6,invoiceFallback:0.4,delivery:0.5,installation:0.6,designerBonus:0.7,warehouseMaterials:0.8});
 expect(data.projects[0].expenseBridge).toEqual(data.expenseBridge);
 expect(data.summary.totalCost).toBe(3.6);
});
it('margin fails closed if aggregate across individually safe projects overflows',async()=>{
 db.project.findMany.mockResolvedValue(Array.from({length:10},(_,i)=>marginProject(String(i),'active',[ledger('expense',9999999999999.99)])));
 expect((await margin(req('analytics/margin','2097-02'))).status).toBe(500);
});
