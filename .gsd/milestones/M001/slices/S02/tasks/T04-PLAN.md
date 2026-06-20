---
estimated_steps: 8
estimated_files: 2
skills_used: []
---

# T04: Generate Shared and CRM migrations

Run prisma migrate dev for the newly added Shared and CRM entities. Create two separate migrations (002_shared and 003_crm) to maintain bounded context isolation and enable easier rollback. Regenerate Prisma client after migrations.

Why: Phased migrations isolate problems - if Shared entities fail, CRM remains unaffected. Separate migrations per bounded context enable targeted rollback.

Do:
1. Run `cd apps/web && npx prisma migrate dev --name 002_shared`
2. Run `cd apps/web && npx prisma migrate dev --name 003_crm`
3. Run `cd apps/web && npx prisma generate`
4. Verify FileEntity and Company types exist in generated client

Done when: apps/web/prisma/migrations/ contains 3 migration directories (001_identity, 002_shared, 003_crm), node_modules/.prisma/client has types for all 13 models.

## Inputs

- `apps/web/prisma/schema.prisma`

## Expected Output

- `apps/web/prisma/migrations/*`
- `node_modules/.prisma/client/*`

## Verification

test -d apps/web/prisma/migrations && ls apps/web/prisma/migrations/ | wc -l | grep -q 3 && grep -q "export type FileEntity" node_modules/.prisma/client/index.d.ts

## Observability Impact

Migration logs show SQL execution for each bounded context
