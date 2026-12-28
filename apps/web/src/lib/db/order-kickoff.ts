import type {Prisma} from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError } from './errors'

type KickoffDb = Pick<Prisma.TransactionClient, '$queryRawUnsafe'>

type KickoffRow = {
  contractId: string | null
  contractKopecks: bigint | string | number
  contractStatus: string | null
  signedAt: Date | string | null
  stageCount: number | string | bigint
  plannedKopecks: bigint | string | number
  receivedKopecks: bigint | string | number
  netKopecks: bigint | string | number
}

/**
 * FIN-C.5.5.5B (R02/R03): one SQL statement reads Project + Contract + prepayment stages + net
 * OFFSET−RELEASE movements in a single PostgreSQL snapshot. The DB interface is typed and requires
 * $queryRawUnsafe; there is no silent fallback that ignores credit coverage.
 */
export async function getOrderKickoff(projectId: string, db: KickoffDb = prisma as unknown as Prisma.TransactionClient) {
  const rows = await db.$queryRawUnsafe<KickoffRow[]>(`
    SELECT p."contractId" AS "contractId",
           ROUND(p."contractAmount" * 100)::bigint AS "contractKopecks",
           c.status AS "contractStatus",
           c."signedAt" AS "signedAt",
           COALESCE(st.cnt, 0)::int AS "stageCount",
           COALESCE(st.planned, 0)::bigint AS "plannedKopecks",
           COALESCE(st.received, 0)::bigint AS "receivedKopecks",
           COALESCE(st.net, 0)::bigint AS "netKopecks"
    FROM "Project" p
    LEFT JOIN "Contract" c ON c.id = p."contractId" AND c."deletedAt" IS NULL
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS cnt,
             COALESCE(SUM(ROUND(pp."plannedAmount" * 100)), 0)::bigint AS planned,
             COALESCE(SUM(ROUND(pp."receivedAmount" * 100)), 0)::bigint AS received,
             COALESCE(SUM(COALESCE((
               SELECT SUM(CASE WHEN m.kind = 'RELEASE' THEN -m."amountKopecks" ELSE m."amountKopecks" END)
               FROM "FinanceCreditMovement" m
               WHERE m."targetPaymentId" = pp.id AND m."targetType" = 'PAYMENT_STAGE' AND m.kind IN ('OFFSET','RELEASE')
             ), 0)), 0)::bigint AS net
      FROM "ProjectPayment" pp
      WHERE pp."projectId" = p.id AND pp."paymentType" = 'prepayment'
    ) st ON true
    WHERE p.id = $1 AND p."deletedAt" IS NULL
  `, projectId)
  const row = rows[0]
  if (!row) throw new NotFoundError('Заказ не найден.')
  const signed = row.contractStatus === 'signed' || (row.contractStatus === 'active' && !!row.signedAt)
  const contractKopecks = BigInt(row.contractKopecks)
  const planned = Number(row.stageCount) > 0 ? BigInt(row.plannedKopecks) : (contractKopecks * 7n + 5n) / 10n
  const received = BigInt(row.receivedKopecks) + BigInt(row.netKopecks)
  const due = planned > received ? planned - received : 0n
  const prepaymentDue = Number(due) / 100
  return { signed, prepaymentDue, ready: signed && prepaymentDue === 0 }
}

export async function requireOrderKickoff(projectId: string, db?: KickoffDb) {
  const state = await getOrderKickoff(projectId, db)
  if (!state.signed) throw new ConflictError('Сначала отметьте договор подписанным.')
  if (state.prepaymentDue > 0) throw new ConflictError('Сначала зафиксируйте предоплату клиента.')
}
