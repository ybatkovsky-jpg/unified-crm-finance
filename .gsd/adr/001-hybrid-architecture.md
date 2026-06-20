# ADR-001: Hybrid Architecture (Next.js API Routes + Python FastAPI)

**Status:** Accepted
**Date:** 2026-06-20
**Context:** Milestone M001 (Infrastructure and Data Model)
**Related Requirement:** R008

---

## Context

The unified CRM-finance system combines functionality from two existing projects:
- **zakuppro**: Python/FastAPI backend with Next.js frontend
- **finpro**: Pure Next.js with API Routes backend

Both projects use identical frontend stacks (Next.js 16 + React 19 + TypeScript + shadcn/ui), but have different backend approaches. The goal is to unify these systems while minimizing rewrite and leveraging each technology's strengths.

Key constraints from the technical specification (`docs/04-tech-stack.md`):
- Full refactor required with preservation of current technology stack
- Frontend: Next.js 16, React 19, TypeScript
- Backend: Must support both CRUD operations and intensive background processing (AI agents, email, Excel processing)

---

## Decision

**Use a hybrid backend architecture:**

1. **Next.js API Routes** as the primary API for:
   - CRUD operations (Users, Organizations, Deals, Projects, Contracts, etc.)
   - Authentication and authorization
   - UI-facing business logic
   - Real-time features via Server-Sent Events

2. **Python FastAPI (Worker)** as a specialized processing layer for:
   - AI/LLM operations (LangChain, OpenAI, Anthropic, DeepSeek)
   - Email processing (imapflow, aiosmtplib)
   - Excel/PDF parsing (pandas, pdfplumber)
   - Background tasks via Celery + RabbitMQ
   - Telegram bot integration

3. **Shared PostgreSQL database** accessed by both runtimes:
   - Next.js via Prisma ORM (read/write authority)
   - Python via SQLAlchemy (read-only views for processing, limited write access for task results)

---

## Rationale

### Why Next.js API Routes as Primary Backend

1. **Type Safety End-to-End**: TypeScript on both frontend and backend ensures type consistency without extra tooling
2. **Simplified Deployment**: Single runtime process serves both UI and API; no separate API server management
3. **Performance for CRUD**: Direct Prisma access is efficient for standard database operations
4. **Developer Experience**: Hot reload, shared types, and unified debugging experience
5. **Alignment with finpro**: Preserves proven patterns from the existing system

### Why Python FastAPI for Background Processing

1. **AI/ML Ecosystem**: Python has superior libraries for LLM orchestration (LangChain), data analysis (pandas), and document parsing
2. **Existing Investment**: zakuppro's AI agent code (40K+ lines) can be migrated with minimal changes
3. **Task Queue Maturity**: Celery + RabbitMQ provides robust retry, DLQ, and monitoring for long-running tasks
4. **Email Processing**: imapflow and aiosmtplib offer better async IMAP/SMTP support than Node equivalents
5. **Financial Analysis**: pandas + openpyxl excel processing is industry-standard

### Why Not a Single Runtime

| Approach | Pros | Cons |
|----------|------|------|
| **Pure Next.js** | One language, simpler deployment | LLM/Python ecosystem not available; would need to rewrite 40K+ lines of AI code |
| **Pure Python** | Strong AI/data libraries | React/Next.js frontend still requires Node; losing Prisma's type safety; UI integration more complex |
| **Hybrid (chosen)** | Best of both worlds; minimal rewrite; typed end-to-end where it matters | Two runtimes to maintain; ORM consistency requires discipline |

### Addressing the Dual ORM Risk

Having both Prisma (Next.js) and SQLAlchemy (Python) access the same database introduces consistency risks. This is mitigated by:

1. **Single Source of Truth**: Prisma schema at `apps/web/prisma/schema.prisma` defines all tables
2. **Python as Read-Mostly**: SQLAlchemy primarily reads data for processing; writes are limited to task results
3. **Verification**: S02 (Data Model) includes explicit consistency checks between Prisma and SQLAlchemy models
4. **Shared Views**: Python accesses database via Prisma-generated views where possible

---

## Alternatives Considered

### Alternative 1: Pure Next.js with Edge Functions

**Approach**: Move all Python logic to Node.js equivalents (Edge Functions for AI, Node-Mailer for email)

**Rejected because**:
- LLM orchestration libraries in Node are less mature than LangChain
- Would require complete rewrite of 40K+ lines of proven AI code
- Excel/CSV processing is slower and less capable in Node

### Alternative 2: Pure Python with FastAPI + Separate Frontend Build

**Approach**: Next.js builds static frontend, FastAPI serves all API requests

**Rejected because**:
- Losing Prisma's type-safe ORM
- More complex deployment (separate frontend/backend)
- React Server Components cannot work without Next.js runtime
- Worse developer experience (no co-located API routes)

### Alternative 3: Microservices with gRPC

