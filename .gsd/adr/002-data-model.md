# ADR-002: Data Model Architecture (Prisma + SQLAlchemy Consistency)

**Status:** Accepted
**Date:** 2026-06-20
**Context:** Milestone M001 (Infrastructure and Data Model)
**Related Requirements:** R009
**Related Decisions:** ADR-001

---

## Context

The unified CRM-finance system uses a hybrid backend architecture (ADR-001) with both Node.js (Next.js API Routes) and Python (FastAPI worker) accessing the same PostgreSQL database. This introduces a critical consistency challenge:

- **Next.js** uses **Prisma ORM** for type-safe database access
- **Python FastAPI worker** uses **SQLAlchemy** for data processing (AI agents, email, Excel)
- Both ORMs must stay synchronized with the same database schema

Without a clear strategy, schema changes could cause:
- Type mismatches between Prisma-generated types and SQLAlchemy models
- Migration conflicts
- Runtime errors in Python worker when Prisma schema evolves
- Loss of type safety guarantees

The data model spans 42 entities across 7 bounded contexts (Identity, Shared, CRM, Sales, Contracts, Projects, Procurement, Finance), as documented in `docs/05-data-model.md`.

---

## Decision

**Establish Prisma as the single source of truth for database schema evolution. Python SQLAlchemy uses reflection, not declarative models.**

### 1. Schema Ownership

**Prisma schema at `apps/web/prisma/schema.prisma` is the canonical source:**
- All table definitions, relations, indexes, and constraints are defined here
- Prisma migrations (`npx prisma migrate dev`) are the only way to evolve the schema
- No manual DDL in PostgreSQL; no separate SQLAlchemy migration files

### 2. SQLAlchemy Integration Pattern

**Python uses `automap_base()` for reflection, NOT declarative models:**

```python
# apps/worker/app/db.py
from sqlalchemy.ext.automap import automap_base
from sqlalchemy import create_engine

# Reflect schema from PostgreSQL (reads Prisma's tables)
Base = automap_base()
engine = create_engine(os.getenv("DATABASE_URL"))
Base.prepare(autoload_with=engine)

# Access reflected models by name (matching Prisma model names)
User = Base.classes.User
Contact = Base.classes.Contact
Deal = Base.classes.Deal
```

**Key points:**
- SQLAlchemy reads the actual PostgreSQL schema, not separate Python class definitions
- Model classes are generated dynamically at runtime via reflection
- When Prisma migrates, SQLAlchemy automatically sees the new schema on next worker restart
- No need to maintain parallel model definitions in Python

### 3. Migration Flow

**Schema evolution always flows through Prisma:**

```
1. Developer edits apps/web/prisma/schema.prisma
2. Run: npx prisma migrate dev --name describe_change
3. Prisma generates:
   - SQL migration in apps/web/prisma/migrations/
   - Updated TypeScript types in node_modules/.prisma/client/
4. PostgreSQL schema is updated
5. Python worker (SQLAlchemy) re-reflects on next restart:
   - automap_base() reads new schema from PostgreSQL
   - No code changes needed in Python
```

### 4. Write Access Boundaries

**Prisma (Next.js) owns writes; Python is read-mostly:**

| Operation | Next.js (Prisma) | Python (SQLAlchemy) |
|-----------|------------------|---------------------|
| CRUD operations | ✅ Full authority | ⚠️ Read-only views |
| Task results | ✅ Via API | ✅ Limited to task result tables |
| Schema changes | ✅ Prisma migrations | ❌ Never |
| Bulk processing | ❌ Use worker | ✅ Celery tasks read, write results |

**Python write patterns:**
- Prefer writing via Next.js API endpoints (HTTP/webhooks)
- Direct SQLAlchemy writes limited to task result tables (e.g., `EmailLog`, `SyncLog`)
- Never modify core CRM/Finance tables directly from Python

### 5. Type Consistency Verification

**S05 (FastAPI Worker) includes automated type checks:**

```python
# Verification script run in CI/CD
def verify_prisma_sqlalchemy_consistency():
    """Compare Prisma schema reflected types with SQLAlchemy inspection."""
    prisma_models = read_prisma_schema()  # Parse schema.prisma
    sqlalchemy_models = inspect_database()

    for model in prisma_models:
        assert model.name in sqlalchemy_models
        for field in model.fields:
            sqlalchemy_field = sqlalchemy_models[model.name][field.name]
            assert prisma_type_to_sqlalchemy(field.type) == sqlalchemy_field.type
```

**Verification triggers:**
- Pre-commit hook for `apps/web/prisma/schema.prisma` changes
- CI gate in S06 (CI/CD pipeline)
- Manual verification via `npm run verify:orm-consistency`

---

## Rationale

### Why Prisma as Single Source of Truth

1. **Type Safety**: Prisma generates TypeScript types that guarantee compile-time correctness for 95% of database operations (Next.js API)
2. **Migration Tooling**: Prisma Migrate provides reversible, versioned migrations with automatic rollback
3. **Developer Experience**: Single schema file is easier to maintain than parallel Prisma + SQLAlchemy definitions
4. **Ecosystem Alignment**: Frontend + backend both use TypeScript; Prisma bridges the gap

### Why SQLAlchemy Reflection Over Declarative Models

1. **Zero Duplication**: No need to maintain separate Python class definitions that mirror Prisma
2. **Automatic Sync**: When Prisma migrates, SQLAlchemy sees changes immediately on restart
3. **Python Flexibility**: Reflection works well for read-heavy processing tasks (AI, email, Excel)
4. **Simplified Maintenance**: One source of truth reduces merge conflicts and drift

