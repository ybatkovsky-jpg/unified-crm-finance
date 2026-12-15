import {expect,it,vi} from 'vitest'
import type {Prisma} from '@prisma/client'
import {formatProjectNumber,nextProjectNumber} from '@/lib/db/sequence'
it.each([[2026,1n,'ПМ2026-0001'],[2026,9999n,'ПМ2026-9999'],[2026,10000n,'ПМ2026-10000']] as const)('formats year %s sequence %s',(year,n,expected)=>expect(formatProjectNumber(year,n)).toBe(expected))
it('locks before allocating and reads both formats from both complete tables',async()=>{
 const query=vi.fn().mockResolvedValueOnce([{level:'read committed'}]).mockResolvedValueOnce([{ '?column?':1 }]).mockResolvedValueOnce([{lastValue:104n}])
 expect(await nextProjectNumber({$queryRaw:query} as unknown as Prisma.TransactionClient,2026)).toBe('ПМ2026-0104')
 const calls=query.mock.calls
 expect(String(calls[1][0])).toContain('pg_advisory_xact_lock')
 expect(calls[1][1]).toBe(2026)
 const sql=String(calls[2][0])
 expect(sql).toContain('"Project"');expect(sql).toContain('"Contract"');expect(sql).toContain('GREATEST');expect(sql).not.toContain('deletedAt');expect(sql).not.toContain('count(')
 expect(calls[2]).toContain('^ПМ-?2026-[0-9]+$')
})
it('fails closed at non-read-committed isolation',async()=>{
 const query=vi.fn().mockResolvedValueOnce([{level:'repeatable read'}])
 await expect(nextProjectNumber({$queryRaw:query} as unknown as Prisma.TransactionClient,2026)).rejects.toThrow('READ COMMITTED')
 expect(query).toHaveBeenCalledTimes(1)
})
it('rejects invalid year before SQL',async()=>{
 const query=vi.fn()
 await expect(nextProjectNumber({$queryRaw:query} as unknown as Prisma.TransactionClient,999)).rejects.toThrow()
 expect(query).not.toHaveBeenCalled()
})
