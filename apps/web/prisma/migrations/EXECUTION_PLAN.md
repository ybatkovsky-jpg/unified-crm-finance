# Prisma Migration Execution Plan

**Status:** BLOCKED - Docker Desktop not running
**Created:** 2025-06-20
**Task:** T09 - Execute migrations for 42-entity schema

## Current State

- Schema file: `apps/web/prisma/schema.prisma` (279 lines, 13 entities implemented)
- Entities defined: User, Role, Permission, UserRole, FileEntity, Comment, Tag, Category, Notification, AuditLog, Contact, LeadSource, Interaction
- Migrations directory: `apps/web/prisma/migrations/` (empty - awaiting Docker)

## Blocker

Docker Desktop is not running. The PostgreSQL container configured in `docker-compose.yml` is inaccessible via the `postgres` hostname. Error:

```
request returned 500 Internal Server Error for API route and version
http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.54/containers/json
```

## Required Infrastructure

### Docker Compose Services

From `docker-compose.yml`:

```yaml
postgres:
  image: postgres:16-alpine
  container_name: crm-postgres
  environment:
    POSTGRES_USER: crm
    POSTGRES_PASSWORD: crm_password
    POSTGRES_DB: crm
  ports:
    - "5432:5432"
  healthcheck:
    test: ["CMD-SHELL", "pg_isready -U crm -d crm"]
    interval: 10s
    timeout: 5s
    retries: 5
```

### Database Connection

From `.env.example`:

```
DATABASE_URL=postgresql://crm:crm_password@postgres:5432/crm?schema=public
```

## Execution Steps (When Docker is Available)

### 1. Start Docker Desktop

```bash
# Windows: Start Docker Desktop application
# Verify: docker info
```

### 2. Start PostgreSQL Container

```bash
cd /d/CLAUDE/Project/unified-crm-finance/.gsd/worktrees/M001
docker compose up -d postgres
docker compose logs postgres | tail  # Verify readiness
```

Expected output: "database system is ready to accept connections"

### 3. Create .env File

```bash
cp .env.example .env
# Or set DATABASE_URL directly:
export DATABASE_URL="postgresql://crm:crm_password@postgres:5432/crm?schema=public"
```

### 4. Verify Database Connection

```bash
docker exec crm-postgres psql -U crm -d crm -c "SELECT version();"
```

### 5. Generate Prisma Client

```bash
cd apps/web
npx prisma generate
```

Expected: Generated files in `node_modules/.prisma/client/`

### 6. Create Initial Migration

```bash
cd apps/web
npx prisma migrate dev --name init
```

Expected: Migration file created in `prisma/migrations/<timestamp>_init/`

### 7. Verify Migration SQL

Check the generated migration file contains:
- `CREATE TABLE` for all 13+ entities
- Foreign key constraints for relations
- Indexes for `@@index` directives
- UUID primary keys with `gen_random_uuid()` defaults

### 8. Verify Prisma Studio

```bash
cd apps/web
npx prisma studio
```

Navigate to `http://localhost:5555` and verify:
- All entities visible in sidebar
- Can create sample records
- Relations display correctly

### 9. Verify TypeScript Types

```bash
grep "export type FinancialReport" node_modules/.prisma/client/index.d.ts
# Or check for current entities:
grep "export type User" node_modules/.prisma/client/index.d.ts
```

### 10. Verify Migration Count

```bash
ls apps/web/prisma/migrations/ | wc -l  # Should be >= 1 after init
```

## Schema Coverage

Current schema implements **3 of 7 bounded contexts**:

| Context | Status | Models |
|---------|--------|--------|
| Identity | ✅ Complete | User, Role, Permission, UserRole |
| Shared | ✅ Complete | FileEntity, Comment, Tag, Category, Notification, AuditLog |
| CRM | ✅ Complete | Contact, LeadSource, Interaction |
| Sales | ⏳ Pending | Deal, DealStage, Pipeline |
| Projects | ⏳ Pending | Project, ProjectMember, Milestone |
| Contracts | ⏳ Pending | Contract, ContractStage, Signatory |
| Finance | ⏳ Pending | Invoice, Payment, FinancialReport |

**Remaining work:** 29 additional models to reach 42 total.

## Validation Commands

```bash
# Migration files exist
test -d apps/web/prisma/migrations && echo "OK"

# Migration count >= 1
ls apps/web/prisma/migrations/ | wc -l | grep -q 1

# Prisma Client generated
test -f node_modules/.prisma/client/index.d.ts && echo "OK"

# Type exports present
grep -q "export type User" node_modules/.prisma/client/index.d.ts

# Database connection test (after migration)
npx prisma db push --accept-data-loss  # Force sync if migrate fails
```

## Troubleshooting

### Docker Issues

- "Cannot connect to Docker daemon": Start Docker Desktop
- "Named pipe error": Restart Docker Desktop service on Windows
- "Container not running": `docker compose ps` to check status

### Database Issues

- "Connection refused": Verify `postgres` container is running
- "Authentication failed": Check DATABASE_URL credentials
- "Schema does not exist": Run `npx prisma db push` as fallback

### Prisma Issues

- "Client generation failed": Delete `node_modules/.prisma` and regenerate
- "Migration applies but types missing": Run `npx prisma generate`
- "Schema drift": `npx prisma migrate reset` (WARNING: destroys data)

## Next Steps After Unblocking

1. Resolve Docker Desktop startup issue (T02)
2. Execute migration creation steps above
3. Continue with Sales bounded context models
4. Complete Finance bounded context (including FinancialReport type)
5. Full schema validation against production PostgreSQL

## References

- Task Plan: `.gsd/milestones/M001/slices/S02/tasks/T09-PLAN.md`
- Schema: `apps/web/prisma/schema.prisma`
- Docker Compose: `docker-compose.yml`
- ADR-002: Prisma + SQLAlchemy consistency strategy
