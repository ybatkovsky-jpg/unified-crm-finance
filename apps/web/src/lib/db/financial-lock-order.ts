import type {Prisma} from '@prisma/client'

// Canonical order: financial-period advisory before any Project, Deal, invoice,
// production or payment row lock. Triggers retain their independent protection.
export async function lockFinancialWriter(tx:Pick<Prisma.TransactionClient,'$queryRaw'>){
 await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`
}
