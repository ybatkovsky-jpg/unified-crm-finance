import type {Prisma} from '@prisma/client'

// Canonical order: U0 user-administration exclusive, then F3 financial-period
// shared, before any Project, Deal, invoice, production or payment row lock.
// U0 is re-entrant for callers that already acquired it via
// lockFreshActorForUpdate, so every lockFinancialWriter user is serialized
// against user/role changes even when it has no fresh-actor check of its own.
export async function lockFinancialWriter(tx:Pick<Prisma.TransactionClient,'$queryRaw'>){
 await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
 await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`
}

// Period and project closure must not upgrade a previously shared F3 lock.
export async function lockFinancialClosure(tx:Pick<Prisma.TransactionClient,'$queryRaw'>){
 await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
 await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,45)`
}
