import {beforeEach,expect,it,vi} from 'vitest'
import {NextRequest} from 'next/server'
const {session,engine,workflow}=vi.hoisted(()=>({session:{getSession:vi.fn()},engine:{confirmMatch:vi.fn()},workflow:{syncDealWorkflowAfterChange:vi.fn()}}))
vi.mock('@/lib/auth/session',()=>session)
vi.mock('@/lib/finance/matching-engine',()=>engine)
vi.mock('@/lib/db/deal-workflow',()=>workflow)
import {POST} from '@/app/api/finance/bank-transactions/[id]/confirm/route'
const req=()=>new NextRequest('http://localhost/api/finance/bank-transactions/bank/confirm',{method:'POST',body:JSON.stringify({projectPaymentId:'stage'})})
const params=()=>({params:Promise.resolve({id:'bank'})})
beforeEach(()=>{vi.resetAllMocks();session.getSession.mockResolvedValue({id:'a',roleCodes:['accountant']});})
it('first confirm syncs workflow exactly once, replay returns same fact without sync',async()=>{
 engine.confirmMatch.mockResolvedValueOnce({transactionId:'t',projectId:'p',replayed:false,stageOverpayment:0.01}).mockResolvedValueOnce({transactionId:'t',projectId:'p',replayed:true,stageOverpayment:0.01})
 const first=await POST(req(),params()),second=await POST(req(),params())
 expect(first.status).toBe(201);expect(second.status).toBe(200)
 expect((await first.json()).data).toEqual({transactionId:'t',replayed:false,stageOverpayment:0.01})
 expect((await second.json()).data).toEqual({transactionId:'t',replayed:true,stageOverpayment:0.01})
 expect(workflow.syncDealWorkflowAfterChange).toHaveBeenCalledTimes(1)
})
it('forbidden manager never reaches confirm engine',async()=>{
 session.getSession.mockResolvedValue({id:'m',roleCodes:['manager_designer']})
 expect((await POST(req(),params())).status).toBe(403)
 expect(engine.confirmMatch).not.toHaveBeenCalled()
 expect(workflow.syncDealWorkflowAfterChange).not.toHaveBeenCalled()
})
