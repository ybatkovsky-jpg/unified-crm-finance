import {beforeEach,expect,it,vi} from 'vitest'
import {NextRequest} from 'next/server'
import {calendarParentPeriods} from '@/lib/periods'
import {parseCloseInput,parseReopenInput} from '@/lib/db/period-closes'
const {db,session}=vi.hoisted(()=>({db:{userRole:{findMany:vi.fn()},periodClose:{findMany:vi.fn(),findUnique:vi.fn(),create:vi.fn(),update:vi.fn()},designerBonusQualification:{findMany:vi.fn()},costEvent:{findMany:vi.fn()},$queryRaw:vi.fn(),$transaction:vi.fn()},session:{getSession:vi.fn()}}))
vi.mock('@/lib/db/prisma',()=>({prisma:db}))
vi.mock('@/lib/auth/session',()=>session)
import {GET} from '@/app/api/accounting/periods/route'
import {POST as close} from '@/app/api/accounting/periods/close/route'
import {POST as reopen} from '@/app/api/accounting/periods/[id]/reopen/route'
const req=(body:unknown)=>new NextRequest('http://localhost/api/accounting/periods',{method:'POST',body:JSON.stringify(body)})
const params={params:Promise.resolve({id:'id'})}
beforeEach(()=>{vi.resetAllMocks();
 db.$queryRaw.mockResolvedValue([{id:'actor',isActive:true,deletedAt:null}])
 db.userRole.findMany.mockResolvedValue([{Role:{code:'accountant'}}])
 db.$transaction.mockImplementation(fn=>fn(db));db.periodClose.findMany.mockResolvedValue([]);db.periodClose.findUnique.mockResolvedValue(null);db.designerBonusQualification.findMany.mockResolvedValue([]);db.costEvent.findMany.mockResolvedValue([]);session.getSession.mockResolvedValue({id:'actor',roleCodes:['accountant']})})
it.each(['2094','2094-Q1','2094-Q4','2094-01','2094-12'])('accepts calendar period %s',period=>expect(parseCloseInput({period})).toEqual({period,note:null}))
it.each(['all','3m','2094-Q0','2094-Q5','2094-00','2094-13','2094-1',' 2094','0000',null])('rejects invalid calendar period %s',period=>expect(()=>parseCloseInput({period})).toThrow())
it('requires reason and validates input fields',()=>{expect(()=>parseReopenInput({reason:' '})).toThrow();expect(()=>parseReopenInput({reason:'ok',actor:'forged'})).toThrow();expect(parseReopenInput({reason:'  correction  '})).toBe('correction');expect(()=>parseCloseInput({period:'2094',closedBy:'forged'})).toThrow()})
it.each(['admin','director','accountant'])('allowed finance role %s',async role=>{session.getSession.mockResolvedValue({id:'actor',roleCodes:[role]});db.userRole.findMany.mockResolvedValue([{Role:{code:role}}]);db.periodClose.create.mockResolvedValue({id:'id',isClosed:true});expect((await GET(req({}))).status).toBe(200);expect((await close(req({period:'2094'}))).status).toBe(201);expect(db.periodClose.create).toHaveBeenCalledWith({data:expect.objectContaining({closedBy:'actor',isClosed:true,isReopened:false})})})
it.each(['manager_designer','supply','technologist','installer','storekeeper'])('denies %s without writes',async role=>{session.getSession.mockResolvedValue({id:'actor',roleCodes:[role]});expect((await GET(req({}))).status).toBe(403);expect((await close(req({period:'2094'}))).status).toBe(403);expect((await reopen(req({reason:'x'}),params)).status).toBe(403);expect(db.$transaction).not.toHaveBeenCalled()})
it('duplicate close replays without a new write, reopen records actor and reason',async()=>{
 db.periodClose.findUnique.mockResolvedValue({id:'id',period:'2094',isClosed:true});expect((await close(req({period:'2094'}))).status).toBe(200);expect(db.periodClose.update).not.toHaveBeenCalled()
 db.periodClose.update.mockResolvedValue({id:'id',isClosed:false,isReopened:true});expect((await reopen(req({reason:'correction'}),params)).status).toBe(200)
 expect(db.periodClose.update).toHaveBeenCalledWith({where:{id:'id'},data:expect.objectContaining({isClosed:false,isReopened:true,reopenedBy:'actor',reason:'correction'})})
})
it('rejects unauthenticated and empty reopen without queries',async()=>{expect((await reopen(req({reason:' '}),params)).status).toBe(400);expect(db.$transaction).not.toHaveBeenCalled();session.getSession.mockResolvedValue(null);expect((await close(req({period:'2094'}))).status).toBe(401)})

it.each([['2094-01',['2094','2094-Q1']],['2094-03',['2094','2094-Q1']],['2094-04',['2094','2094-Q2']],['2094-12',['2094','2094-Q4']],['2094-Q3',['2094']],['2094',[]],['all',[]]] as const)('calendar parent display for %s', (period,parents)=>expect(calendarParentPeriods(period)).toEqual(parents))

it('denies stale accounting sessions before period reads or writes',async()=>{
 db.userRole.findMany.mockResolvedValue([])
 expect((await close(req({period:'2094'}))).status).toBe(403)
 expect((await reopen(req({reason:'correction'}),params)).status).toBe(403)
 expect(db.periodClose.findUnique).not.toHaveBeenCalled()
 expect(db.periodClose.update).not.toHaveBeenCalled()
 expect(db.periodClose.create).not.toHaveBeenCalled()
})
