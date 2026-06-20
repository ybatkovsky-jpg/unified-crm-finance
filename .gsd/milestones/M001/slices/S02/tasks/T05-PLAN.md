---
estimated_steps: 10
estimated_files: 2
skills_used: []
---

# T05: Add Sales, Contracts, Projects bounded contexts and generate migrations

Extend schema.prisma with Sales (Deal, DealStage, DealActivity, ActivityAttachment), Contracts (Contract, ContractTemplate, ContractVersion, ContractSignatory), and Projects (Project, ProjectMilestone, ProjectTask) entities. These domains have circular dependencies (Deal ↔ Contract ↔ Project) requiring explicit relation field specification. Create migrations 004_sales, 005_contracts, 006_projects.

Why: Sales, Contracts, and Projects are core business domains with complex interdependencies. Circular dependencies require explicit relation fields. Phased migrations maintain isolation.

Do:
1. Add Sales models: Deal (id, title, value, stageId relation, companyId relation, assignedToId relation to User, createdAt), DealStage (id, name, probability, order), DealActivity (id, dealId relation, type, description, createdAt), ActivityAttachment (id, activityId relation, fileId relation to FileEntity)
2. Add Contracts models: Contract (id, number, title, type, value, startDate, endDate, projectId relation, dealId relation, status), ContractTemplate (id, name, content), ContractVersion (id, contractId relation, version, content, createdAt), ContractSignatory (id, contractId relation, userId relation to User, signedAt)
3. Add Projects models: Project (id, name, description, status, startDate, endDate, budget, contractId relation, leadId relation), ProjectMilestone (id, projectId relation, name, dueDate, status), ProjectTask (id, milestoneId relation, title, status, assigneeId relation to User, dueDate)
4. Specify explicit fields and relations for Deal-Contract-Project cycles
5. Run migrations: `npx prisma migrate dev --name 004_sales`, `--name 005_contracts`, `--name 006_projects`
6. Run `npx prisma generate`

Done when: schema.prisma contains 25 models total, 6 migrations exist, all Sales/Contracts/Projects types generated.

## Inputs

- `apps/web/prisma/schema.prisma`

## Expected Output

- `apps/web/prisma/schema.prisma`
- `apps/web/prisma/migrations/*`
- `node_modules/.prisma/client/*`

## Verification

ls apps/web/prisma/migrations/ | wc -l | grep -q 6 && grep -c "model " apps/web/prisma/schema.prisma | grep -q 25

## Observability Impact

Circular dependency validation errors visible on migration failure
