import {describe,it,expect,vi} from 'vitest'
import {lockFinancialWriter} from '@/lib/db/financial-lock-order'
describe('financial writer lock',()=>{
 it('uses the same shared transaction advisory key as the period trigger',async()=>{
  const query=vi.fn().mockResolvedValue([])
  await lockFinancialWriter({$queryRaw:query} as unknown as Parameters<typeof lockFinancialWriter>[0])
  expect(query).toHaveBeenCalledOnce()
  expect(query.mock.calls[0][0].join('')).toContain('pg_advisory_xact_lock_shared(19261216,45)')
 })
 it('propagates failure before any writer can continue',async()=>{
  const query=vi.fn().mockRejectedValue(new Error('lock failed'))
  await expect(lockFinancialWriter({$queryRaw:query} as unknown as Parameters<typeof lockFinancialWriter>[0])).rejects.toThrow('lock failed')
 })
})
