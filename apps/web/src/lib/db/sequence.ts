import type { Prisma } from '@prisma/client'
import { ConflictError } from './errors'

export const PROJECT_PREFIX='ПМ'
export function formatProjectNumber(year:number,seq:number|bigint):string{
  return `${PROJECT_PREFIX}${year}-${String(seq).padStart(4,'0')}`
}

/** Call inside the same transaction that inserts both order entities.
 * Separate lock statement makes the next READ COMMITTED statement see previous
 * committed allocations. High-water includes BOTH tables, deleted rows and
 * both historical prefixes, never count+1. Failed transaction rolls back number.
 */
export async function nextProjectNumber(tx:Pick<Prisma.TransactionClient,'$queryRaw'>,year:number):Promise<string>{
  if(!Number.isInteger(year)||year<1000||year>9999)throw new ConflictError('Некорректный год номера заказа.')
  const [isolation]=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`
  if(isolation?.level!=='read committed')throw new ConflictError('Нумерация заказов требует READ COMMITTED.')
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261217,${year}::int)`
  const pattern=`^ПМ-?${year}-[0-9]+$`
  const [row]=await tx.$queryRaw<{lastValue:bigint}[]>`
    INSERT INTO "OrderNumberSequence" (year,"lastValue")
    SELECT ${year}::int,COALESCE(MAX(substring(n from '[0-9]+$')::numeric),0)::bigint+1
    FROM (SELECT "externalNumber" AS n FROM "Project" WHERE "externalNumber" ~ ${pattern}
          UNION ALL SELECT number FROM "Contract" WHERE number ~ ${pattern}) existing
    ON CONFLICT (year) DO UPDATE SET "lastValue"=GREATEST("OrderNumberSequence"."lastValue"+1,EXCLUDED."lastValue")
    RETURNING "lastValue"`
  if(!row||row.lastValue<=0n)throw new ConflictError('Не удалось выделить номер заказа.')
  return formatProjectNumber(year,row.lastValue)
}
