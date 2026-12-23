# R02/R03 operational cost explicit allocation attribution — Lev

Runtime `1198a652b54dd37fb59c11172b3a6614b0bb62c1` (parent e7834ce5). **85th migration** `20261223213000_operational_cost_allocation`.

- Prisma: Delivery.costAllocationId String? and Installation.costAllocationId String? nullable FK to AcceptanceAllocation(id), ON DELETE/UPDATE RESTRICT, indexes; inverse relations on AcceptanceAllocation. Migration adds fields/indexes/FKs, fresh DB deploy fully applied.
- API validation whitelist accepts `costAllocationId` nonempty trimmed string or null on delivery/installation create/update. Repositories validate the selected allocation belongs to the project. Types/create/update persist it. (Installation update uses unchecked input type to allow scalar FK.)
- finance-cost operational helper accepts allocationId: explicit allocation used even if project has multiple allocations; invalid/cross-project explicit ID rejected; when omitted existing behavior auto-posts only when exactly one allocation exists. Delivery/installation status hooks pass saved costAllocationId.
- Real PG harness upgrade to85 migrations: **17/17 PASS**. New COST-13 creates a separate project with two draft acts/two allocations4,000,000+6,000,000 against10,000,000 obligation; Delivery cost1000RUB explicitly mapped to first allocation; delivered transition posts DELIVERY_PERFORMED100000 kopecks/COGS? no—draft act => WIP100000 on chosen allocation; project COGS0/WIP100000. Existing COST-12 single-allocation no-regression. tsc exit0; logistics-access tests4/4 PASS.
- Limits: optional mapping has API/repository support only; NO UI selector added yet for Delivery/Installation forms. Multi-allocation without explicit mapping still returns posted:false by design (manual cost entry with allocation remains available). No browser test of new field. Full Vitest/Next build not rerun after this schema change yet. Main/fix/prod untouched.

## Follow-up full regression after migration85 — runtime1198a652
- Full npm test exit0:137 files passed/7 skipped,1699 tests passed/10 skipped/0 failed. Next build exit0. tsc previously exit0; logistics-access targeted4/4; freshDB85 cost harness17/17. Logs vitest-full-after-migration85.log,next-build-after-migration85.log.

## Follow-up UI selectors — runtime `6bbddd59ac69e67881bac968b57d796b470786e7`
- Client DTOs include costAllocationId. DeliveryCreateDialog and CreateInstallationModal load project allocations when open/project available and render optional select labeled by scopeDescription or act/obligation code; default __auto maps to undefined preserving backend safe single-allocation behavior. Explicit selected id sent in create payload. Delivery invoice change clears selection. tsc exit0, Next build exit0. No real browser interaction test for selects yet; API/migration/harness from1198a652 remain.
