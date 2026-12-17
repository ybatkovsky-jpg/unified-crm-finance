import {describe,it,expect,vi} from 'vitest'
import type {Prisma} from '@prisma/client'
import type {SessionUser} from '@/lib/auth/session'
vi.mock('@/lib/db/prisma',()=>({prisma:{}}))
vi.mock('@/lib/auth/session',()=>({getSession:vi.fn()}))
import {checkPurchaseProject,purchaseActor,purchaseAccess,purchaseProjectScope,purchaseAccessResponse} from '@/lib/auth/purchase-access'
import {getSession} from '@/lib/auth/session'
const actor={id:'owner',roleCodes:['manager_designer']} as SessionUser
const tx=(managerId:string|null)=>({project:{findFirst:vi.fn().mockImplementation(async ({where})=>managerId!==null&&(!where.managerId||where.managerId===managerId)?{id:'p'}:null)}} as unknown as Prisma.TransactionClient)
describe('purchase authorization',()=>{
 it('denies anonymous',async()=>{vi.mocked(getSession).mockResolvedValue(null);await expect(purchaseActor()).rejects.toMatchObject({statusCode:401})})
 it('denies role without procurement',async()=>{vi.mocked(getSession).mockResolvedValue({...actor,roleCodes:['installer']});await expect(purchaseActor()).rejects.toMatchObject({statusCode:403})})
 it('allows owner write',async()=>{const t=tx('owner');await expect(checkPurchaseProject(actor,'p',true,t)).resolves.toBeUndefined();expect(t.project.findFirst).toHaveBeenCalledWith({where:{id:'p',deletedAt:null,managerId:'owner'},select:{id:true}})})
 it('denies foreign manager read and write with identical absent response',async()=>{
  for(const write of [true,false]){
   const errors=await Promise.all(['other',null].map(manager=>checkPurchaseProject(actor,'p',write,tx(manager)).catch(e=>e)))
   for(const e of errors)expect(e).toMatchObject({statusCode:404})
   const [a,b]=errors.map(purchaseAccessResponse)
   expect(await a!.json()).toEqual(await b!.json())
  }
 })
 it('allows global supply read without widening write',async()=>{const supply={...actor,roleCodes:['supply']} as SessionUser;await expect(checkPurchaseProject(supply,'p',false,tx('other'))).resolves.toBeUndefined();await expect(checkPurchaseProject(supply,'p',true,tx('other'))).rejects.toMatchObject({statusCode:404})})
 it('keeps global director reads, admin writes, and ownership scope',()=>{
  expect(purchaseProjectScope({...actor,roleCodes:['director']},false)).toEqual({deletedAt:null})
  expect(purchaseProjectScope({...actor,roleCodes:['director']},true)).toEqual({deletedAt:null,managerId:'owner'})
  expect(purchaseProjectScope({...actor,roleCodes:['admin']},true)).toEqual({deletedAt:null})
 })
 it('scopes request, BOM and item lookup by project in SQL',async()=>{
  const models={purchaseRequest:{findFirst:vi.fn().mockResolvedValue(null)},bOM:{findFirst:vi.fn().mockResolvedValue(null)},purchaseRequestItem:{findFirst:vi.fn().mockResolvedValue(null)}}
  const t=models as unknown as Prisma.TransactionClient
  for(const kind of ['request','bom','item'] as const)await expect(purchaseAccess('id',kind,true,actor,t)).rejects.toMatchObject({statusCode:404})
  const Project={deletedAt:null,managerId:'owner'}
  for(const m of [models.purchaseRequest,models.bOM])expect(m.findFirst).toHaveBeenCalledWith({where:{id:'id',Project},select:{id:true}})
  expect(models.purchaseRequestItem.findFirst).toHaveBeenCalledWith({where:{id:'id',PurchaseRequest:{Project}},select:{id:true}})
 })
})
