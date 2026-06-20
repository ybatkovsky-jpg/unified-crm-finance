/**
 * Prisma Client Singleton
 *
 * In development, Next.js hot-reloads the module, which would create multiple
 * PrismaClient instances and exhaust the connection pool. This singleton pattern
 * caches the client globally across hot reloads.
 *
 * In production, the PrismaClient is created once and reused.
 */

import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

export function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.prisma) {
    globalForPrisma.prisma = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
    })
  }
  return globalForPrisma.prisma
}

// Export a singleton instance for convenience
export const prisma = getPrismaClient()
