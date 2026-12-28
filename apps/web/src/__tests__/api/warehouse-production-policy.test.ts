import {NextRequest} from 'next/server'
import {beforeEach,it,expect,vi} from 'vitest'
const m=vi.hoisted(()=>({session:vi.fn(),live:vi.fn(),apply:vi.fn(),part:vi.fn(),project:vi.fn(),production:vi.fn(),query:vi.fn(),write:vi.fn()}))
vi.mock('@/lib/auth/session',()=>({getSession:m.session,getSessionForUpdate:m.live}))
vi.mock('@/lib/db/prisma',()=>({prisma:{}}))
vi.mock('@/lib/db/warehouse',()=>({warehouse:{applyTransaction:m.apply}}))
import {POST} from '@/app/api/warehouse/[id]/transactions/route'
import type {WarehouseApplyContext} from '@/lib/db/warehouse'
import type {Prisma} from '@prisma/client'
const tx={$queryRaw:m.query,bOM:{findUnique:async()=>({id:'bom',projectId:'project'})},bOMItem:{findUnique:m.part},project:{findFirst:m.project},production:{findFirst:m.production}} as unknown as Prisma.TransactionClient
const body={type:'out',quantity:1,bomItemId:'b',productionId:'p',idempotencyKey:'warehouse-test-key-001'}
function call(value:object=body,headers:Record<string,string>={}){
 return POST(new NextRequest('http://localhost/api/warehouse/w/transactions',{method:'POST',body:JSON.stringify(value),headers}),{params:Promise.resolve({id:'w'})})
}
beforeEach(()=>{
 vi.resetAllMocks()
 m.session.mockResolvedValue({id:'w',roleCodes:['storekeeper']})
 m.live.mockImplementation(()=>m.session())
 m.part.mockResolvedValue({bomId:'bom',BOM:{projectId:'project'}})
 m.project.mockResolvedValue({managerId:'owner'})
 m.production.mockResolvedValue({id:'p'})
 m.query.mockResolvedValue([{id:'bom'}])
 m.apply.mockImplementation(async (...args:unknown[])=>{
  const ctx=args[6] as WarehouseApplyContext
  await ctx.authorizeSession?.(tx)
  await ctx.authorizeObject?.(tx)
  m.write()
  return {transaction:{id:'movement'},item:{id:'w'}}
 })
})
it('admits addressed storekeeper issue through actual route callbacks',async()=>{expect((await call()).status).toBe(201);expect(m.write).toHaveBeenCalledOnce()})
it('rejects revoked storekeeper before object lookup',async()=>{m.live.mockResolvedValue(null);expect((await call()).status).toBe(401);expect(m.part).not.toHaveBeenCalled();expect(m.write).not.toHaveBeenCalled()})
for(const role of ['manager_designer','technologist','installer','accountant']){
 it('rejects live demotion to '+role,async()=>{m.live.mockResolvedValue({id:'w',roleCodes:[role]});expect((await call()).status).toBe(403);expect(m.write).not.toHaveBeenCalled()})
}
it('rejects foreign production/BOM combination',async()=>{m.production.mockResolvedValue(null);expect((await call()).status).toBe(404);expect(m.production).toHaveBeenCalledWith({where:{id:'p',projectId:'project',deletedAt:null},select:{id:true}});expect(m.write).not.toHaveBeenCalled()})
for(const key of ['actorId','projectId','reservationId']){
 it('rejects unknown '+key,async()=>{expect((await call({...body,[key]:'spoof'})).status).toBe(400);expect(m.apply).not.toHaveBeenCalled()})
}
it('rejects conflicting idempotency keys',async()=>{expect((await call(body,{'idempotency-key':'different-test-key-001'})).status).toBe(400);expect(m.apply).not.toHaveBeenCalled()})
