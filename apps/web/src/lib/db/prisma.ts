/**
 * PrismaClient singleton (Decimal-normalized) — ЕДИНСТВЕННЫЙ экземпляр.
 *
 * Avoids "too many Prisma Clients" error in development due to hot-reloading.
 * Enables query logging in development for observability.
 * Обёрнут withDecimalNumbers — денежные поля (Decimal(15,2)) возвращаются как number.
 */

import { PrismaClient, type Prisma } from '@prisma/client';
import { withDecimalNumbers, DecimalNormalizedClient } from './decimal-extension';

// Global singleton pattern
const globalForPrisma = globalThis as unknown as {
  prisma: DecimalNormalizedClient | undefined;
};

/**
 * Singleton PrismaClient instance (Decimal-normalized)
 * Reuses existing instance in hot-reload scenarios
 */
export const prisma =
  globalForPrisma.prisma ??
  withDecimalNumbers(
    // Keep the existing extension's PrismaClientOptions type boundary; omit remains active at runtime.
    new PrismaClient<Prisma.PrismaClientOptions>({
      // Explicit passwordHash selection is used by login only; never return it in relation includes.
      omit: { user: { passwordHash: true }, refreshToken: { token: true } },
      log: process.env.AUTH_TRUSTED_PUBLIC_KEY ? [] : process.env.PRISMA_LOG_QUERY === '1'
        ? ['query', 'error', 'warn']
        : ['error'],
    }),
  );

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

/**
 * Graceful shutdown hook
 * Call this before process exit to close database connections
 */
export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}

export default prisma;
