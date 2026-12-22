# G4-B0.1 B06-PERIOD — period guard matrix for financial write endpoints

Read-only source audit at `c8aa9444` (runtime `a136bdfc`). Period logic is implemented mainly in PostgreSQL triggers from migration `apps/web/prisma/migrations/20261216070000_period_close/migration.sql` and mapped to HTTP 409 by the Prisma query extension (`lib/db/decimal-extension.ts:63-74`, `lib/db/financial-period-error.ts:4-10`). `guard_*` below are trigger names/sections in that migration (file line references).

## Core mechanism

- Closing/reopening rows in `"PeriodClose"` take advisory xact lock `(19261216,45)` in `financial_period_writer()`/`period_close_writer()` (`migration:15-45`); row-level close history is append-only and validates transitions (`:50-69`). Period formats `YYYY`, `YYYY-Q1..Q4`, `YYYY-MM`; `assert_financial_period_open(d)` checks closed rows matching day's year/quarter/month and raises `CRM_PERIOD_CLOSED: <period>` (`:23-34`). Trigger also rejects non-READ-COMMITTED financial mutations (`:15-21`).
- Statement-level `period_writer_lock` (`BEFORE INSERT/UPDATE/DELETE` `financial_period_writer`) attached to `Transaction`, `Invoice`, `InvoiceItem`, `Delivery`, `Installation`, `DesignerBonus`, `CashFlowPayment`, `WarehouseTransaction`, `BOMItem` (`migration:209-217`) and `ProjectPayment` (`:265`). It forces shared advisory lock before row triggers read period state.
- `rethrowFinancialPeriodError` maps Prisma/raw errors containing `CRM_PERIOD_CLOSED:` to API 409; all model operations in `prisma` client go through decimal-extension to catch trigger errors.

## Row-level guard coverage (DB is authoritative even for alternate routes)

| Table / effective fact | Trigger/function | What invokes it (write routes) |
|---|---|---|
| `Transaction` | `aa_period_ledger` → `guard_ledger_period` (`:74-103,218`): checks old/new confirmed non-deleted effective rows; expense with `invoiceId` checks invoice paidAt when last linked expense changes; expense with externalId checks linked delivery/installation/bonus effective date (`:84-98`) | `POST/PATCH/DELETE /api/transactions` (`api/transactions/route.ts:98, .../[id]:83,182`); invoice pay expense (source invoice_payment, invoiceId); project payment record income (project-payments); delivery/installation/bonus auto expense; cashflow sync |
| `Invoice` | `aa_period_invoice` → `guard_invoice_period` (`:130-159,219`): validates old/new effective dates/receipt/change/delete incl linked invoice item coverage | `POST/PATCH/DELETE /api/invoices`, approve/reopen, recompute, item match |
| `InvoiceItem` | `aa_period_invoice_item` → `guard_invoice_item_period` (`:160-177,220`) | invoice line create/update/delete, match/unmatch, recompute |
| `Delivery` when `status='delivered'` | `aa_period_delivery` → `guard_dated_financial_fact('status','delivered','actualDate')` (`:221`); also `active_operational_fact` requires active project (`:292-305`) | `PATCH /api/deliveries/{id}`, `/status`; delivery receipt also writes warehouse/invoice |
| `Installation` when `status='completed'` | `aa_period_installation` (`:222`) same dated-fact/active-project triggers | installation PATCH/status routes |
| `DesignerBonus` when `status='paid'` | `aa_period_bonus` (`:223`) checks paidAt; install of bonus mark-paid | `PUT /api/projects/{id}/designer-bonus` upsert and `PATCH /api/designer-bonuses/{id}/mark-paid` |
| `CashFlowPayment` when `status='paid'` | `aa_period_cashflow` (`:224`) uses `date`; invalid null effective date rejected | cashflow payments create/update/delete; invoice payment sync |
| `WarehouseTransaction` | `aa_period_warehouse` → `guard_warehouse_period` (`:178-197,225`) checks `createdAt` for out/in/reserve/release? Guard details in migration; direct purchase receipt + delivery warehouse apply + warehouse transactions route all hit | `POST /api/warehouse/{id}/transactions`; purchase receipt; delivery delivered; production mail? no |
| `BOMItem` delete/price change | `aa_period_bom_price` → `guard_legacy_bom_price` (`:198-207,226`) checks affected out rows with null unitCost in closed periods | BOM item PATCH/DELETE routes |
| `ProjectPayment` | `aa_period_stage` → `guard_stage_period` (`:228-264,266`) checks old/new confirmed payment dates/receivedAt for stage changes; shared statement lock (`:265`) | project payment plan create/update/delete, record payment (`project-payments.ts`), invoice/payment sync |
| `Project.deletedAt` | `aa_period_project_visibility` (`:271-289`) blocks deleting project that has closed-period financial facts | `DELETE /api/projects/{id}` (also admin + financial references guard) |
| `Project` status completion | explicit transaction lock in `projects.completeWithCascade` (`lib/db/projects.ts:539-545`), not a period trigger | `POST /api/projects/{id}/complete` |
| `PurchaseRequest` status/items | no financial period trigger found for status transitions; purchase-request email/status are workflow, not money; `receivePurchaseItem` calls warehouse transaction which triggers period guard and comments closed period must not leave received (`lib/db/purchase-receipt.ts:38-40`) | purchase request status/items route; item receive |
| `Production`/allocation/cancel/mail | no direct period trigger; they acquire `lockFinancialWriter` shared to serialize with close; warehouse/production history triggers handle their own tables; cancel releases reservations via warehouse release trigger | production routes, cancel, allocation, mail, production integrity |

## Read/report endpoints

`GET /api/finance/summary`, `GET /api/projects/{id}/finances`, `GET /api/accounting/pnl`, `GET /api/accounting/cashflow`, `GET /api/accounting/plan-fact`, `GET /api/accounting/periods`, `/api/finance/debts`, `/api/finance/statements` are read-only; period filters restrict report range. They are not blocked by close (expected: reports readable) but values include only configured period. Get `GET /api/accounting/periods` (`api/accounting/periods/route.ts:6`) lists PeriodClose state; no direct write except close/reopen routes.

## Close/reopen contract

Close `POST /api/accounting/periods/close` (`api/accounting/periods/close/route.ts:6-12`): accounting section + `canRecordFinance` (admin/director/accountant), body `{period,note?}` (`period-closes.ts:6-12`), advisory xact lock, already closed returns `{replayed:true}` 200, new close 201. Reopen `POST /api/accounting/periods/{id}/reopen` (`api/accounting/periods/[id]/reopen/route.ts:6`): same guard; reason required (nonempty≤2000); only closed→open, already open 409; sets isClosed false/isReopened true/reopenedBy/At/reason (`period-closes.ts:32-41`). No dedicated credit-note/storno endpoint found; correction must be an open-period transaction/reopen policy (OWNER-06).

## B0.1 conclusion

Period protection is **wide at database level** (trigger coverage across financial fact tables) and route-independent; likely complete for listed tables. Not yet exhaustively executed; full guard behavior (e.g. exact old-date/update paths, `PurchaseRequest` not covered, direct `ProjectPayment` status) must be validated in G4-07/09 fixtures. Any closed-period POST/PATCH expected 409 with message; snapshots unchanged; do not bypass trigger by raw SQL.