**Approach**: Split into many independent services with gRPC communication

**Rejected because**:
- Over-engineered for current scale (M001 is infrastructure milestone)
- Adds latency and complexity for minimal benefit
- Not justified for single-team development

---

## Consequences

### Positive

1. **Minimal Rewrite**: AI agent code from zakuppro migrates nearly unchanged
2. **Type Safety**: End-to-end TypeScript for all user-facing operations
3. **Right Tool for Job**: Python for heavy processing, Node for request/response
4. **Simplified Deployment**: Single `docker compose up` for development
5. **Proven Patterns**: Both approaches already validated in production (zakuppro, finpro)

### Negative

1. **Two Runtimes**: Operations team must understand both Node.js and Python deployments
2. **ORM Consistency**: Requires discipline to keep Prisma and SQLAlchemy views synchronized
3. **Build Complexity**: Docker Compose must orchestrate 5+ services
4. **Learning Curve**: New team members must understand hybrid architecture boundaries

### Mitigation

- ADR-002 (Data Model) will establish Prisma as single source of truth
- S06 (CI/CD) will include automated checks for ORM consistency
- Documentation will clearly separate responsibilities between runtimes

---

## Implementation

### Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                          Browser (Client)                           │
└─────────────────────────────┬───────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        Next.js 16 (App Router)                      │
│  ┌──────────────────────┐  ┌────────────────────────────────────┐ │
│  │   React UI Layer     │  │        API Routes                    │ │
│  │  (shadcn/ui, Zustand)│  │  /api/v1/* (Prisma + NextAuth)      │ │
│  └──────────────────────┘  └──────────────────────┬───────────────┘ │
└─────────────────────────────────────────────────────┼────────────────┘
                                                        │ HTTP/webhooks
                              ┌─────────────────────────┼───────────────────┐
                              │                         ▼                   │
                              │           ┌───────────────────────────────┐ │
                              │           │   Python FastAPI Worker       │ │
                              │           │  ┌─────────────────────────┐ │ │
                              │           │  │ Celery Tasks             │ │ │
                              │           │  │ • AI/LLM processing      │ │ │
                              │           │  │ • Email polling/sending  │ │ │
┌─────────────────────────────┼───────────┼─→│ • Excel/PDF parsing      │ │ │
│  PostgreSQL 16              │           │  │ • Telegram notifications │ │ │
│  (shared database)           │           │  └─────────────────────────┘ │ │
│  ┌───────────────────────┐  │           │  ┌─────────────────────────┐ │ │
│  │ Tables (via Prisma)   │  │           │  │ SQLAlchemy (read-mostly) │ │ │
│  └───────────────────────┘  │           │  └─────────────────────────┘ │ │
└─────────────────────────────┼───────────└───────────────────────────────┘ │
                              │                                           │
                              └───────────────────┬───────────────────────┘
                                                  │
                    ┌─────────────────────────────┼───────────────────────┐
                    │                             ▼                       │
                    │              ┌──────────────────────────┐           │
                    │              │  RabbitMQ 3              │           │
                    │              │  (Task Queue + DLQ)      │           │
                    │              └──────────────────────────┘           │
                    │                                                     │
                    │              ┌──────────────────────────┐           │
                    └──────────────│  MinIO (S3-compatible)   │           │
                                   │  File storage            │           │
                                   └──────────────────────────┘           │
```

### Communication Patterns

1. **Synchronous**: Browser → Next.js API Routes → Prisma → PostgreSQL
2. **Asynchronous**:
   - Next.js API Routes → RabbitMQ → Python Celery Worker → PostgreSQL
   - External systems (Telegram, Email servers) → Python → RabbitMQ → PostgreSQL
3. **Webhooks**: Python → Next.js API Routes for status updates (optional for M001)

### File Structure

```
apps/
├── web/                    # Next.js (primary API + UI)
│   ├── src/
│   │   ├── app/           # App Router pages + API Routes
│   │   └── lib/
│   │       └── db.ts      # Prisma client
│   └── prisma/
│       └── schema.prisma  # Single source of truth for DB schema
└── worker/                # Python FastAPI (background processing)
    ├── app/
    │   ├── main.py        # FastAPI app (internal API)
    │   ├── celery_app.py  # Celery configuration
    │   ├── tasks/         # Background tasks
    │   └── models.py      # SQLAlchemy (read-only views)
    └── requirements.txt
```

---

## Related Decisions

- **ADR-002**: Data Model (Prisma schema definition)
- **S01**: Monorepo and Docker Compose setup
- **docs/04-tech-stack.md**: Full technology stack specification

---

## References

- Tech stack specification: `docs/04-tech-stack.md`
- S01 Research: `.gsd/milestones/M001/slices/S01/S01-RESEARCH.md`
- M001 Context: `.gsd/milestones/M001/M001-CONTEXT.md`
