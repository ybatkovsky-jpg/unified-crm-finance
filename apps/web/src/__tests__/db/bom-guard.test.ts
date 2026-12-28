import {describe,it,expect,vi} from 'vitest'
import type {Prisma} from '@prisma/client'
vi.mock('@/lib/auth/bom-access',()=>({requireBomAccess:vi.fn()}))
import {assertEditable,assertUnused,lockBom,BomAccessError} from '@/lib/db/bom-guard'
import {requireBomAccess} from '@/lib/auth/bom-access'
const make=()=>({$queryRaw:vi.fn().mockResolvedValue([{used:false}]),bOM:{findUnique:vi.fn().mockResolvedValue({id:'b',projectId:'p',status:'draft'})}})
describe('BOM mutation guard',()=>{
 it('rejects locked before obligation query',async()=>{const t=make();await expect(assertEditable(t as unknown as Prisma.TransactionClient,{id:'b',status:'locked'})).rejects.toThrow();expect(t.$queryRaw).not.toHaveBeenCalled()})
 it('rejects used draft',async()=>{const t=make();t.$queryRaw.mockResolvedValue([{used:true}]);await expect(assertEditable(t as unknown as Prisma.TransactionClient,{id:'b',status:'draft'})).rejects.toThrow()})
 it('allows unused draft',async()=>{const t=make();await expect(assertEditable(t as unknown as Prisma.TransactionClient,{id:'b',status:'draft'})).resolves.toBeUndefined()})
 it('checks access using locked transaction',async()=>{const t=make();vi.mocked(requireBomAccess).mockResolvedValue(null);await lockBom(t as unknown as Prisma.TransactionClient,'b','delete');expect(requireBomAccess).toHaveBeenCalledWith({bomId:'b'},'delete',t);expect(t.$queryRaw).toHaveBeenCalledTimes(4)
  const sql=t.$queryRaw.mock.calls.map(([parts])=>parts.join(' '))
  expect(sql[0]).toContain('crm-user-administration')
  expect(sql[1]).toContain('pg_advisory_xact_lock_shared(19261216,45)')
  expect(sql[2]).toContain('FROM "BOM"')
  expect(sql[3]).toContain('FROM "Project"')})
})
