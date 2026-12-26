import {describe,it,expect,vi} from 'vitest'
import {lockFinancialWriter} from '@/lib/db/financial-lock-order'
describe('financial writer lock',()=>{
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
