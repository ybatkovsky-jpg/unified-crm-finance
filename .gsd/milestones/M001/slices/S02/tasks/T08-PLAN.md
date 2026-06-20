---
estimated_steps: 10
estimated_files: 2
skills_used: []
---

# T08: Create Prisma client singleton and add DB health check

Create apps/web/src/lib/db.ts with a singleton PrismaClient instance (preventing multiple instances in dev with hot reload). Add database connection check to apps/web/src/app/api/health/route.ts, extending the health endpoint to report Postgres connection status.

Why: Singleton pattern prevents exhausting database connections during development hot reload. Health endpoint extension enables monitoring of DB connectivity for all dependent services.

Do:
1. Create apps/web/src/lib directory
2. Create db.ts with: import PrismaClient from '@prisma/client', declare global prisma variable, export getPrismaClient function
3. Implement singleton pattern with globalThis check for dev environment
4. Read existing apps/web/src/app/api/health/route.ts
5. Extend health response to include db: { status: 'UP' | 'DOWN', latency: number }
6. Add try/catch around Prisma query for connection test

Done when: apps/web/src/lib/db.ts exports getPrismaClient, health endpoint returns db status field.

## Inputs

- `apps/web/src/app/api/health/route.ts`

## Expected Output

- `apps/web/src/lib/db.ts`
- `apps/web/src/app/api/health/route.ts`

## Verification

test -f apps/web/src/lib/db.ts && grep -q "getPrismaClient" apps/web/src/lib/db.ts && grep -q "db:" apps/web/src/app/api/health/route.ts

## Observability Impact

Health endpoint exposes DB connection status, query latency visible in monitoring
