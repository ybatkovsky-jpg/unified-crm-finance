---
estimated_steps: 10
estimated_files: 2
skills_used: []
---

# T06: Add Procurement, Finance bounded contexts and complete migrations

Extend schema.prisma with remaining entities: Procurement (ProcurementRequest, Supplier, PurchaseOrder, Invoice, Payment, Budget, ApprovalRequest, Document) and Finance (Account, Transaction, Reconciliation, TaxRule, FinancialReport). Create final migrations 007_procurement and 008_finance. Verify complete 42-entity schema with all relations.

Why: Procurement and Finance complete the data model. This is the final migration set. Full schema validation ensures all bounded contexts integrate correctly.

Do:
1. Add Procurement models: ProcurementRequest (id, requesterId relation to User, items Json, total, status, approvedBy relation), Supplier (id, name, email, phone, rating), PurchaseOrder (id, supplierId relation, items Json, total, status, orderDate), Invoice (id, supplierId relation, number, amount, dueDate, status, paidDate), Payment (id, invoiceId relation, amount, method, paidAt), Budget (id, category, amount, fiscalYear, remaining), ApprovalRequest (id, requestId, type, status, approverId relation, createdAt), Document (id, fileId relation to FileEntity, entityType, entityId)
2. Add Finance models: Account (id, name, type, balance, currency), Transaction (id, accountId relation, amount, type, categoryId, date, description), Reconciliation (id, transactionId relation, status, reconciledAt, notes), TaxRule (id, name, rate, effectiveDate, country), FinancialReport (id, type, period, data Json, generatedAt)
3. Add proper relations, indexes, and constraints
4. Run migrations: `npx prisma migrate dev --name 007_procurement`, `--name 008_finance`
5. Run `npx prisma generate`
6. Verify: `grep -c "model " apps/web/prisma/schema.prisma` equals 42

Done when: schema.prisma contains 42 models, 8 migrations exist, all types including FinancialReport generated successfully.

## Inputs

- `apps/web/prisma/schema.prisma`

## Expected Output

- `apps/web/prisma/schema.prisma`
- `apps/web/prisma/migrations/*`
- `node_modules/.prisma/client/*`

## Verification

grep -c "model " apps/web/prisma/schema.prisma | grep -q 42 && ls apps/web/prisma/migrations/ | wc -l | grep -q 8 && grep -q "export type FinancialReport" node_modules/.prisma/client/index.d.ts

## Observability Impact

Full schema migration logs show all 8 migrations applied, final validation confirms 42 entities
