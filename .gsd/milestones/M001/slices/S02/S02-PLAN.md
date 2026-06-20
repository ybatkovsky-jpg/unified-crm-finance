# S02: Prisma схема и миграции

**Goal:** Implement complete Prisma data model with 42 entities across 7 bounded contexts, generating migrations and TypeScript types for the unified CRM-finance system
**Demo:** npx prisma migrate dev проходит, npx prisma studio показывает схему

## Must-Haves

- npx prisma migrate dev completes without errors for all migrations
- npx prisma studio displays all 42 entities with correct relations
- TypeScript types generated in node_modules/.prisma/client match schema
- ADR-002 documents Prisma + SQLAlchemy consistency strategy

## Proof Level

- This slice proves: integration

## Integration Closure

Upstream surfaces: S01 docker compose with PostgreSQL database. New wiring: Prisma client singleton for database access, migration scripts for schema evolution. What remains: S03 will consume User model for NextAuth, S05 will read schema via SQLAlchemy views.

## Verification

- Runtime signals: Migration status logs, Prisma query logging in development. Inspection surfaces: npx prisma studio (visual schema), apps/web/prisma/migrations/ directory (migration history), /api/health endpoint extended with DB connection check. Failure visibility: Migration failure logs with SQL error context, Prisma Client generation errors with type mismatch details. Redaction constraints: DATABASE_URL secret not logged.

## Tasks

- [ ] **T01: Add Prisma 6 to apps/web and create Identity schema** `est:30m`
  Install @prisma/client and prisma as dependencies (not devDependencies - needed at runtime). Create apps/web/prisma/schema.prisma with generator, client config, PostgreSQL datasource using postgres hostname (not localhost), and Identity bounded context entities (User, Role, Permission, UserRole) with UUID primary keys via gen_random_uuid() default. Set up proper indexes for foreign keys and query patterns.
  - Files: `apps/web/package.json`, `apps/web/prisma/schema.prisma`
  - Verify: grep -q "@prisma/client" apps/web/package.json && grep -q "prisma" apps/web/package.json && test -f apps/web/prisma/schema.prisma

- [ ] **T02: Generate initial migration and verify Prisma setup** `est:20m`
  Run npx prisma migrate dev to create the initial migration for Identity entities. This creates the dev database in Docker, generates SQL migration files, and validates that Prisma can connect to PostgreSQL via the postgres hostname. Then run npx prisma generate to produce TypeScript types.
  - Files: `apps/web/prisma/migrations/*`, `node_modules/.prisma/client/*`
  - Verify: test -d apps/web/prisma/migrations && ls apps/web/prisma/migrations/* | head -1 && test -f node_modules/.prisma/client/index.d.ts

- [ ] **T03: Add Shared and CRM bounded contexts to schema** `est:40m`
  Extend schema.prisma with Shared (FileEntity, Comment, Tag, Category, Notification, AuditLog) and CRM (Company, Contact, Lead) bounded contexts. Shared entities are cross-cutting and used by all modules. CRM entities are the core business domain for customer relationship management. Add proper relations, indexes, and constraints.
  - Files: `apps/web/prisma/schema.prisma`
  - Verify: grep -q "model FileEntity" apps/web/prisma/schema.prisma && grep -q "model Company" apps/web/prisma/schema.prisma && grep -c "model " apps/web/prisma/schema.prisma | grep -q 13

- [ ] **T04: Generate Shared and CRM migrations** `est:20m`
  Run prisma migrate dev for the newly added Shared and CRM entities. Create two separate migrations (002_shared and 003_crm) to maintain bounded context isolation and enable easier rollback. Regenerate Prisma client after migrations.
  - Files: `apps/web/prisma/migrations/*`, `node_modules/.prisma/client/*`
  - Verify: test -d apps/web/prisma/migrations && ls apps/web/prisma/migrations/ | wc -l | grep -q 3 && grep -q "export type FileEntity" node_modules/.prisma/client/index.d.ts

- [ ] **T05: Add Sales, Contracts, Projects bounded contexts and generate migrations** `est:50m`
  Extend schema.prisma with Sales (Deal, DealStage, DealActivity, ActivityAttachment), Contracts (Contract, ContractTemplate, ContractVersion, ContractSignatory), and Projects (Project, ProjectMilestone, ProjectTask) entities. These domains have circular dependencies (Deal ↔ Contract ↔ Project) requiring explicit relation field specification. Create migrations 004_sales, 005_contracts, 006_projects.
  - Files: `apps/web/prisma/schema.prisma`, `apps/web/prisma/migrations/*`
  - Verify: ls apps/web/prisma/migrations/ | wc -l | grep -q 6 && grep -c "model " apps/web/prisma/schema.prisma | grep -q 25

- [ ] **T06: Add Procurement, Finance bounded contexts and complete migrations** `est:50m`
  Extend schema.prisma with remaining entities: Procurement (ProcurementRequest, Supplier, PurchaseOrder, Invoice, Payment, Budget, ApprovalRequest, Document) and Finance (Account, Transaction, Reconciliation, TaxRule, FinancialReport). Create final migrations 007_procurement and 008_finance. Verify complete 42-entity schema with all relations.
  - Files: `apps/web/prisma/schema.prisma`, `apps/web/prisma/migrations/*`
  - Verify: grep -c "model " apps/web/prisma/schema.prisma | grep -q 42 && ls apps/web/prisma/migrations/ | wc -l | grep -q 8 && grep -q "export type FinancialReport" node_modules/.prisma/client/index.d.ts

- [ ] **T07: Create ADR-002 documenting Prisma + SQLAlchemy consistency** `est:30m`
  Write ADR-002 at .gsd/adr/002-data-model.md documenting the data model architecture: Prisma as single source of truth for schema evolution, SQLAlchemy as read-mostly mirror for Python worker, migration consistency strategy, and verification approach.
  - Files: `.gsd/adr/002-data-model.md`
  - Verify: test -f .gsd/adr/002-data-model.md && grep -q "## Context" .gsd/adr/002-data-model.md && grep -q "## Decision" .gsd/adr/002-data-model.md && grep -q "Prisma" .gsd/adr/002-data-model.md

- [ ] **T08: Create Prisma client singleton and add DB health check** `est:20m`
  Create apps/web/src/lib/db.ts with a singleton PrismaClient instance (preventing multiple instances in dev with hot reload). Add database connection check to apps/web/src/app/api/health/route.ts, extending the health endpoint to report Postgres connection status.
  - Files: `apps/web/src/lib/db.ts`, `apps/web/src/app/api/health/route.ts`
  - Verify: test -f apps/web/src/lib/db.ts && grep -q "getPrismaClient" apps/web/src/lib/db.ts && grep -q "db:" apps/web/src/app/api/health/route.ts

## Files Likely Touched

- apps/web/package.json
- apps/web/prisma/schema.prisma
- apps/web/prisma/migrations/*
- node_modules/.prisma/client/*
- .gsd/adr/002-data-model.md
- apps/web/src/lib/db.ts
- apps/web/src/app/api/health/route.ts
