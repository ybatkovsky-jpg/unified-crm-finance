import {describe,it,expect,vi} from 'vitest'
import {lockFinancialClosure,lockFinancialWriter} from '@/lib/db/financial-lock-order'
import {readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
describe('financial writer lock',()=>{
 it('takes U0 before exclusive F3 without a shared lock upgrade',async()=>{
  const query=vi.fn().mockResolvedValue([])
  await lockFinancialClosure({$queryRaw:query} as unknown as Parameters<typeof lockFinancialClosure>[0])
  expect(query.mock.calls.map(([sql])=>sql.join(''))).toEqual([
   "SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))",
   'SELECT 1 FROM pg_advisory_xact_lock(19261216,45)',
  ])
 })
 it('keeps direct period lock SQL out of other repositories and API handlers',()=>{
  const bypasses:string[]=[]
  for(const directory of ['src/lib/db','src/app/api']){
   for(const name of readdirSync(directory,{recursive:true,encoding:'utf8'})){
    if(!name.endsWith('.ts')||name==='financial-lock-order.ts')continue
    const source=readFileSync(join(directory,name),'utf8')
    if(/pg_(?:try_)?advisory_(?:xact_)?lock(?:_shared)?\s*\(\s*19261216\s*,\s*45\s*\)/i.test(source))bypasses.push(name)
   }
  }
  expect(bypasses).toEqual([])
 })
 it('takes user administration before the shared financial period lock',async()=>{
  const query=vi.fn().mockResolvedValue([])
  await lockFinancialWriter({$queryRaw:query} as unknown as Parameters<typeof lockFinancialWriter>[0])
  expect(query).toHaveBeenCalledTimes(2)
  expect(query.mock.calls[0][0].join('')).toContain("pg_advisory_xact_lock(hashtext('crm-user-administration'))")
  expect(query.mock.calls[1][0].join('')).toContain('pg_advisory_xact_lock_shared(19261216,45)')
 })
 it('propagates failure before any writer can continue',async()=>{
  const query=vi.fn().mockRejectedValue(new Error('lock failed'))
  await expect(lockFinancialWriter({$queryRaw:query} as unknown as Parameters<typeof lockFinancialWriter>[0])).rejects.toThrow('lock failed')
  expect(query).toHaveBeenCalledOnce()
 })
})