### Why Not Other Approaches

| Approach | Pros | Cons |
|----------|------|------|
| **Prisma + SQLAlchemy Declarative** | Explicit Python types | Duplicate model definitions; drift risk; maintenance burden |
| **Pure Prisma (Python via edge)** | Single ORM | Prisma doesn't support Python; would require Node wrapper |
| **Pure SQLAlchemy** | Single ORM | Lose Prisma's type safety for Next.js; more migration work |
| **Database-generated Prisma** | Auto-sync with DB | Prisma generates from schema, not reverse; breaks migration flow |

---

## Alternatives Considered

### Alternative 1: Maintain Parallel Prisma and SQLAlchemy Models

**Approach**: Define `apps/worker/app/models.py` with SQLAlchemy declarative classes that mirror Prisma models.

**Rejected because**:
- Every Prisma schema change requires updating Python models
- High risk of drift (e.g., developer adds Prisma field, forgets Python)
- Merge conflicts when two teams modify same entities
- Violates DRY principle

### Alternative 2: Prisma_generate for Python

**Approach**: Use tools like `prisma-python` or code generators to create SQLAlchemy models from Prisma schema.

**Rejected because**:
- Prisma's official Python SDK is early and doesn't match TypeScript Prisma Client capabilities
- Custom generators add build complexity and potential failures
- Reflection is simpler and sufficient for read-mostly Python workload

### Alternative 3: Separate Schemas (Next.js and Python use different tables)

**Approach**: Next.js owns CRM/Finance tables; Python owns task result tables; minimal overlap.

**Rejected because**:
- Defeats purpose of unified system
- Requires complex data synchronization
- Reporting requires joining across schemas
- Against "single database" principle from ADR-001

---

## Consequences

### Positive

1. **Single Source of Truth**: Prisma schema is the only place to define tables
2. **Type Safety**: End-to-end TypeScript for Next.js API ensures compile-time correctness
3. **Zero Duplication**: SQLAlchemy reflection eliminates parallel model definitions
4. **Simple Migration Flow**: One command (`npx prisma migrate dev`) updates both runtimes
5. **Clear Boundaries**: Next.js writes, Python reads—reduces conflict risk

### Negative

1. **Python Runtime Reflection**: No compile-time type checking in Python; errors at runtime
2. **Restart Required**: SQLAlchemy reflects schema at startup, not hot-reload
3. **Learning Curve**: Python developers must understand Prisma migration flow
4. **Verification Overhead**: Need CI checks to ensure consistency (planned for S05)

### Mitigation

- **Comprehensive Testing**: S05 includes integration tests that exercise SQLAlchemy queries against Prisma schema
- **Documentation**: This ADR and inline comments in Python code explain the reflection pattern
- **CI Gates**: S06 includes automated ORM consistency checks in pipeline
- **Developer Training**: Onboarding materials cover the Prisma-first workflow

---

## Implementation

### File Structure

```
apps/
├── web/
│   └── prisma/
│       ├── schema.prisma          # Single source of truth
│       └── migrations/            # Prisma migration history
└── worker/
    └── app/
        ├── db.py                   # SQLAlchemy engine + automap_base()
        └── models_reflected.py     # Helper for type hints (optional)
```

### SQLAlchemy Setup (apps/worker/app/db.py)

```python
from sqlalchemy.ext.automap import automap_base
from sqlalchemy.orm import Session
from sqlalchemy import create_engine
import os

# Reflect schema from PostgreSQL (defined by Prisma)
Base = automap_base()
engine = create_engine(os.getenv("DATABASE_URL"))
Base.prepare(autoload_with=engine)

# Access reflected models by Prisma model name
User = Base.classes.User
Contact = Base.classes.Contact
Deal = Base.classes.Deal
# ... all 42 entities available as Base.classes.<ModelName>

def get_db():
    """FastAPI dependency for database session."""
    with Session(engine) as session:
        yield session
```

### Migration Workflow Example

**Scenario: Add `leadScore` field to `Contact` model**

1. **Edit Prisma schema:**
   ```prisma
   model Contact {
     // ... existing fields
     leadScore Int @default(0)  // NEW FIELD
   }
   ```

2. **Run Prisma migration:**
   ```bash
   npx prisma migrate dev --name add_contact_lead_score
   ```

3. **Verify migration applied:**
   ```bash
   npx prisma studio  # Visual verification
   ```

4. **Python sees new field automatically on restart:**
   ```python
   # No code changes needed
   contact = session.query(Contact).first()
   print(contact.leadScore)  # Works after restart
   ```

### Verification Commands

```bash
# Verify Prisma schema is valid
npx prisma validate

# Check migration status
npx prisma migrate status

# View reflected tables (Python)
python -c "from app.db import Base; print(Base.classes.keys())"
```

---

## Related Decisions

- **ADR-001**: Hybrid Architecture (Next.js API Routes + Python FastAPI) — establishes why both ORMs exist
- **S02**: Data Model Implementation — builds the 42-entity Prisma schema
- **S05**: FastAPI Worker — implements SQLAlchemy reflection and verification
- **docs/05-data-model.md**: Complete entity specification

---

## References

- Prisma schema: `apps/web/prisma/schema.prisma`
- Data model specification: `docs/05-data-model.md`
- ADR-001: `.gsd/adr/001-hybrid-architecture.md`
- M001 Context: `.gsd/milestones/M001/M001-CONTEXT.md`
