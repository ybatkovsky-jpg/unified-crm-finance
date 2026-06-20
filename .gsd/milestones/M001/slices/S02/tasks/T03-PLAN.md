---
estimated_steps: 8
estimated_files: 1
skills_used: []
---

# T03: Add Shared and CRM bounded contexts to schema

Extend schema.prisma with Shared (FileEntity, Comment, Tag, Category, Notification, AuditLog) and CRM (Company, Contact, Lead) bounded contexts. Shared entities are cross-cutting and used by all modules. CRM entities are the core business domain for customer relationship management. Add proper relations, indexes, and constraints.

Why: Shared entities provide cross-cutting functionality for all modules. CRM entities are the core business domain. Adding them in a single task maintains bounded context coherence.

Do:
1. Add Shared models to schema.prisma: FileEntity (id, name, path, mimeType, size, uploaderId relation to User, createdAt), Comment (id, content, authorId relation to User, entityId, entityType, createdAt), Tag (id, name unique, color), Category (id, name unique, parentId self-referencing), Notification (id, userId, type, status, payload, createdAt), AuditLog (id, userId, action, entity, entityId, changes Json, createdAt)
2. Add CRM models: Company (id, name, taxId, industry, status, createdAt), Contact (id, firstName, lastName, email, phone, companyId relation, createdAt), Lead (id, name, status, value, companyId relation, assignedToId relation to User, createdAt)
3. Add proper @@relation decorators and @@index on foreign keys
4. Run `npx prisma format` to validate schema syntax

Done when: schema.prisma contains 13 models total (4 Identity + 6 Shared + 3 CRM), relations are properly defined, prisma format succeeds.

## Inputs

- `apps/web/prisma/schema.prisma`

## Expected Output

- `apps/web/prisma/schema.prisma`

## Verification

grep -q "model FileEntity" apps/web/prisma/schema.prisma && grep -q "model Company" apps/web/prisma/schema.prisma && grep -c "model " apps/web/prisma/schema.prisma | grep -q 13

## Observability Impact

Schema validation errors visible on format failure
