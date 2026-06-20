---
estimated_steps: 1
estimated_files: 1
skills_used: []
---

# T03: T03: Complete schema.prisma with all 42 bounded context entities

Rewrite schema.prisma to add all 38 remaining entities beyond the initial 4 Identity models: Shared (FileEntity, Comment, Tag, Category, Notification, AuditLog), CRM (Company, Contact, Lead), Sales (Deal, DealStage, DealActivity, ActivityAttachment), Contracts (Contract, ContractTemplate, ContractVersion, ContractSignatory), Projects (Project, ProjectMilestone, ProjectTask), Procurement (ProcurementRequest, Supplier, PurchaseOrder, Invoice, Payment, Budget, ApprovalRequest, Document), and Finance (Account, Transaction, Reconciliation, TaxRule, FinancialReport). Add all relations with explicit fields to handle circular dependencies (Deal ↔ Contract ↔ Project). Include indexes for foreign keys and query patterns. This is file-only work - no database required. The complete 42-entity schema should match docs/05-data-model.md specification.

## Inputs

- `apps/web/prisma/schema.prisma (existing 4 Identity models from T01)`
- `docs/05-data-model.md (full specification)`

## Expected Output

- `Complete schema.prisma with 42 entities`
- `All bounded contexts represented`
- `Relations properly defined`

## Verification

grep -c "model " apps/web/prisma/schema.prisma | grep -q 42 && grep -q "model FinancialReport" apps/web/prisma/schema.prisma && grep -q "relation(\"Contract\")" apps/web/prisma/schema.prisma

## Observability Impact

Schema validation errors visible on format failure
