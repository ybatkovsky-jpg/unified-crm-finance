---
estimated_steps: 10
estimated_files: 2
skills_used: []
---

# T01: Installed Prisma 6 dependencies and created Identity schema with User, Role, Permission, UserRole models

Install @prisma/client and prisma as dependencies (not devDependencies - needed at runtime). Create apps/web/prisma/schema.prisma with generator, client config, PostgreSQL datasource using postgres hostname (not localhost), and Identity bounded context entities (User, Role, Permission, UserRole) with UUID primary keys via gen_random_uuid() default. Set up proper indexes for foreign keys and query patterns.

Why: This foundational task validates Prisma + PostgreSQL integration with minimal complexity before adding 38 more entities. Identity context is required by S03 (NextAuth) and provides the auth foundation for all modules.

Do:
1. Run `npm install @prisma/client@^6.0.0 prisma@^6.0.0` in apps/web
2. Create apps/web/prisma/ directory
3. Create schema.prisma with generator client { provider = "prisma-client-js", previewFeatures = ["fullTextSearch"] }, datasource db { provider = "postgresql", url = env("DATABASE_URL") }
4. Add Identity models: User (id UUID default gen_random_uuid(), email unique indexed, name, passwordHash, createdAt, updatedAt), Role (id, name unique, description, permissions Json, createdAt, updatedAt), Permission (id, resource, action, condition, createdAt, updatedAt), UserRole junction (id, userId, roleId with @@index([userId]), @@index([roleId]))
5. Add @@index on foreign keys and frequently queried fields
6. Create apps/web/prisma/.keep for git tracking

Done when: apps/web/package.json contains both @prisma/client and prisma, apps/web/prisma/schema.prisma exists with Identity models, npm install succeeds without errors.

## Inputs

- `apps/web/package.json`
- `.env.example`

## Expected Output

- `apps/web/package.json`
- `apps/web/prisma/schema.prisma`
- `apps/web/prisma/.keep`

## Verification

grep -q "@prisma/client" apps/web/package.json && grep -q "prisma" apps/web/package.json && test -f apps/web/prisma/schema.prisma

## Observability Impact

Prisma query logging enabled in development, migration logs visible in docker compose logs
