import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { receivableBalance, supplierBalance } from '@/lib/finance/debt-balance'

const {db,session}=vi.hoisted(()=>({db:{project:{findMany:vi.fn()},invoice:{findMany:vi.fn()},financeCreditMovement:{groupBy:vi.fn()},designerBonus:{findMany:vi.fn()},performerLiability:{findMany:vi.fn()},user:{findMany:vi.fn()}},session:{getSession:vi.fn()}}))
vi.mock('@/lib/db/prisma',()=>({prisma:db}))
vi.mock('@/lib/auth/session',()=>session)
import { debts } from '@/lib/db/debts'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { GET as debtApi } from '@/app/api/finance/debts/route'
import { GET as designerApi } from '@/app/api/finance/designer-debt/route'

const project=(id:string,contractAmount:number,amounts:number[])=>({id,name:id,externalNumber:id,contractAmount,endDate:new Date('2000-01-01'),Contact:null,Transaction:amounts.map(amount=>({amount}))})
const invoice=(id:string,totalAmount:number,amounts:number[],status='approved',paidAt:Date|null=null)=>({id,totalAmount,paidAt,status,Transaction:amounts.map(amount=>({amount})),dueDate:new Date('2000-01-01'),Counterparty:{name:'Supplier'},Project:{name:'Project',externalNumber:'P'}})
const bonus=(id:string,amount:number,designerId='m')=>({id,amount,designerId,Designer:{name:designerId},Project:{name:'P',externalNumber:'P'}})
const liability=(id:string,kopecks:bigint,performerId:string|null='m')=>({id,performerId,outstandingKopecks:kopecks,costEvent:{project:{name:'P',externalNumber:'P'}}})
const user=(role:string,id='m')=>({id,roleCodes:[role],isActive:true})
const req=(path='debts')=>new NextRequest('http://localhost/api/finance/'+path)
beforeEach(()=>{
 vi.resetAllMocks()
 db.project.findMany.mockResolvedValue([])
 db.invoice.findMany.mockResolvedValue([])
 db.financeCreditMovement.groupBy.mockResolvedValue([])
 db.designerBonus.findMany.mockResolvedValue([])
 db.performerLiability.findMany.mockResolvedValue([])
 db.user.findMany.mockResolvedValue([])
 session.getSession.mockResolvedValue(user('accountant'))
})
describe('canonical debt balances',()=>{
 it('one kopeck residual, exact settlement and separate overpayment',()=>{
   expect(receivableBalance(0.31,[{amount:0.1},{amount:0.2}])).toEqual({contract:31n,received:30n,outstanding:1n,overpayment:0n})
   expect(receivableBalance(0.3,[{amount:0.1},{amount:0.2}]).outstanding).toBe(0n)
   expect(receivableBalance(0.2,[{amount:0.1},{amount:0.2}])).toMatchObject({outstanding:0n,overpayment:10n})
 })
 it('multiple linked receipts, zero remainder, cancellation and overpaid supplier',()=>{
   expect(supplierBalance(invoice('a',0.31,[0.1,0.2]))).toMatchObject({paid:30n,outstanding:1n,paymentMarkerMismatch:false})
   expect(supplierBalance(invoice('b',0.3,[0.1,0.2],'approved',new Date()))).toMatchObject({outstanding:0n,paymentMarkerMismatch:false})
   expect(supplierBalance(invoice('c',1,[],'cancelled'))).toMatchObject({outstanding:0n,paymentMarkerMismatch:false})
   expect(supplierBalance(invoice('d',0.2,[0.1,0.2]))).toMatchObject({outstanding:0n,paymentMarkerMismatch:true})
 })
 it('does not trust inconsistent paidAt or status as a confirmed payment',()=>{
   expect(supplierBalance(invoice('a',0.31,[0.1,0.2],'paid',new Date()))).toMatchObject({outstanding:1n,paymentMarkerMismatch:true})
   expect(supplierBalance(invoice('b',0.3,[],'paid',new Date()))).toMatchObject({paid:0n,outstanding:30n,paymentMarkerMismatch:true})
   expect(supplierBalance(invoice('c',0.3,[0.1,0.2]))).toMatchObject({outstanding:0n,paymentMarkerMismatch:true})
 })
 it('keeps large amounts exact internally and rejects negative legacy source values',()=>{
   expect(receivableBalance(9999999999999.99,[{amount:9999999999999.98}]).outstanding).toBe(1n)
   expect(()=>receivableBalance(1,[{amount:-0.01}])).toThrow(/negative/)
 })
})
describe('debt repositories',()=>{
 it('returns one kopeck and keeps another project overpayment out of totals',async()=>{
   db.project.findMany.mockResolvedValue([project('a',0.31,[0.1,0.2]),project('b',0.5,[0.3]),project('c',0.2,[0.3]),project('d',0.3,[0.1,0.2])])
   db.invoice.findMany.mockResolvedValue([invoice('a',0.31,[0.1,0.2]),invoice('b',0.2,[]),invoice('c',0.3,[0.1,0.2],'approved',new Date()),invoice('d',1,[],'cancelled')])
   db.performerLiability.findMany.mockResolvedValue([liability('x',10n),liability('y',20n)])
   db.user.findMany.mockResolvedValue([{id:'m',name:'Designer M',email:'m@invalid'}])
   const data=await debts.getSummary('m')
   expect(data.receivables.map(r=>[r.projectId,r.amount,r.overdue])).toEqual([['a',0.01,true],['b',0.2,true]])
   expect(data.overpayments).toEqual([{projectId:'c',projectName:'c',externalNumber:'c',amount:0.1}])
   expect(data.totals).toEqual({receivableTotal:0.21,receivableOverdue:0.21,payableTotal:0.51,payableOverdue:0.21,overpaymentTotal:0.1})
   expect(data.payables.map(p=>[p.refId,p.amount])).toEqual([['a',0.01],['b',0.2],['x',0.1],['y',0.2]])
   expect(db.project.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{deletedAt:null,managerId:'m'},select:expect.objectContaining({Transaction:{where:{type:'income',status:'confirmed',deletedAt:null},select:{amount:true}}})}))
   expect(db.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{status:{not:'cancelled'},Project:{deletedAt:null,managerId:'m'}},select:expect.objectContaining({Transaction:{where:{type:'expense',status:'confirmed',deletedAt:null},select:{amount:true}}})}))
   expect(db.performerLiability.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{status:{in:['OPEN','PARTIAL']},outstandingKopecks:{gt:0n},costEvent:{project:{deletedAt:null,managerId:'m'}}}}))
   expect(db.designerBonus.findMany).not.toHaveBeenCalled()
 })
 it('does not read designer balances with includeDesigner=false',async()=>{
   expect((await debts.getSummary('m',false)).payables).toEqual([])
   expect(db.performerLiability.findMany).not.toHaveBeenCalled()
 })
 it('lists inconsistent invoice evidence even when zero balance',async()=>{
   db.invoice.findMany.mockResolvedValue([invoice('legacy',0.3,[],'paid',new Date()),invoice('over',0.2,[0.3])])
   const data=await debts.getSummary()
   expect(data.totals.payableTotal).toBe(0.3)
   expect(data.invoicePaymentMismatches).toEqual([
    {refId:'legacy',projectName:'P — Project',declaredPaid:true,invoiceAmount:0.3,confirmedPaid:0,outstanding:0.3},
    {refId:'over',projectName:'P — Project',declaredPaid:false,invoiceAmount:0.2,confirmedPaid:0.3,outstanding:0}])
 })
 it('exact large debt totals and fail closed on overflow',async()=>{
   db.project.findMany.mockResolvedValue([project('a',9999999999999.99,[]),project('b',0.01,[])])
   expect((await debts.getSummary()).totals.receivableTotal).toBe(10000000000000)
   db.project.findMany.mockResolvedValue(Array.from({length:10},(_,i)=>project(String(i),9999999999999.99,[])))
   await expect(debts.getSummary()).rejects.toThrow(/exact numeric range/)
 })
 it('designer own and grouped debts reconcile exactly with active project filtering',async()=>{
   db.performerLiability.findMany.mockResolvedValue([liability('a',10n),liability('b',20n)])
   expect(await designerBonuses.getDesignerDebt('m')).toEqual({designerId:'m',totalDebt:0.3,pendingCount:2})
   expect(db.performerLiability.findMany).toHaveBeenLastCalledWith(expect.objectContaining({where:{performerId:'m',status:{in:['OPEN','PARTIAL']},outstandingKopecks:{gt:0n},costEvent:{project:{deletedAt:null}}}}))
   db.performerLiability.findMany.mockResolvedValue([liability('a',10n),liability('b',20n),liability('d',50n,'other')])
   db.user.findMany.mockResolvedValue([{id:'m',name:'m',email:'m@invalid'},{id:'other',name:'other',email:'other@invalid'}])
   expect(await designerBonuses.getDebtSummary()).toEqual([{designerId:'other',designerName:'other',totalDebt:0.5,pendingCount:1},{designerId:'m',designerName:'m',totalDebt:0.3,pendingCount:2}])
   expect(db.performerLiability.findMany).toHaveBeenLastCalledWith(expect.objectContaining({where:{performerId:{not:null},status:{in:['OPEN','PARTIAL']},outstandingKopecks:{gt:0n},costEvent:{project:{deletedAt:null}}}}))
   expect(db.designerBonus.findMany).not.toHaveBeenCalled()
 })
 it('designer large values serialize exactly and overflow fails both queries',async()=>{
   db.performerLiability.findMany.mockResolvedValue([liability('a',999999999999999n),liability('b',1n)])
   db.user.findMany.mockResolvedValue([{id:'m',name:'m',email:'m@invalid'}])
   expect((await designerBonuses.getDesignerDebt('m')).totalDebt).toBe(10000000000000)
   expect((await designerBonuses.getDebtSummary())[0].totalDebt).toBe(10000000000000)
   db.performerLiability.findMany.mockResolvedValue(Array.from({length:10},(_,i)=>liability(String(i),999999999999999n)))
   await expect(designerBonuses.getDesignerDebt('m')).rejects.toThrow(/exact numeric range/)
   await expect(designerBonuses.getDebtSummary()).rejects.toThrow(/exact numeric range/)
 })
})
describe('debt HTTP contracts and RBAC',()=>{
 it('manager reads scoped debts without designers and supply does not read bonuses',async()=>{
   session.getSession.mockResolvedValue(user('manager_designer'))
   expect((await debtApi(req())).status).toBe(200)
   expect(db.project.findMany).toHaveBeenLastCalledWith(expect.objectContaining({where:{deletedAt:null,managerId:'m'}}))
   expect(db.designerBonus.findMany).not.toHaveBeenCalled()
   session.getSession.mockResolvedValue(user('supply'))
   expect((await debtApi(req())).status).toBe(200)
   expect(db.project.findMany).toHaveBeenLastCalledWith(expect.objectContaining({where:{deletedAt:null}}))
   expect(db.designerBonus.findMany).not.toHaveBeenCalled()
 })
 it('designer may read only their own bonus total, finance may read all',async()=>{
   session.getSession.mockResolvedValue(user('manager_designer'))
   expect((await designerApi(req('designer-debt'))).status).toBe(403)
   expect((await designerApi(req('designer-debt?designerId=other'))).status).toBe(403)
   expect(db.designerBonus.findMany).not.toHaveBeenCalled()
   db.performerLiability.findMany.mockResolvedValue([liability('a',10n),liability('b',20n)])
   db.user.findMany.mockResolvedValue([{id:'m',name:'m',email:'m@invalid'}])
   const own=await designerApi(req('designer-debt?designerId=m'))
   expect(own.status).toBe(200)
   expect((await own.json()).data).toEqual({designerId:'m',totalDebt:0.3,pendingCount:2})
   session.getSession.mockResolvedValue(user('accountant'))
   const all=await designerApi(req('designer-debt'))
   expect(all.status).toBe(200)
   expect((await all.json()).data[0].totalDebt).toBe(0.3)
 })
 it('unauthenticated and denied roles cannot read debt reports',async()=>{
   for(const [who,status] of [[null,401],[user('installer'),403]] as const){
     session.getSession.mockResolvedValue(who)
     expect((await debtApi(req())).status).toBe(status)
     expect((await designerApi(req('designer-debt'))).status).toBe(status)
   }
   expect(db.project.findMany).not.toHaveBeenCalled()
   expect(db.performerLiability.findMany).not.toHaveBeenCalled()
 })
 it('returns checked JSON or HTTP 500, never a silently rounded aggregate',async()=>{
   db.project.findMany.mockResolvedValue([project('p',0.31,[0.1,0.2])])
   expect((await (await debtApi(req())).json()).data.totals.receivableTotal).toBe(0.01)
   db.project.findMany.mockResolvedValue(Array.from({length:10},(_,i)=>project(String(i),9999999999999.99,[])))
   expect((await debtApi(req())).status).toBe(500)
   db.performerLiability.findMany.mockResolvedValue(Array.from({length:10},(_,i)=>liability(String(i),999999999999999n)))
   expect((await designerApi(req('designer-debt?designerId=m'))).status).toBe(500)
 })
})
