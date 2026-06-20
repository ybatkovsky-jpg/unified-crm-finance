---
estimated_steps: 1
estimated_files: 2
skills_used: []
---

# T08: T08: Create Prisma client singleton and health check stub

Create apps/web/src/lib/db.ts with a singleton PrismaClient instance using globalThis pattern to prevent multiple instances in dev with hot reload (follow Prisma docs for Next.js edge runtime compatibility). Create or update apps/web/src/app/api/health/route.ts to include a db status field - return stub status since migrations haven't been run yet (pending Docker fix). The health endpoint should be functional even without database connectivity.

## Inputs

- `apps/web/prisma/schema.prisma`
- `apps/web/src/app/api/health/route.ts (may exist from S01)`

## Expected Output

- `apps/web/src/lib/db.ts with singleton PrismaClient`
- `apps/web/src/app/api/health/route.ts with db status stub`

## Verification

test -f apps/web/src/lib/db.ts && grep -q "PrismaClient" apps/web/src/lib/db.ts && grep -q "db:" apps/web/src/app/api/health/route.ts

## Observability Impact

Health endpoint exposes DB connection status, query latency visible in monitoring
