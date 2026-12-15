import type { Prisma } from '@prisma/client'
import { ConflictError } from './errors'

/** One transactional yearly allocator, including archived legacy deals. */
export async function nextDealNumber(tx: Prisma.TransactionClient, year: number): Promise<string> {
  const prefix = 'С-'+year+'-'
  await tx.$executeRaw`INSERT INTO "DealNumberSequence" ("year","lastValue") VALUES (${year},0) ON CONFLICT ("year") DO NOTHING`
  const [seq] = await tx.$queryRaw<{lastValue:bigint}[]>`SELECT "lastValue" FROM "DealNumberSequence" WHERE "year"=${year} FOR UPDATE`
  const [legacy] = await tx.$queryRaw<{n:bigint}[]>`SELECT COALESCE(MAX(substring(number from ${prefix.length+1}::int)::bigint),0) AS n FROM "Deal" WHERE number ~ ${'^'+prefix+'[0-9]{1,18}$'}`
  const next = (seq.lastValue > legacy.n ? seq.lastValue : legacy.n) + 1n
  if (next > 9223372036854775807n) throw new ConflictError('Исчерпана последовательность номеров сделок.')
  await tx.$executeRaw`UPDATE "DealNumberSequence" SET "lastValue"=${next} WHERE "year"=${year}`
  return prefix+String(next).padStart(5,'0')
}
