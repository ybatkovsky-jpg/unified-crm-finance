import {describe,it,expect,vi} from 'vitest'
import type {Prisma} from '@prisma/client'
import type {SessionUser} from '@/lib/auth/session'
vi.mock('@/lib/db/prisma',()=>({prisma:{}}))
vi.mock('@/lib/auth/session',()=>({getSession:vi.fn()}))
import {checkPurchaseProject,purchaseActor} from '@/lib/auth/purchase-access'
import {getSession} from '@/lib/auth/session'
const actor={id:'owner',roleCodes:['manager_designer']} as SessionUser
const tx=(managerId:string)=>({project:{findFirst:vi.fn().mockResolvedValue({managerId})}} as unknown as Prisma.TransactionClient)
describe('purchase authorization',()=>{
 it('denies anonymous',async()=>{vi.mocked(getSession).mockResolvedValue(null);await expect(purchaseActor()).rejects.toMatchObject({statusCode:401})})
 it('denies role without procurement',async()=>{vi.mocked(getSession).mockResolvedValue({...actor,roleCodes:['installer']});await expect(purchaseActor()).rejects.toMatchObject({statusCode:403})})
 it('allows owner write',async()=>{await expect(checkPurchaseProject(actor,'p',true,tx('owner'))).resolves.toBeUndefined()})
 it('denies foreign manager read and write',async()=>{for(const write of [true,false])await expect(checkPurchaseProject(actor,'p',write,tx('other'))).rejects.toMatchObject({statusCode:403})})
 it('allows global supply read without widening write',async()=>{const supply={...actor,roleCodes:['supply']} as SessionUser;await expect(checkPurchaseProject(supply,'p',false,tx('other'))).resolves.toBeUndefined();await expect(checkPurchaseProject(supply,'p',true,tx('other'))).rejects.toMatchObject({statusCode:403})})
})
