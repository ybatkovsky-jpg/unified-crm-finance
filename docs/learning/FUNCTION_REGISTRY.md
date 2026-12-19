# Реестр функций CRM (исходный SHA 2faa9c1)

Статическая инвентаризация всех страниц и экспортируемых HTTP-операций. Статус BLOCKED означает, что выполнение в синтетической среде ещё не подтверждено; API-операция не считается автоматически доступной из UI. Для сложных страниц ниже приведены точки действий для декомпозиции и ручной проверки. IDs относятся к данному снимку.

| ID | Модуль | Функция | Маршрут | Роль/guard | Исходный код | Бизнес-процесс | Инструкция | Регламент | Тест | Статус |
|---|---|---|---|---|---|---|---|---|---|---|
| UI-001 | accounting | Открыть страницу /accounting/articles | /accounting/articles | admin, director, accountant | `apps/web/src/app/(app)/accounting/articles/page.tsx` | accounting | — | — | NOT RUN | BLOCKED |
| UI-002 | accounting | Открыть страницу /accounting/cashflow | /accounting/cashflow | admin, director, accountant | `apps/web/src/app/(app)/accounting/cashflow/page.tsx` | accounting | — | — | NOT RUN | BLOCKED |
| UI-003 | accounting | Открыть страницу /accounting | /accounting | admin, director, accountant | `apps/web/src/app/(app)/accounting/page.tsx` | accounting | — | — | NOT RUN | BLOCKED |
| UI-004 | accounting | Открыть страницу /accounting/periods | /accounting/periods | admin, director, accountant | `apps/web/src/app/(app)/accounting/periods/page.tsx` | accounting | — | — | NOT RUN | BLOCKED |
| UI-005 | accounting | Открыть страницу /accounting/plan-fact | /accounting/plan-fact | admin, director, accountant | `apps/web/src/app/(app)/accounting/plan-fact/page.tsx` | accounting | — | — | NOT RUN | BLOCKED |
| UI-006 | accounting | Открыть страницу /accounting/pnl | /accounting/pnl | admin, director, accountant | `apps/web/src/app/(app)/accounting/pnl/page.tsx` | accounting | — | — | NOT RUN | BLOCKED |
| UI-007 | analytics | Открыть страницу /analytics/funnel | /analytics/funnel | все, с дополнительными ограничениями | `apps/web/src/app/(app)/analytics/funnel/page.tsx` | analytics | — | — | NOT RUN | BLOCKED |
| UI-008 | analytics | Открыть страницу /analytics/margin | /analytics/margin | все, с дополнительными ограничениями | `apps/web/src/app/(app)/analytics/margin/page.tsx` | analytics | — | — | NOT RUN | BLOCKED |
| UI-009 | analytics | Открыть страницу /analytics | /analytics | все, с дополнительными ограничениями | `apps/web/src/app/(app)/analytics/page.tsx` | analytics | — | — | NOT RUN | BLOCKED |
| UI-010 | analytics | Открыть страницу /analytics/procurement | /analytics/procurement | все, с дополнительными ограничениями | `apps/web/src/app/(app)/analytics/procurement/page.tsx` | analytics | — | — | NOT RUN | BLOCKED |
| UI-011 | analytics | Открыть страницу /analytics/team | /analytics/team | все, с дополнительными ограничениями | `apps/web/src/app/(app)/analytics/team/page.tsx` | analytics | — | — | NOT RUN | BLOCKED |
| UI-012 | calendar | Открыть страницу /calendar | /calendar | все роли | `apps/web/src/app/(app)/calendar/page.tsx` | calendar | — | — | NOT RUN | BLOCKED |
| UI-013 | contracts | Открыть страницу /contracts/[id] | /contracts/[id] | admin, director, manager_designer | `apps/web/src/app/(app)/contracts/[id]/page.tsx` | contracts | — | — | NOT RUN | BLOCKED |
| UI-014 | contracts | Открыть страницу /contracts | /contracts | admin, director, manager_designer | `apps/web/src/app/(app)/contracts/page.tsx` | contracts | — | — | NOT RUN | BLOCKED |
| UI-015 | crm | Открыть страницу /crm/contacts/[id] | /crm/contacts/[id] | admin, director, manager_designer | `apps/web/src/app/(app)/crm/contacts/[id]/page.tsx` | crm | — | — | NOT RUN | BLOCKED |
| UI-016 | crm | Открыть страницу /crm/contacts | /crm/contacts | admin, director, manager_designer | `apps/web/src/app/(app)/crm/contacts/page.tsx` | crm | — | — | NOT RUN | BLOCKED |
| UI-017 | deals | Открыть страницу /deals/[id] | /deals/[id] | admin, director, manager_designer | `apps/web/src/app/(app)/deals/[id]/page.tsx` | deals | — | — | NOT RUN | BLOCKED |
| UI-018 | deals | Открыть страницу /deals | /deals | admin, director, manager_designer | `apps/web/src/app/(app)/deals/page.tsx` | deals | — | — | NOT RUN | BLOCKED |
| UI-019 | finance | Открыть страницу /finance/categories/[id] | /finance/categories/[id] | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/categories/[id]/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-020 | finance | Открыть страницу /finance/categories | /finance/categories | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/categories/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-021 | finance | Открыть страницу /finance/debts | /finance/debts | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/debts/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-022 | finance | Открыть страницу /finance | /finance | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-023 | finance | Открыть страницу /finance/payments | /finance/payments | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/payments/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-024 | finance | Открыть страницу /finance/statements | /finance/statements | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/statements/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-025 | finance | Открыть страницу /finance/transactions/[id] | /finance/transactions/[id] | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/transactions/[id]/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-026 | finance | Открыть страницу /finance/transactions | /finance/transactions | admin, director, manager_designer, supply, accountant | `apps/web/src/app/(app)/finance/transactions/page.tsx` | finance | — | — | NOT RUN | BLOCKED |
| UI-027 | offers | Открыть страницу /offers/[id] | /offers/[id] | уточнить по обработчику | `apps/web/src/app/(app)/offers/[id]/page.tsx` | offers | — | — | NOT RUN | BLOCKED |
| UI-028 | org | Открыть страницу /org/board | /org/board | все роли | `apps/web/src/app/(app)/org/board/page.tsx` | org | — | — | NOT RUN | BLOCKED |
| UI-029 | org | Открыть страницу /org/structure | /org/structure | все роли | `apps/web/src/app/(app)/org/structure/page.tsx` | org | — | — | NOT RUN | BLOCKED |
| UI-030 | org | Открыть страницу /org/templates | /org/templates | все роли | `apps/web/src/app/(app)/org/templates/page.tsx` | org | — | — | NOT RUN | BLOCKED |
| UI-031 | procurement | Открыть страницу /procurement/approvals/[id] | /procurement/approvals/[id] | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/approvals/[id]/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-032 | procurement | Открыть страницу /procurement/approvals | /procurement/approvals | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/approvals/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-033 | procurement | Открыть страницу /procurement/counterparties/[id] | /procurement/counterparties/[id] | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/counterparties/[id]/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-034 | procurement | Открыть страницу /procurement/counterparties | /procurement/counterparties | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/counterparties/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-035 | procurement | Открыть страницу /procurement/deliveries/[id] | /procurement/deliveries/[id] | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/deliveries/[id]/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-036 | procurement | Открыть страницу /procurement/deliveries | /procurement/deliveries | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/deliveries/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-037 | procurement | Открыть страницу /procurement/invoices/[id] | /procurement/invoices/[id] | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/invoices/[id]/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-038 | procurement | Открыть страницу /procurement/invoices | /procurement/invoices | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/invoices/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-039 | procurement | Открыть страницу /procurement | /procurement | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-040 | procurement | Открыть страницу /procurement/purchase-requests/[id] | /procurement/purchase-requests/[id] | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/purchase-requests/[id]/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-041 | procurement | Открыть страницу /procurement/purchase-requests | /procurement/purchase-requests | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/purchase-requests/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-042 | procurement | Открыть страницу /procurement/warehouse/[id] | /procurement/warehouse/[id] | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/warehouse/[id]/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-043 | procurement | Открыть страницу /procurement/warehouse | /procurement/warehouse | admin, director, manager_designer, technologist, supply, accountant, storekeeper | `apps/web/src/app/(app)/procurement/warehouse/page.tsx` | procurement | — | — | NOT RUN | BLOCKED |
| UI-044 | projects | Открыть страницу /projects/[id] | /projects/[id] | admin, director, manager_designer, technologist, supply, installer | `apps/web/src/app/(app)/projects/[id]/page.tsx` | projects | — | — | NOT RUN | BLOCKED |
| UI-045 | projects | Открыть страницу /projects | /projects | admin, director, manager_designer, technologist, supply, installer | `apps/web/src/app/(app)/projects/page.tsx` | projects | — | — | NOT RUN | BLOCKED |
| UI-046 | settings | Открыть страницу /settings/general | /settings/general | admin, director | `apps/web/src/app/(app)/settings/general/page.tsx` | settings | — | — | NOT RUN | BLOCKED |
| UI-047 | settings | Открыть страницу /settings | /settings | admin, director | `apps/web/src/app/(app)/settings/page.tsx` | settings | — | — | NOT RUN | BLOCKED |
| UI-048 | settings | Открыть страницу /settings/users | /settings/users | admin, director | `apps/web/src/app/(app)/settings/users/page.tsx` | settings | — | — | NOT RUN | BLOCKED |
| UI-049 | tasks | Открыть страницу /tasks/all | /tasks/all | все роли | `apps/web/src/app/(app)/tasks/all/page.tsx` | tasks | — | — | NOT RUN | BLOCKED |
| UI-050 | tasks | Открыть страницу /tasks/overdue | /tasks/overdue | все роли | `apps/web/src/app/(app)/tasks/overdue/page.tsx` | tasks | — | — | NOT RUN | BLOCKED |
| UI-051 | tasks | Открыть страницу /tasks | /tasks | все роли | `apps/web/src/app/(app)/tasks/page.tsx` | tasks | — | — | NOT RUN | BLOCKED |
| UI-052 | login | Открыть страницу /login | /login | уточнить по обработчику | `apps/web/src/app/login/page.tsx` | login | — | — | NOT RUN | BLOCKED |
| UI-053 | public | Открыть страницу / | / | уточнить по обработчику | `apps/web/src/app/page.tsx` | public | — | — | NOT RUN | BLOCKED |
| UI-054 | privacy | Открыть страницу /privacy | /privacy | уточнить по обработчику | `apps/web/src/app/privacy/page.tsx` | privacy | — | — | NOT RUN | BLOCKED |
| API-001 | acceptance-acts | PATCH /api/acceptance-acts/[id] | /api/acceptance-acts/[id] | см. обработчик | `apps/web/src/app/api/acceptance-acts/[id]/route.ts` | acceptance-acts | — | — | NOT RUN | BLOCKED |
| API-002 | acceptance-acts | DELETE /api/acceptance-acts/[id] | /api/acceptance-acts/[id] | см. обработчик | `apps/web/src/app/api/acceptance-acts/[id]/route.ts` | acceptance-acts | — | — | NOT RUN | BLOCKED |
| API-003 | acceptance-acts | PATCH /api/acceptance-acts/[id]/sign | /api/acceptance-acts/[id]/sign | см. обработчик | `apps/web/src/app/api/acceptance-acts/[id]/sign/route.ts` | acceptance-acts | — | — | NOT RUN | BLOCKED |
| API-004 | accounting | GET /api/accounting/cashflow | /api/accounting/cashflow | accounting | `apps/web/src/app/api/accounting/cashflow/route.ts` | accounting | — | — | NOT RUN | BLOCKED |
| API-005 | accounting | POST /api/accounting/periods/[id]/reopen | /api/accounting/periods/[id]/reopen | accounting | `apps/web/src/app/api/accounting/periods/[id]/reopen/route.ts` | accounting | — | — | NOT RUN | BLOCKED |
| API-006 | accounting | POST /api/accounting/periods/close | /api/accounting/periods/close | accounting | `apps/web/src/app/api/accounting/periods/close/route.ts` | accounting | — | — | NOT RUN | BLOCKED |
| API-007 | accounting | GET /api/accounting/periods | /api/accounting/periods | accounting | `apps/web/src/app/api/accounting/periods/route.ts` | accounting | — | — | NOT RUN | BLOCKED |
| API-008 | accounting | GET /api/accounting/plan-fact | /api/accounting/plan-fact | accounting | `apps/web/src/app/api/accounting/plan-fact/route.ts` | accounting | — | — | NOT RUN | BLOCKED |
| API-009 | accounting | GET /api/accounting/pnl | /api/accounting/pnl | accounting | `apps/web/src/app/api/accounting/pnl/route.ts` | accounting | — | — | NOT RUN | BLOCKED |
| API-010 | analytics | GET /api/analytics/budget-vs-actual | /api/analytics/budget-vs-actual | см. обработчик | `apps/web/src/app/api/analytics/budget-vs-actual/route.ts` | analytics | — | — | NOT RUN | BLOCKED |
| API-011 | analytics | GET /api/analytics/cashflow | /api/analytics/cashflow | см. обработчик | `apps/web/src/app/api/analytics/cashflow/route.ts` | analytics | — | — | NOT RUN | BLOCKED |
| API-012 | analytics | GET /api/analytics/funnel | /api/analytics/funnel | см. обработчик | `apps/web/src/app/api/analytics/funnel/route.ts` | analytics | — | — | NOT RUN | BLOCKED |
| API-013 | analytics | GET /api/analytics/margin | /api/analytics/margin | см. обработчик | `apps/web/src/app/api/analytics/margin/route.ts` | analytics | — | — | NOT RUN | BLOCKED |
| API-014 | analytics | GET /api/analytics/procurement-metrics | /api/analytics/procurement-metrics | см. обработчик | `apps/web/src/app/api/analytics/procurement-metrics/route.ts` | analytics | — | — | NOT RUN | BLOCKED |
| API-015 | analytics | GET /api/analytics/team-performance | /api/analytics/team-performance | см. обработчик | `apps/web/src/app/api/analytics/team-performance/route.ts` | analytics | — | — | NOT RUN | BLOCKED |
| API-016 | analytics | GET /api/analytics/transactions-summary | /api/analytics/transactions-summary | см. обработчик | `apps/web/src/app/api/analytics/transactions-summary/route.ts` | analytics | — | — | NOT RUN | BLOCKED |
| API-017 | approvals | POST /api/approvals/[id]/decide | /api/approvals/[id]/decide | см. обработчик | `apps/web/src/app/api/approvals/[id]/decide/route.ts` | approvals | — | — | NOT RUN | BLOCKED |
| API-018 | approvals | GET /api/approvals/[id] | /api/approvals/[id] | procurement | `apps/web/src/app/api/approvals/[id]/route.ts` | approvals | — | — | NOT RUN | BLOCKED |
| API-019 | approvals | GET /api/approvals | /api/approvals | procurement | `apps/web/src/app/api/approvals/route.ts` | approvals | — | — | NOT RUN | BLOCKED |
| API-020 | approvals | POST /api/approvals | /api/approvals | procurement | `apps/web/src/app/api/approvals/route.ts` | approvals | — | — | NOT RUN | BLOCKED |
| API-021 | auth | POST /api/auth/login | /api/auth/login | см. обработчик | `apps/web/src/app/api/auth/login/route.ts` | auth | — | — | NOT RUN | BLOCKED |
| API-022 | auth | POST /api/auth/logout | /api/auth/logout | см. обработчик | `apps/web/src/app/api/auth/logout/route.ts` | auth | — | — | NOT RUN | BLOCKED |
| API-023 | auth | GET /api/auth/me | /api/auth/me | см. обработчик | `apps/web/src/app/api/auth/me/route.ts` | auth | — | — | NOT RUN | BLOCKED |
| API-024 | bom | GET /api/bom/[id]/items | /api/bom/[id]/items | см. обработчик | `apps/web/src/app/api/bom/[id]/items/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-025 | bom | POST /api/bom/[id]/items | /api/bom/[id]/items | см. обработчик | `apps/web/src/app/api/bom/[id]/items/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-026 | bom | POST /api/bom/[id]/lock | /api/bom/[id]/lock | см. обработчик | `apps/web/src/app/api/bom/[id]/lock/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-027 | bom | GET /api/bom/[id] | /api/bom/[id] | см. обработчик | `apps/web/src/app/api/bom/[id]/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-028 | bom | PATCH /api/bom/[id] | /api/bom/[id] | см. обработчик | `apps/web/src/app/api/bom/[id]/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-029 | bom | DELETE /api/bom/[id] | /api/bom/[id] | см. обработчик | `apps/web/src/app/api/bom/[id]/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-030 | bom | POST /api/bom/[id]/unlock | /api/bom/[id]/unlock | см. обработчик | `apps/web/src/app/api/bom/[id]/unlock/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-031 | bom | GET /api/bom/coverage-map | /api/bom/coverage-map | см. обработчик | `apps/web/src/app/api/bom/coverage-map/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-032 | bom | GET /api/bom/items/[id] | /api/bom/items/[id] | см. обработчик | `apps/web/src/app/api/bom/items/[id]/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-033 | bom | PATCH /api/bom/items/[id] | /api/bom/items/[id] | см. обработчик | `apps/web/src/app/api/bom/items/[id]/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-034 | bom | DELETE /api/bom/items/[id] | /api/bom/items/[id] | см. обработчик | `apps/web/src/app/api/bom/items/[id]/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-035 | bom | GET /api/bom | /api/bom | см. обработчик | `apps/web/src/app/api/bom/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-036 | bom | POST /api/bom | /api/bom | см. обработчик | `apps/web/src/app/api/bom/route.ts` | bom | — | — | NOT RUN | BLOCKED |
| API-037 | budgets | GET /api/budgets/[id] | /api/budgets/[id] | accounting, finance | `apps/web/src/app/api/budgets/[id]/route.ts` | budgets | — | — | NOT RUN | BLOCKED |
| API-038 | budgets | PATCH /api/budgets/[id] | /api/budgets/[id] | accounting, finance | `apps/web/src/app/api/budgets/[id]/route.ts` | budgets | — | — | NOT RUN | BLOCKED |
| API-039 | budgets | DELETE /api/budgets/[id] | /api/budgets/[id] | accounting, finance | `apps/web/src/app/api/budgets/[id]/route.ts` | budgets | — | — | NOT RUN | BLOCKED |
| API-040 | budgets | GET /api/budgets | /api/budgets | accounting, finance | `apps/web/src/app/api/budgets/route.ts` | budgets | — | — | NOT RUN | BLOCKED |
| API-041 | budgets | POST /api/budgets | /api/budgets | accounting, finance | `apps/web/src/app/api/budgets/route.ts` | budgets | — | — | NOT RUN | BLOCKED |
| API-042 | cashflow-payments | GET /api/cashflow-payments/[id] | /api/cashflow-payments/[id] | accounting, finance | `apps/web/src/app/api/cashflow-payments/[id]/route.ts` | cashflow-payments | — | — | NOT RUN | BLOCKED |
| API-043 | cashflow-payments | PATCH /api/cashflow-payments/[id] | /api/cashflow-payments/[id] | accounting, finance | `apps/web/src/app/api/cashflow-payments/[id]/route.ts` | cashflow-payments | — | — | NOT RUN | BLOCKED |
| API-044 | cashflow-payments | DELETE /api/cashflow-payments/[id] | /api/cashflow-payments/[id] | accounting, finance | `apps/web/src/app/api/cashflow-payments/[id]/route.ts` | cashflow-payments | — | — | NOT RUN | BLOCKED |
| API-045 | cashflow-payments | GET /api/cashflow-payments | /api/cashflow-payments | accounting, finance | `apps/web/src/app/api/cashflow-payments/route.ts` | cashflow-payments | — | — | NOT RUN | BLOCKED |
| API-046 | cashflow-payments | POST /api/cashflow-payments | /api/cashflow-payments | accounting, finance | `apps/web/src/app/api/cashflow-payments/route.ts` | cashflow-payments | — | — | NOT RUN | BLOCKED |
| API-047 | categories | GET /api/categories/[id] | /api/categories/[id] | finance | `apps/web/src/app/api/categories/[id]/route.ts` | categories | — | — | NOT RUN | BLOCKED |
| API-048 | categories | PATCH /api/categories/[id] | /api/categories/[id] | finance | `apps/web/src/app/api/categories/[id]/route.ts` | categories | — | — | NOT RUN | BLOCKED |
| API-049 | categories | DELETE /api/categories/[id] | /api/categories/[id] | finance | `apps/web/src/app/api/categories/[id]/route.ts` | categories | — | — | NOT RUN | BLOCKED |
| API-050 | categories | GET /api/categories | /api/categories | finance | `apps/web/src/app/api/categories/route.ts` | categories | — | — | NOT RUN | BLOCKED |
| API-051 | categories | POST /api/categories | /api/categories | finance | `apps/web/src/app/api/categories/route.ts` | categories | — | — | NOT RUN | BLOCKED |
| API-052 | change-orders | GET /api/change-orders/[id] | /api/change-orders/[id] | projects | `apps/web/src/app/api/change-orders/[id]/route.ts` | change-orders | — | — | NOT RUN | BLOCKED |
| API-053 | change-orders | PATCH /api/change-orders/[id] | /api/change-orders/[id] | projects | `apps/web/src/app/api/change-orders/[id]/route.ts` | change-orders | — | — | NOT RUN | BLOCKED |
| API-054 | change-orders | DELETE /api/change-orders/[id] | /api/change-orders/[id] | projects | `apps/web/src/app/api/change-orders/[id]/route.ts` | change-orders | — | — | NOT RUN | BLOCKED |
| API-055 | contacts | GET /api/contacts/[id]/interactions | /api/contacts/[id]/interactions | см. обработчик | `apps/web/src/app/api/contacts/[id]/interactions/route.ts` | contacts | — | — | NOT RUN | BLOCKED |
| API-056 | contacts | GET /api/contacts/[id] | /api/contacts/[id] | см. обработчик | `apps/web/src/app/api/contacts/[id]/route.ts` | contacts | — | — | NOT RUN | BLOCKED |
| API-057 | contacts | PUT /api/contacts/[id] | /api/contacts/[id] | см. обработчик | `apps/web/src/app/api/contacts/[id]/route.ts` | contacts | — | — | NOT RUN | BLOCKED |
| API-058 | contacts | DELETE /api/contacts/[id] | /api/contacts/[id] | см. обработчик | `apps/web/src/app/api/contacts/[id]/route.ts` | contacts | — | — | NOT RUN | BLOCKED |
| API-059 | contacts | GET /api/contacts | /api/contacts | crm | `apps/web/src/app/api/contacts/route.ts` | contacts | — | — | NOT RUN | BLOCKED |
| API-060 | contacts | POST /api/contacts | /api/contacts | crm | `apps/web/src/app/api/contacts/route.ts` | contacts | — | — | NOT RUN | BLOCKED |
| API-061 | contracts | GET /api/contracts/[id]/documents/package | /api/contracts/[id]/documents/package | см. обработчик | `apps/web/src/app/api/contracts/[id]/documents/package/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-062 | contracts | GET /api/contracts/[id]/documents/sale-contract | /api/contracts/[id]/documents/sale-contract | см. обработчик | `apps/web/src/app/api/contracts/[id]/documents/sale-contract/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-063 | contracts | GET /api/contracts/[id] | /api/contracts/[id] | см. обработчик | `apps/web/src/app/api/contracts/[id]/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-064 | contracts | PATCH /api/contracts/[id] | /api/contracts/[id] | см. обработчик | `apps/web/src/app/api/contracts/[id]/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-065 | contracts | DELETE /api/contracts/[id] | /api/contracts/[id] | см. обработчик | `apps/web/src/app/api/contracts/[id]/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-066 | contracts | GET /api/contracts/[id]/signers | /api/contracts/[id]/signers | см. обработчик | `apps/web/src/app/api/contracts/[id]/signers/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-067 | contracts | POST /api/contracts/[id]/signers | /api/contracts/[id]/signers | см. обработчик | `apps/web/src/app/api/contracts/[id]/signers/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-068 | contracts | GET /api/contracts/[id]/versions | /api/contracts/[id]/versions | см. обработчик | `apps/web/src/app/api/contracts/[id]/versions/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-069 | contracts | POST /api/contracts/[id]/versions | /api/contracts/[id]/versions | см. обработчик | `apps/web/src/app/api/contracts/[id]/versions/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-070 | contracts | GET /api/contracts | /api/contracts | см. обработчик | `apps/web/src/app/api/contracts/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-071 | contracts | POST /api/contracts | /api/contracts | см. обработчик | `apps/web/src/app/api/contracts/route.ts` | contracts | — | — | NOT RUN | BLOCKED |
| API-072 | counterparties | GET /api/counterparties/[id] | /api/counterparties/[id] | см. обработчик | `apps/web/src/app/api/counterparties/[id]/route.ts` | counterparties | — | — | NOT RUN | BLOCKED |
| API-073 | counterparties | PUT /api/counterparties/[id] | /api/counterparties/[id] | см. обработчик | `apps/web/src/app/api/counterparties/[id]/route.ts` | counterparties | — | — | NOT RUN | BLOCKED |
| API-074 | counterparties | DELETE /api/counterparties/[id] | /api/counterparties/[id] | см. обработчик | `apps/web/src/app/api/counterparties/[id]/route.ts` | counterparties | — | — | NOT RUN | BLOCKED |
| API-075 | counterparties | GET /api/counterparties | /api/counterparties | procurement | `apps/web/src/app/api/counterparties/route.ts` | counterparties | — | — | NOT RUN | BLOCKED |
| API-076 | counterparties | POST /api/counterparties | /api/counterparties | procurement | `apps/web/src/app/api/counterparties/route.ts` | counterparties | — | — | NOT RUN | BLOCKED |
| API-077 | deals | GET /api/deals/[id]/attachments/[attachmentId] | /api/deals/[id]/attachments/[attachmentId] | см. обработчик | `apps/web/src/app/api/deals/[id]/attachments/[attachmentId]/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-078 | deals | PATCH /api/deals/[id]/attachments/[attachmentId] | /api/deals/[id]/attachments/[attachmentId] | см. обработчик | `apps/web/src/app/api/deals/[id]/attachments/[attachmentId]/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-079 | deals | DELETE /api/deals/[id]/attachments/[attachmentId] | /api/deals/[id]/attachments/[attachmentId] | см. обработчик | `apps/web/src/app/api/deals/[id]/attachments/[attachmentId]/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-080 | deals | GET /api/deals/[id]/attachments | /api/deals/[id]/attachments | см. обработчик | `apps/web/src/app/api/deals/[id]/attachments/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-081 | deals | POST /api/deals/[id]/attachments | /api/deals/[id]/attachments | см. обработчик | `apps/web/src/app/api/deals/[id]/attachments/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-082 | deals | GET /api/deals/[id]/comments | /api/deals/[id]/comments | см. обработчик | `apps/web/src/app/api/deals/[id]/comments/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-083 | deals | POST /api/deals/[id]/comments | /api/deals/[id]/comments | см. обработчик | `apps/web/src/app/api/deals/[id]/comments/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-084 | deals | GET /api/deals/[id]/contacts | /api/deals/[id]/contacts | см. обработчик | `apps/web/src/app/api/deals/[id]/contacts/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-085 | deals | POST /api/deals/[id]/contacts | /api/deals/[id]/contacts | см. обработчик | `apps/web/src/app/api/deals/[id]/contacts/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-086 | deals | DELETE /api/deals/[id]/contacts | /api/deals/[id]/contacts | см. обработчик | `apps/web/src/app/api/deals/[id]/contacts/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-087 | deals | POST /api/deals/[id]/convert | /api/deals/[id]/convert | см. обработчик | `apps/web/src/app/api/deals/[id]/convert/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-088 | deals | POST /api/deals/[id]/convert-to-project | /api/deals/[id]/convert-to-project | см. обработчик | `apps/web/src/app/api/deals/[id]/convert-to-project/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-089 | deals | POST /api/deals/[id]/create-project | /api/deals/[id]/create-project | см. обработчик | `apps/web/src/app/api/deals/[id]/create-project/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-090 | deals | POST /api/deals/[id]/move | /api/deals/[id]/move | см. обработчик | `apps/web/src/app/api/deals/[id]/move/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-091 | deals | GET /api/deals/[id]/offers | /api/deals/[id]/offers | см. обработчик | `apps/web/src/app/api/deals/[id]/offers/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-092 | deals | POST /api/deals/[id]/offers | /api/deals/[id]/offers | см. обработчик | `apps/web/src/app/api/deals/[id]/offers/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-093 | deals | GET /api/deals/[id] | /api/deals/[id] | см. обработчик | `apps/web/src/app/api/deals/[id]/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-094 | deals | PATCH /api/deals/[id] | /api/deals/[id] | см. обработчик | `apps/web/src/app/api/deals/[id]/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-095 | deals | DELETE /api/deals/[id] | /api/deals/[id] | см. обработчик | `apps/web/src/app/api/deals/[id]/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-096 | deals | POST /api/deals/[id]/workflow | /api/deals/[id]/workflow | crm | `apps/web/src/app/api/deals/[id]/workflow/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-097 | deals | GET /api/deals | /api/deals | см. обработчик | `apps/web/src/app/api/deals/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-098 | deals | POST /api/deals | /api/deals | см. обработчик | `apps/web/src/app/api/deals/route.ts` | deals | — | — | NOT RUN | BLOCKED |
| API-099 | deliveries | GET /api/deliveries/[id] | /api/deliveries/[id] | см. обработчик | `apps/web/src/app/api/deliveries/[id]/route.ts` | deliveries | — | — | NOT RUN | BLOCKED |
| API-100 | deliveries | PATCH /api/deliveries/[id] | /api/deliveries/[id] | см. обработчик | `apps/web/src/app/api/deliveries/[id]/route.ts` | deliveries | — | — | NOT RUN | BLOCKED |
| API-101 | deliveries | PATCH /api/deliveries/[id]/status | /api/deliveries/[id]/status | см. обработчик | `apps/web/src/app/api/deliveries/[id]/status/route.ts` | deliveries | — | — | NOT RUN | BLOCKED |
| API-102 | deliveries | GET /api/deliveries | /api/deliveries | см. обработчик | `apps/web/src/app/api/deliveries/route.ts` | deliveries | — | — | NOT RUN | BLOCKED |
| API-103 | deliveries | POST /api/deliveries | /api/deliveries | см. обработчик | `apps/web/src/app/api/deliveries/route.ts` | deliveries | — | — | NOT RUN | BLOCKED |
| API-104 | designer-bonuses | PATCH /api/designer-bonuses/[id]/mark-paid | /api/designer-bonuses/[id]/mark-paid | см. обработчик | `apps/web/src/app/api/designer-bonuses/[id]/mark-paid/route.ts` | designer-bonuses | — | — | NOT RUN | BLOCKED |
| API-105 | files | GET /api/files/[id] | /api/files/[id] | см. обработчик | `apps/web/src/app/api/files/[id]/route.ts` | files | — | — | NOT RUN | BLOCKED |
| API-106 | files | DELETE /api/files/[id] | /api/files/[id] | см. обработчик | `apps/web/src/app/api/files/[id]/route.ts` | files | — | — | NOT RUN | BLOCKED |
| API-107 | files | GET /api/files/download | /api/files/download | см. обработчик | `apps/web/src/app/api/files/download/route.ts` | files | — | — | NOT RUN | BLOCKED |
| API-108 | files | POST /api/files | /api/files | см. обработчик | `apps/web/src/app/api/files/route.ts` | files | — | — | NOT RUN | BLOCKED |
| API-109 | files | GET /api/files | /api/files | см. обработчик | `apps/web/src/app/api/files/route.ts` | files | — | — | NOT RUN | BLOCKED |
| API-110 | finance | POST /api/finance/bank-transactions/[id]/confirm | /api/finance/bank-transactions/[id]/confirm | finance | `apps/web/src/app/api/finance/bank-transactions/[id]/confirm/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-111 | finance | GET /api/finance/debts | /api/finance/debts | finance | `apps/web/src/app/api/finance/debts/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-112 | finance | GET /api/finance/designer-debt | /api/finance/designer-debt | finance | `apps/web/src/app/api/finance/designer-debt/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-113 | finance | POST /api/finance/statements/[id]/match | /api/finance/statements/[id]/match | finance | `apps/web/src/app/api/finance/statements/[id]/match/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-114 | finance | GET /api/finance/statements/[id] | /api/finance/statements/[id] | finance | `apps/web/src/app/api/finance/statements/[id]/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-115 | finance | DELETE /api/finance/statements/[id] | /api/finance/statements/[id] | finance | `apps/web/src/app/api/finance/statements/[id]/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-116 | finance | POST /api/finance/statements/import | /api/finance/statements/import | finance | `apps/web/src/app/api/finance/statements/import/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-117 | finance | GET /api/finance/statements | /api/finance/statements | finance | `apps/web/src/app/api/finance/statements/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-118 | finance | GET /api/finance/summary | /api/finance/summary | finance | `apps/web/src/app/api/finance/summary/route.ts` | finance | — | — | NOT RUN | BLOCKED |
| API-119 | health | GET /api/health | /api/health | см. обработчик | `apps/web/src/app/api/health/route.ts` | health | — | — | NOT RUN | BLOCKED |
| API-120 | installations | GET /api/installations/[id] | /api/installations/[id] | см. обработчик | `apps/web/src/app/api/installations/[id]/route.ts` | installations | — | — | NOT RUN | BLOCKED |
| API-121 | installations | PATCH /api/installations/[id] | /api/installations/[id] | см. обработчик | `apps/web/src/app/api/installations/[id]/route.ts` | installations | — | — | NOT RUN | BLOCKED |
| API-122 | installations | DELETE /api/installations/[id] | /api/installations/[id] | см. обработчик | `apps/web/src/app/api/installations/[id]/route.ts` | installations | — | — | NOT RUN | BLOCKED |
| API-123 | installations | PATCH /api/installations/[id]/status | /api/installations/[id]/status | projects | `apps/web/src/app/api/installations/[id]/status/route.ts` | installations | — | — | NOT RUN | BLOCKED |
| API-124 | integrations | GET /api/integrations/google/callback | /api/integrations/google/callback | см. обработчик | `apps/web/src/app/api/integrations/google/callback/route.ts` | integrations | — | — | NOT RUN | BLOCKED |
| API-125 | integrations | GET /api/integrations/google/connect | /api/integrations/google/connect | см. обработчик | `apps/web/src/app/api/integrations/google/connect/route.ts` | integrations | — | — | NOT RUN | BLOCKED |
| API-126 | integrations | GET /api/integrations/google | /api/integrations/google | см. обработчик | `apps/web/src/app/api/integrations/google/route.ts` | integrations | — | — | NOT RUN | BLOCKED |
| API-127 | integrations | POST /api/integrations/google | /api/integrations/google | см. обработчик | `apps/web/src/app/api/integrations/google/route.ts` | integrations | — | — | NOT RUN | BLOCKED |
| API-128 | integrations | DELETE /api/integrations/google | /api/integrations/google | см. обработчик | `apps/web/src/app/api/integrations/google/route.ts` | integrations | — | — | NOT RUN | BLOCKED |
| API-129 | interactions | GET /api/interactions/[id] | /api/interactions/[id] | см. обработчик | `apps/web/src/app/api/interactions/[id]/route.ts` | interactions | — | — | NOT RUN | BLOCKED |
| API-130 | interactions | PUT /api/interactions/[id] | /api/interactions/[id] | см. обработчик | `apps/web/src/app/api/interactions/[id]/route.ts` | interactions | — | — | NOT RUN | BLOCKED |
| API-131 | interactions | DELETE /api/interactions/[id] | /api/interactions/[id] | см. обработчик | `apps/web/src/app/api/interactions/[id]/route.ts` | interactions | — | — | NOT RUN | BLOCKED |
| API-132 | interactions | GET /api/interactions | /api/interactions | см. обработчик | `apps/web/src/app/api/interactions/route.ts` | interactions | — | — | NOT RUN | BLOCKED |
| API-133 | interactions | POST /api/interactions | /api/interactions | см. обработчик | `apps/web/src/app/api/interactions/route.ts` | interactions | — | — | NOT RUN | BLOCKED |
| API-134 | invoices | POST /api/invoices/[id]/approve | /api/invoices/[id]/approve | см. обработчик | `apps/web/src/app/api/invoices/[id]/approve/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-135 | invoices | GET /api/invoices/[id]/items | /api/invoices/[id]/items | procurement | `apps/web/src/app/api/invoices/[id]/items/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-136 | invoices | POST /api/invoices/[id]/items | /api/invoices/[id]/items | procurement | `apps/web/src/app/api/invoices/[id]/items/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-137 | invoices | POST /api/invoices/[id]/pay | /api/invoices/[id]/pay | finance | `apps/web/src/app/api/invoices/[id]/pay/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-138 | invoices | POST /api/invoices/[id]/recompute | /api/invoices/[id]/recompute | procurement | `apps/web/src/app/api/invoices/[id]/recompute/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-139 | invoices | POST /api/invoices/[id]/reopen | /api/invoices/[id]/reopen | см. обработчик | `apps/web/src/app/api/invoices/[id]/reopen/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-140 | invoices | GET /api/invoices/[id] | /api/invoices/[id] | procurement | `apps/web/src/app/api/invoices/[id]/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-141 | invoices | PATCH /api/invoices/[id] | /api/invoices/[id] | procurement | `apps/web/src/app/api/invoices/[id]/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-142 | invoices | DELETE /api/invoices/[id] | /api/invoices/[id] | procurement | `apps/web/src/app/api/invoices/[id]/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-143 | invoices | PATCH /api/invoices/[id]/status | /api/invoices/[id]/status | procurement | `apps/web/src/app/api/invoices/[id]/status/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-144 | invoices | POST /api/invoices/items/[id]/match | /api/invoices/items/[id]/match | procurement | `apps/web/src/app/api/invoices/items/[id]/match/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-145 | invoices | PATCH /api/invoices/items/[id] | /api/invoices/items/[id] | procurement | `apps/web/src/app/api/invoices/items/[id]/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-146 | invoices | DELETE /api/invoices/items/[id] | /api/invoices/items/[id] | procurement | `apps/web/src/app/api/invoices/items/[id]/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-147 | invoices | POST /api/invoices/items/[id]/unmatch | /api/invoices/items/[id]/unmatch | procurement | `apps/web/src/app/api/invoices/items/[id]/unmatch/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-148 | invoices | GET /api/invoices | /api/invoices | procurement | `apps/web/src/app/api/invoices/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-149 | invoices | POST /api/invoices | /api/invoices | procurement | `apps/web/src/app/api/invoices/route.ts` | invoices | — | — | NOT RUN | BLOCKED |
| API-150 | lead-sources | GET /api/lead-sources | /api/lead-sources | см. обработчик | `apps/web/src/app/api/lead-sources/route.ts` | lead-sources | — | — | NOT RUN | BLOCKED |
| API-151 | notifications | PATCH /api/notifications/[id] | /api/notifications/[id] | см. обработчик | `apps/web/src/app/api/notifications/[id]/route.ts` | notifications | — | — | NOT RUN | BLOCKED |
| API-152 | notifications | DELETE /api/notifications/[id] | /api/notifications/[id] | см. обработчик | `apps/web/src/app/api/notifications/[id]/route.ts` | notifications | — | — | NOT RUN | BLOCKED |
| API-153 | notifications | GET /api/notifications | /api/notifications | см. обработчик | `apps/web/src/app/api/notifications/route.ts` | notifications | — | — | NOT RUN | BLOCKED |
| API-154 | notifications | POST /api/notifications | /api/notifications | см. обработчик | `apps/web/src/app/api/notifications/route.ts` | notifications | — | — | NOT RUN | BLOCKED |
| API-155 | offers | GET /api/offers/[id] | /api/offers/[id] | см. обработчик | `apps/web/src/app/api/offers/[id]/route.ts` | offers | — | — | NOT RUN | BLOCKED |
| API-156 | offers | PATCH /api/offers/[id] | /api/offers/[id] | см. обработчик | `apps/web/src/app/api/offers/[id]/route.ts` | offers | — | — | NOT RUN | BLOCKED |
| API-157 | offers | DELETE /api/offers/[id] | /api/offers/[id] | см. обработчик | `apps/web/src/app/api/offers/[id]/route.ts` | offers | — | — | NOT RUN | BLOCKED |
| API-158 | org | DELETE /api/org/assignments/[id] | /api/org/assignments/[id] | см. обработчик | `apps/web/src/app/api/org/assignments/[id]/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-159 | org | POST /api/org/assignments | /api/org/assignments | см. обработчик | `apps/web/src/app/api/org/assignments/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-160 | org | PATCH /api/org/departments/[id] | /api/org/departments/[id] | см. обработчик | `apps/web/src/app/api/org/departments/[id]/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-161 | org | DELETE /api/org/departments/[id] | /api/org/departments/[id] | см. обработчик | `apps/web/src/app/api/org/departments/[id]/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-162 | org | GET /api/org/departments | /api/org/departments | см. обработчик | `apps/web/src/app/api/org/departments/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-163 | org | POST /api/org/departments | /api/org/departments | см. обработчик | `apps/web/src/app/api/org/departments/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-164 | org | PATCH /api/org/functions/[id] | /api/org/functions/[id] | см. обработчик | `apps/web/src/app/api/org/functions/[id]/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-165 | org | DELETE /api/org/functions/[id] | /api/org/functions/[id] | см. обработчик | `apps/web/src/app/api/org/functions/[id]/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-166 | org | GET /api/org/functions | /api/org/functions | см. обработчик | `apps/web/src/app/api/org/functions/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-167 | org | POST /api/org/functions | /api/org/functions | см. обработчик | `apps/web/src/app/api/org/functions/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-168 | org | GET /api/org/tasks | /api/org/tasks | см. обработчик | `apps/web/src/app/api/org/tasks/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-169 | org | PATCH /api/org/templates/[id] | /api/org/templates/[id] | см. обработчик | `apps/web/src/app/api/org/templates/[id]/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-170 | org | DELETE /api/org/templates/[id] | /api/org/templates/[id] | см. обработчик | `apps/web/src/app/api/org/templates/[id]/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-171 | org | POST /api/org/templates/preview | /api/org/templates/preview | см. обработчик | `apps/web/src/app/api/org/templates/preview/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-172 | org | GET /api/org/templates | /api/org/templates | см. обработчик | `apps/web/src/app/api/org/templates/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-173 | org | POST /api/org/templates | /api/org/templates | см. обработчик | `apps/web/src/app/api/org/templates/route.ts` | org | — | — | NOT RUN | BLOCKED |
| API-174 | pipelines | GET /api/pipelines/[id] | /api/pipelines/[id] | см. обработчик | `apps/web/src/app/api/pipelines/[id]/route.ts` | pipelines | — | — | NOT RUN | BLOCKED |
| API-175 | pipelines | GET /api/pipelines | /api/pipelines | см. обработчик | `apps/web/src/app/api/pipelines/route.ts` | pipelines | — | — | NOT RUN | BLOCKED |
| API-176 | productions | GET /api/productions/[id]/mail | /api/productions/[id]/mail | projects | `apps/web/src/app/api/productions/[id]/mail/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-177 | productions | POST /api/productions/[id]/mail | /api/productions/[id]/mail | projects | `apps/web/src/app/api/productions/[id]/mail/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-178 | productions | GET /api/productions/[id] | /api/productions/[id] | см. обработчик | `apps/web/src/app/api/productions/[id]/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-179 | productions | PATCH /api/productions/[id] | /api/productions/[id] | см. обработчик | `apps/web/src/app/api/productions/[id]/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-180 | productions | DELETE /api/productions/[id] | /api/productions/[id] | см. обработчик | `apps/web/src/app/api/productions/[id]/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-181 | productions | GET /api/productions/[id]/stages | /api/productions/[id]/stages | см. обработчик | `apps/web/src/app/api/productions/[id]/stages/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-182 | productions | POST /api/productions/[id]/stages | /api/productions/[id]/stages | см. обработчик | `apps/web/src/app/api/productions/[id]/stages/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-183 | productions | GET /api/productions/mail/attachments/[id] | /api/productions/mail/attachments/[id] | см. обработчик | `apps/web/src/app/api/productions/mail/attachments/[id]/route.ts` | productions | — | — | NOT RUN | BLOCKED |
| API-184 | project-payments | POST /api/project-payments/[id]/record | /api/project-payments/[id]/record | см. обработчик | `apps/web/src/app/api/project-payments/[id]/record/route.ts` | project-payments | — | — | NOT RUN | BLOCKED |
| API-185 | project-payments | PATCH /api/project-payments/[id] | /api/project-payments/[id] | см. обработчик | `apps/web/src/app/api/project-payments/[id]/route.ts` | project-payments | — | — | NOT RUN | BLOCKED |
| API-186 | project-payments | DELETE /api/project-payments/[id] | /api/project-payments/[id] | см. обработчик | `apps/web/src/app/api/project-payments/[id]/route.ts` | project-payments | — | — | NOT RUN | BLOCKED |
| API-187 | projects | GET /api/projects/[id]/acceptance-act | /api/projects/[id]/acceptance-act | см. обработчик | `apps/web/src/app/api/projects/[id]/acceptance-act/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-188 | projects | POST /api/projects/[id]/acceptance-act | /api/projects/[id]/acceptance-act | см. обработчик | `apps/web/src/app/api/projects/[id]/acceptance-act/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-189 | projects | GET /api/projects/[id]/change-orders | /api/projects/[id]/change-orders | projects | `apps/web/src/app/api/projects/[id]/change-orders/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-190 | projects | POST /api/projects/[id]/change-orders | /api/projects/[id]/change-orders | projects | `apps/web/src/app/api/projects/[id]/change-orders/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-191 | projects | GET /api/projects/[id]/closure-readiness | /api/projects/[id]/closure-readiness | см. обработчик | `apps/web/src/app/api/projects/[id]/closure-readiness/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-192 | projects | POST /api/projects/[id]/complete | /api/projects/[id]/complete | см. обработчик | `apps/web/src/app/api/projects/[id]/complete/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-193 | projects | GET /api/projects/[id]/designer-bonus | /api/projects/[id]/designer-bonus | finance | `apps/web/src/app/api/projects/[id]/designer-bonus/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-194 | projects | PUT /api/projects/[id]/designer-bonus | /api/projects/[id]/designer-bonus | finance | `apps/web/src/app/api/projects/[id]/designer-bonus/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-195 | projects | GET /api/projects/[id]/finances | /api/projects/[id]/finances | см. обработчик | `apps/web/src/app/api/projects/[id]/finances/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-196 | projects | GET /api/projects/[id]/history | /api/projects/[id]/history | projects | `apps/web/src/app/api/projects/[id]/history/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-197 | projects | GET /api/projects/[id]/installations | /api/projects/[id]/installations | см. обработчик | `apps/web/src/app/api/projects/[id]/installations/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-198 | projects | POST /api/projects/[id]/installations | /api/projects/[id]/installations | см. обработчик | `apps/web/src/app/api/projects/[id]/installations/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-199 | projects | GET /api/projects/[id]/payments/coverage | /api/projects/[id]/payments/coverage | см. обработчик | `apps/web/src/app/api/projects/[id]/payments/coverage/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-200 | projects | GET /api/projects/[id]/payments | /api/projects/[id]/payments | см. обработчик | `apps/web/src/app/api/projects/[id]/payments/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-201 | projects | POST /api/projects/[id]/payments | /api/projects/[id]/payments | см. обработчик | `apps/web/src/app/api/projects/[id]/payments/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-202 | projects | GET /api/projects/[id]/productions | /api/projects/[id]/productions | projects | `apps/web/src/app/api/projects/[id]/productions/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-203 | projects | POST /api/projects/[id]/productions | /api/projects/[id]/productions | projects | `apps/web/src/app/api/projects/[id]/productions/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-204 | projects | GET /api/projects/[id] | /api/projects/[id] | см. обработчик | `apps/web/src/app/api/projects/[id]/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-205 | projects | PATCH /api/projects/[id] | /api/projects/[id] | см. обработчик | `apps/web/src/app/api/projects/[id]/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-206 | projects | DELETE /api/projects/[id] | /api/projects/[id] | см. обработчик | `apps/web/src/app/api/projects/[id]/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-207 | projects | PATCH /api/projects/[id]/stages/[stageId] | /api/projects/[id]/stages/[stageId] | см. обработчик | `apps/web/src/app/api/projects/[id]/stages/[stageId]/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-208 | projects | GET /api/projects | /api/projects | см. обработчик | `apps/web/src/app/api/projects/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-209 | projects | POST /api/projects | /api/projects | см. обработчик | `apps/web/src/app/api/projects/route.ts` | projects | — | — | NOT RUN | BLOCKED |
| API-210 | purchase-requests | POST /api/purchase-requests/[id]/generate-email | /api/purchase-requests/[id]/generate-email | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/generate-email/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-211 | purchase-requests | GET /api/purchase-requests/[id]/items | /api/purchase-requests/[id]/items | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/items/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-212 | purchase-requests | POST /api/purchase-requests/[id]/items | /api/purchase-requests/[id]/items | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/items/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-213 | purchase-requests | POST /api/purchase-requests/[id]/resend | /api/purchase-requests/[id]/resend | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/resend/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-214 | purchase-requests | GET /api/purchase-requests/[id] | /api/purchase-requests/[id] | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-215 | purchase-requests | PATCH /api/purchase-requests/[id] | /api/purchase-requests/[id] | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-216 | purchase-requests | DELETE /api/purchase-requests/[id] | /api/purchase-requests/[id] | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-217 | purchase-requests | POST /api/purchase-requests/[id]/send | /api/purchase-requests/[id]/send | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/send/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-218 | purchase-requests | PATCH /api/purchase-requests/[id]/status | /api/purchase-requests/[id]/status | см. обработчик | `apps/web/src/app/api/purchase-requests/[id]/status/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-219 | purchase-requests | GET /api/purchase-requests/group | /api/purchase-requests/group | см. обработчик | `apps/web/src/app/api/purchase-requests/group/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-220 | purchase-requests | PATCH /api/purchase-requests/items/[id]/receive | /api/purchase-requests/items/[id]/receive | см. обработчик | `apps/web/src/app/api/purchase-requests/items/[id]/receive/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-221 | purchase-requests | DELETE /api/purchase-requests/items/[id]/reservation | /api/purchase-requests/items/[id]/reservation | см. обработчик | `apps/web/src/app/api/purchase-requests/items/[id]/reservation/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-222 | purchase-requests | PATCH /api/purchase-requests/items/[id] | /api/purchase-requests/items/[id] | см. обработчик | `apps/web/src/app/api/purchase-requests/items/[id]/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-223 | purchase-requests | DELETE /api/purchase-requests/items/[id] | /api/purchase-requests/items/[id] | см. обработчик | `apps/web/src/app/api/purchase-requests/items/[id]/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-224 | purchase-requests | GET /api/purchase-requests | /api/purchase-requests | procurement | `apps/web/src/app/api/purchase-requests/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-225 | purchase-requests | POST /api/purchase-requests | /api/purchase-requests | procurement | `apps/web/src/app/api/purchase-requests/route.ts` | purchase-requests | — | — | NOT RUN | BLOCKED |
| API-226 | search | GET /api/search/entities | /api/search/entities | см. обработчик | `apps/web/src/app/api/search/entities/route.ts` | search | — | — | NOT RUN | BLOCKED |
| API-227 | search | GET /api/search | /api/search | см. обработчик | `apps/web/src/app/api/search/route.ts` | search | — | — | NOT RUN | BLOCKED |
| API-228 | settings | GET /api/settings/brand/image | /api/settings/brand/image | см. обработчик | `apps/web/src/app/api/settings/brand/image/route.ts` | settings | — | — | NOT RUN | BLOCKED |
| API-229 | settings | GET /api/settings/brand | /api/settings/brand | см. обработчик | `apps/web/src/app/api/settings/brand/route.ts` | settings | — | — | NOT RUN | BLOCKED |
| API-230 | settings | PUT /api/settings/brand | /api/settings/brand | см. обработчик | `apps/web/src/app/api/settings/brand/route.ts` | settings | — | — | NOT RUN | BLOCKED |
| API-231 | stages | GET /api/stages/[id] | /api/stages/[id] | см. обработчик | `apps/web/src/app/api/stages/[id]/route.ts` | stages | — | — | NOT RUN | BLOCKED |
| API-232 | stages | PATCH /api/stages/[id] | /api/stages/[id] | см. обработчик | `apps/web/src/app/api/stages/[id]/route.ts` | stages | — | — | NOT RUN | BLOCKED |
| API-233 | stages | DELETE /api/stages/[id] | /api/stages/[id] | см. обработчик | `apps/web/src/app/api/stages/[id]/route.ts` | stages | — | — | NOT RUN | BLOCKED |
| API-234 | tasks | POST /api/tasks/[id]/recreate | /api/tasks/[id]/recreate | tasks | `apps/web/src/app/api/tasks/[id]/recreate/route.ts` | tasks | — | — | NOT RUN | BLOCKED |
| API-235 | tasks | POST /api/tasks/[id]/reschedule | /api/tasks/[id]/reschedule | tasks | `apps/web/src/app/api/tasks/[id]/reschedule/route.ts` | tasks | — | — | NOT RUN | BLOCKED |
| API-236 | tasks | PATCH /api/tasks/[id] | /api/tasks/[id] | tasks | `apps/web/src/app/api/tasks/[id]/route.ts` | tasks | — | — | NOT RUN | BLOCKED |
| API-237 | tasks | DELETE /api/tasks/[id] | /api/tasks/[id] | tasks | `apps/web/src/app/api/tasks/[id]/route.ts` | tasks | — | — | NOT RUN | BLOCKED |
| API-238 | tasks | POST /api/tasks/conflicts | /api/tasks/conflicts | tasks | `apps/web/src/app/api/tasks/conflicts/route.ts` | tasks | — | — | NOT RUN | BLOCKED |
| API-239 | tasks | GET /api/tasks | /api/tasks | tasks | `apps/web/src/app/api/tasks/route.ts` | tasks | — | — | NOT RUN | BLOCKED |
| API-240 | tasks | POST /api/tasks | /api/tasks | tasks | `apps/web/src/app/api/tasks/route.ts` | tasks | — | — | NOT RUN | BLOCKED |
| API-241 | transactions | GET /api/transactions/[id] | /api/transactions/[id] | finance | `apps/web/src/app/api/transactions/[id]/route.ts` | transactions | — | — | NOT RUN | BLOCKED |
| API-242 | transactions | PATCH /api/transactions/[id] | /api/transactions/[id] | finance | `apps/web/src/app/api/transactions/[id]/route.ts` | transactions | — | — | NOT RUN | BLOCKED |
| API-243 | transactions | DELETE /api/transactions/[id] | /api/transactions/[id] | finance | `apps/web/src/app/api/transactions/[id]/route.ts` | transactions | — | — | NOT RUN | BLOCKED |
| API-244 | transactions | GET /api/transactions | /api/transactions | finance | `apps/web/src/app/api/transactions/route.ts` | transactions | — | — | NOT RUN | BLOCKED |
| API-245 | transactions | POST /api/transactions | /api/transactions | finance | `apps/web/src/app/api/transactions/route.ts` | transactions | — | — | NOT RUN | BLOCKED |
| API-246 | users | PATCH /api/users/[id] | /api/users/[id] | см. обработчик | `apps/web/src/app/api/users/[id]/route.ts` | users | — | — | NOT RUN | BLOCKED |
| API-247 | users | DELETE /api/users/[id] | /api/users/[id] | см. обработчик | `apps/web/src/app/api/users/[id]/route.ts` | users | — | — | NOT RUN | BLOCKED |
| API-248 | users | GET /api/users/list | /api/users/list | см. обработчик | `apps/web/src/app/api/users/list/route.ts` | users | — | — | NOT RUN | BLOCKED |
| API-249 | users | GET /api/users | /api/users | см. обработчик | `apps/web/src/app/api/users/route.ts` | users | — | — | NOT RUN | BLOCKED |
| API-250 | users | POST /api/users | /api/users | см. обработчик | `apps/web/src/app/api/users/route.ts` | users | — | — | NOT RUN | BLOCKED |
| API-251 | warehouse | GET /api/warehouse/[id] | /api/warehouse/[id] | procurement | `apps/web/src/app/api/warehouse/[id]/route.ts` | warehouse | — | — | NOT RUN | BLOCKED |
| API-252 | warehouse | PATCH /api/warehouse/[id] | /api/warehouse/[id] | procurement | `apps/web/src/app/api/warehouse/[id]/route.ts` | warehouse | — | — | NOT RUN | BLOCKED |
| API-253 | warehouse | DELETE /api/warehouse/[id] | /api/warehouse/[id] | procurement | `apps/web/src/app/api/warehouse/[id]/route.ts` | warehouse | — | — | NOT RUN | BLOCKED |
| API-254 | warehouse | POST /api/warehouse/[id]/transactions | /api/warehouse/[id]/transactions | procurement | `apps/web/src/app/api/warehouse/[id]/transactions/route.ts` | warehouse | — | — | NOT RUN | BLOCKED |
| API-255 | warehouse | GET /api/warehouse | /api/warehouse | procurement | `apps/web/src/app/api/warehouse/route.ts` | warehouse | — | — | NOT RUN | BLOCKED |
| API-256 | warehouse | POST /api/warehouse | /api/warehouse | procurement | `apps/web/src/app/api/warehouse/route.ts` | warehouse | — | — | NOT RUN | BLOCKED |
| API-257 | webhooks | PATCH /api/webhooks/[id] | /api/webhooks/[id] | см. обработчик | `apps/web/src/app/api/webhooks/[id]/route.ts` | webhooks | — | — | NOT RUN | BLOCKED |
| API-258 | webhooks | DELETE /api/webhooks/[id] | /api/webhooks/[id] | см. обработчик | `apps/web/src/app/api/webhooks/[id]/route.ts` | webhooks | — | — | NOT RUN | BLOCKED |
| API-259 | webhooks | GET /api/webhooks | /api/webhooks | settings | `apps/web/src/app/api/webhooks/route.ts` | webhooks | — | — | NOT RUN | BLOCKED |
| API-260 | webhooks | POST /api/webhooks | /api/webhooks | settings | `apps/web/src/app/api/webhooks/route.ts` | webhooks | — | — | NOT RUN | BLOCKED |

## Точки действия на страницах

| Страница | Строка | Ссылка на выражение в коде |
|---|---:|---|
| UI-001 | 74 | `<Button variant="outline" onClick={fetchArticles}>` |
| UI-002 | 100 | `<Button variant="outline" onClick={fetchCashflow}>` |
| UI-003 | 86 | `<Button variant="outline" onClick={fetchAll}>` |
| UI-004 | 27 | `<form className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();void mutate('close',{period,note})}}>` |
| UI-004 | 37 | `{row.isClosed&&<Button variant="outline" size="sm" onClick={()=>{setSelected(row.id);setReason('')}} disabled={busy}>Переоткрыть</Button>}</div>` |
| UI-004 | 41 | `{selected===row.id&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void mutate(row.id+'/reopen',{reason})}}><label className="text-sm">Причина переоткрытия<Input ari` |
| UI-005 | 100 | `<Button variant="outline" onClick={fetchPlanFact}>` |
| UI-006 | 95 | `<Button variant="outline" onClick={fetchPnl}>` |
| UI-007 | 89 | `<Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error}</p><Button variant="outline" onClick={fetchFunnel}><RefreshCwIcon cla` |
| UI-008 | 63 | `if (error &#124;&#124; !data) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text` |
| UI-009 | 81 | `if (error) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{erro` |
| UI-010 | 48 | `if (error &#124;&#124; !data) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text` |
| UI-011 | 52 | `if (error &#124;&#124; !data) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text` |
| UI-012 | 181 | `<Button variant="outline" onClick={() => { setLoading(true); void loadStatus() }}>` |
| UI-012 | 289 | `<Button onClick={connect}>Подключить заново</Button>` |
| UI-012 | 291 | `<Button onClick={syncNow} disabled={busy !== null}>` |
| UI-012 | 300 | `<Button variant="outline" onClick={disconnect} disabled={busy !== null}>` |
| UI-012 | 312 | `<Button onClick={connect} disabled={!status.configured}>` |
| UI-013 | 292 | `<Button variant="outline" onClick={() => router.back()}>` |
| UI-013 | 318 | `<Button variant="ghost" size="icon" onClick={() => router.back()}>` |
| UI-013 | 341 | `onClick={handleGeneratePackage}` |
| UI-013 | 349 | `<Button onClick={() => setIsEditing(true)}>` |
| UI-013 | 355 | `<Button variant="destructive" onClick={handleDeleteContract} disabled={deleting}>` |
| UI-013 | 390 | `<Label htmlFor="title">Название</Label>` |
| UI-013 | 400 | `<Label htmlFor="amount">Сумма</Label>` |
| UI-013 | 410 | `<Label htmlFor="currency">Валюта</Label>` |
| UI-013 | 429 | `<Label htmlFor="startDate">Дата начала</Label>` |
| UI-013 | 439 | `<Label htmlFor="endDate">Дата окончания</Label>` |
| UI-013 | 450 | `<Label htmlFor="status">Статус</Label>` |
| UI-013 | 470 | `<Label htmlFor="notes">Примечания</Label>` |
| UI-013 | 480 | `<Button onClick={handleSave} disabled={saving}>` |
| UI-013 | 484 | `<Button variant="outline" onClick={handleCancel}>` |
| UI-013 | 584 | `<DialogTitle>Новая версия</DialogTitle>` |
| UI-013 | 591 | `<Label htmlFor="contentMd">Содержание (Markdown)</Label>` |
| UI-013 | 602 | `<Button variant="outline" onClick={() => setVersionModalOpen(false)}>` |
| UI-013 | 605 | `<Button onClick={handleAddVersion} disabled={versionSaving &#124;&#124; !versionForm.contentMd.trim()}>` |
| UI-013 | 665 | `<DialogTitle>Новый подписант</DialogTitle>` |
| UI-013 | 672 | `<Label htmlFor="signerName">Имя</Label>` |
| UI-013 | 681 | `<Label htmlFor="signerPosition">Должность (опционально)</Label>` |
| UI-013 | 691 | `<Button variant="outline" onClick={() => setSignerModalOpen(false)}>` |
| UI-013 | 694 | `<Button onClick={handleAddSigner} disabled={signerSaving &#124;&#124; !signerForm.name.trim()}>` |
| UI-014 | 222 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-014 | 252 | `onClick={handleBulkDelete}` |
| UI-014 | 323 | `onClick={() => handleDeleteContract(contract.id)}` |
| UI-015 | 138 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-015 | 193 | `<Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>` |
| UI-015 | 201 | `onClick={handleDelete}` |
| UI-015 | 283 | `<Button variant="outline" size="sm" onClick={() => setAddEmployeeOpen(true)}>` |
| UI-016 | 125 | `<Button onClick={() => { setEditingContact(null); setFormOpen(true) }}>` |
| UI-016 | 193 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-016 | 268 | `onClick={() => handleEdit(contact)}` |
| UI-016 | 277 | `onClick={() => handleDelete(contact)}` |
| UI-017 | 587 | `<Button aria-label="Назад" variant="ghost" size="icon" className="shrink-0 rounded-lg border bg-card" onClick={() => runGuarded(() => router.back())}>` |
| UI-017 | 605 | `<Button variant="destructive" size="sm" onClick={handleDeleteDeal} disabled={deleting}>` |
| UI-017 | 633 | `{workflowError && <Button variant="outline" size="sm" onClick={() => fetchTasks(deal.id)}>Повторить</Button>}` |
| UI-017 | 652 | `{canFinish && <div><Button variant="outline" size="sm" disabled={taskBusy} onClick={() => handleTaskDone(step.id)}>Отметить выполненной</Button></div>}` |
| UI-017 | 670 | `<Label htmlFor="title">Название</Label>` |
| UI-017 | 680 | `<Label htmlFor="amount">Сумма</Label>` |
| UI-017 | 690 | `<Label htmlFor="currency">Валюта</Label>` |
| UI-017 | 709 | `<Label htmlFor="expectedCloseDate">Ожидаемая дата закрытия</Label>` |
| UI-017 | 719 | `<Label htmlFor="objectAddress">Адрес объекта</Label>` |
| UI-017 | 729 | `<Label htmlFor="description">Описание</Label>` |
| UI-017 | 739 | `<Label htmlFor="source">Источник</Label>` |
| UI-017 | 759 | `<Label htmlFor="managerId">Ответственный менеджер</Label>` |
| UI-017 | 771 | `<Label htmlFor="lossReason">Причина проигрыша</Label>` |
| UI-017 | 863 | `onClick={guardHref(`/crm/contacts/${deal.contact.id}`)}` |
| UI-017 | 897 | `onClick={guardHref(`/contracts/${deal.contractId}`)}` |
| UI-017 | 915 | `onClick={guardHref(`/projects/${deal.projectId}`)}` |
| UI-017 | 958 | `<DialogTitle>Сделка проиграна</DialogTitle>` |
| UI-017 | 980 | `<Button variant="outline" onClick={() => setLossDialog(null)}>` |
| UI-017 | 983 | `<Button onClick={confirmLossMove} disabled={!lossReason}>` |
| UI-017 | 1003 | `<Button variant="outline" size="sm" onClick={() => setTaskDialogOpen(true)}>` |
| UI-017 | 1078 | `onClick={() => handleTaskDone(t.id)}` |
| UI-017 | 1117 | `<Button onClick={() => void handleSave()} disabled={saving}>` |
| UI-017 | 1121 | `<Button variant="outline" onClick={handleCancel} disabled={saving}>` |
| UI-017 | 1129 | `onClick={() => {` |
| UI-017 | 1143 | `onClick={() => runGuarded(() => router.push(`/projects/${deal.projectId}`))}` |
| UI-017 | 1151 | `onClick={() => runGuarded(() => void handleCreateProjectAndContract())}` |
| UI-017 | 1161 | `<Button variant="outline" onClick={() => setTaskDialogOpen(true)}>` |
| UI-017 | 1169 | `onClick={() => runGuarded(() => router.push(`/contracts/${deal.contractId}`))}` |
| UI-017 | 1177 | `onClick={() => runGuarded(() => void handleConvertToContract())}` |
| UI-017 | 1196 | `<DialogTitle>Несохранённые изменения</DialogTitle>` |
| UI-017 | 1202 | `<Button variant="outline" onClick={() => setUnsavedDialog({ open: false, next: null })} disabled={unsavedSaving}>` |
| UI-017 | 1205 | `<Button variant="outline" onClick={handleUnsavedDiscard} disabled={unsavedSaving}>` |
| UI-017 | 1208 | `<Button onClick={() => void handleUnsavedSave()} disabled={unsavedSaving}>` |
| UI-017 | 1236 | `<Label htmlFor="task-title">Название *</Label>` |
| UI-017 | 1246 | `<Label htmlFor="task-desc">Описание</Label>` |
| UI-017 | 1303 | `<Button variant="outline" onClick={() => setTaskDialogOpen(false)}>` |
| UI-017 | 1306 | `<Button onClick={handleCreateTask} disabled={taskSaving &#124;&#124; !newTask.title.trim()}>` |
| UI-018 | 218 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-018 | 247 | `<Button variant="outline" size="sm" onClick={saveView}>` |
| UI-018 | 266 | `<Button variant="ghost" size="icon" onClick={deleteView} title="Удалить представление">` |
| UI-018 | 305 | `<AlertDialogTitle>Сделка проиграна</AlertDialogTitle>` |
| UI-018 | 332 | `<Button onClick={confirmLossMove} disabled={!lossReason}>` |
| UI-019 | 157 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-019 | 219 | `<Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>` |
| UI-019 | 227 | `onClick={handleDelete}` |
| UI-020 | 164 | `{isAdmin && <Button onClick={() => setCreateOpen(true)}>Создать</Button>}` |
| UI-020 | 229 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-020 | 289 | `onClick={() => handleEdit(cat)}` |
| UI-020 | 298 | `onClick={() => handleDelete(cat)}` |
| UI-021 | 53 | `return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><p className="text-destructive">{error &#124;&#124; "Нет данных"}</p><Button variant="outline" classNam` |
| UI-022 | 92 | `<Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error &#124;&#124; "Не удалось загрузить"}</p><Button variant="outline" onCl` |
| UI-023 | 125 | `<Button onClick={openCreate}>Создать</Button>` |
| UI-023 | 150 | `{error && <Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error}</p><Button variant="outline" onClick={() => fetchPayments(s` |
| UI-023 | 172 | `<Button variant="ghost" size="icon" className="size-8" onClick={() => openEdit(p)}><PencilIcon className="size-4" /></Button>` |
| UI-023 | 173 | `<Button variant="ghost" size="icon" className="size-8 text-destructive" onClick={() => handleDelete(p)} disabled={deletingId === p.id}><Trash2Icon className="size-4" /></Button>` |
| UI-023 | 188 | `<DialogHeader><DialogTitle>{editingPayment ? "Редактировать платёж" : "Создать платёж"}</DialogTitle><DialogDescription>{editingPayment ? "Обновить данные платежа." : "Запланировать новый платёж."}</D` |
| UI-023 | 189 | `<form onSubmit={handleSubmit}>` |
| UI-023 | 204 | `<Button type="button" variant="outline" onClick={() => setFormOpen(false)} disabled={submitting}>Отмена</Button>` |
| UI-024 | 287 | `onClick={() => openDetail(s.id)}` |
| UI-024 | 316 | `<Button size="sm" onClick={handleMatch} disabled={matching &#124;&#124; detailLoading}>` |
| UI-024 | 357 | `<Button size="sm" variant="outline" onClick={() => {` |
| UI-024 | 381 | `<DialogTitle>Сопоставить платёж</DialogTitle>` |
| UI-024 | 388 | `<Label htmlFor="bank-confirm-project">Проект</Label>` |
| UI-024 | 399 | `<Label htmlFor="bank-confirm-target">{confirmFor?.direction === "outgoing" ? "Счёт поставщика" : "Этап оплаты клиента"}</Label>` |
| UI-024 | 412 | `<Button variant="outline" onClick={() => setConfirmFor(null)}>Отмена</Button>` |
| UI-024 | 413 | `<Button onClick={handleConfirm} disabled={confirming &#124;&#124; !confirmTarget}>` |
| UI-025 | 100 | `<Button variant="outline" onClick={fetchTransaction}>` |
| UI-025 | 151 | `<Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>` |
| UI-025 | 158 | `onClick={handleDelete}` |
| UI-026 | 125 | `{canWrite && <Button onClick={() => setCreateOpen(true)}>Создать</Button>}` |
| UI-026 | 203 | `<Button variant="outline" onClick={() => fetchTransactions(typeFilter, statusFilter)}>` |
| UI-026 | 258 | `<Button variant="ghost" size="icon" className="size-8" onClick={() => setEditingTx(tx)} title="Изменить">` |
| UI-026 | 263 | `onClick={() => handleDelete(tx)} disabled={deletingId === tx.id} title="Удалить"` |
| UI-027 | 61 | `<Button size="sm" onClick={() => window.print()}>` |
| UI-028 | 145 | `<Button variant="outline" onClick={fetchData}>` |
| UI-028 | 165 | `<Button variant="outline" onClick={fetchData}>` |
| UI-028 | 293 | `onClick={() => handleDone(t.id)}` |
| UI-029 | 218 | `onClick={() => setView("list")}` |
| UI-029 | 224 | `onClick={() => setView("chart")}` |
| UI-029 | 230 | `<Button variant="outline" onClick={fetchAll}>` |
| UI-029 | 233 | `<Button onClick={() => setCreateUserOpen(true)}>` |
| UI-029 | 250 | `<Label htmlFor="dept-name">Новый отдел</Label>` |
| UI-029 | 254 | `<Button onClick={handleAddDept} disabled={busy &#124;&#124; !newDeptName.trim()}>` |
| UI-029 | 280 | `<Button variant="outline" size="sm" onClick={() => { setInlineDeptId(inlineDeptId === dept.id ? null : dept.id); setInlineFnName("") }}>` |
| UI-029 | 283 | `<Button variant="ghost" size="sm" onClick={() => handleDeleteDept(dept.id, dept.name)}>` |
| UI-029 | 291 | `<Label htmlFor={`inline-fn-${dept.id}`}>Новая функция в отделе «{dept.name}»</Label>` |
| UI-029 | 296 | `<Button onClick={() => handleInlineAddFunction(dept.id)} disabled={busy &#124;&#124; !inlineFnName.trim()}>` |
| UI-029 | 315 | `<Button variant="outline" size="sm" onClick={() => {` |
| UI-029 | 321 | `<Button variant="ghost" size="sm" onClick={() => handleDeleteFunction(fn.id, fn.name)}>` |
| UI-029 | 336 | `onClick={() => handleUnassign(a)}` |
| UI-029 | 393 | `<Button onClick={handleAddFunction} disabled={busy &#124;&#124; !newFnDept &#124;&#124; !newFnName.trim()}>` |
| UI-029 | 405 | `<DialogTitle>Назначить на функцию «{assignDialog?.functionName}»</DialogTitle>` |
| UI-029 | 434 | `<Button onClick={handleAssign} disabled={busy &#124;&#124; !assignUserSel}>Назначить</Button>` |
| UI-029 | 443 | `<DialogTitle>Добавить сотрудника</DialogTitle>` |
| UI-029 | 447 | `<Label htmlFor="nu-email">Эл. почта</Label>` |
| UI-029 | 451 | `<Label htmlFor="nu-name">ФИО</Label>` |
| UI-029 | 455 | `<Label htmlFor="nu-pass">Пароль</Label>` |
| UI-029 | 472 | `<Button onClick={handleCreateUser} disabled={nuBusy}>` |
| UI-030 | 181 | `<Button variant="outline" onClick={fetchData}>` |
| UI-030 | 184 | `<Button onClick={openCreate}>` |
| UI-030 | 210 | `<h4 className="font-medium leading-snug cursor-pointer hover:underline" onClick={() => openEdit(t)}>` |
| UI-030 | 214 | `<Button variant="ghost" size="sm" onClick={() => handleToggleActive(t)} title={t.isActive ? "Остановить" : "Запустить"}>` |
| UI-030 | 217 | `<Button variant="ghost" size="sm" onClick={() => handleDelete(t)}>` |
| UI-030 | 255 | `<DialogTitle>{editId ? "Редактировать шаблон" : "Новый шаблон задачи"}</DialogTitle>` |
| UI-030 | 259 | `<Label htmlFor="t-title">Название *</Label>` |
| UI-030 | 265 | `<Label htmlFor="t-desc">Описание</Label>` |
| UI-030 | 305 | `<Label htmlFor="t-dtstart">Дата начала / срок (для разовой) *</Label>` |
| UI-030 | 347 | `<Button onClick={handleSave} disabled={busy &#124;&#124; !title.trim() &#124;&#124; !dtStart}>` |
| UI-031 | 84 | `<Button variant="outline" onClick={fetchApproval}>` |
| UI-031 | 160 | `<Label htmlFor="comment">Комментарий</Label>` |
| UI-031 | 169 | `<Button onClick={() => handleDecide("approved")} disabled={busy}>` |
| UI-031 | 172 | `<Button variant="outline" onClick={() => handleDecide("rejected")} disabled={busy}>` |
| UI-032 | 79 | `<Button onClick={() => setCreateOpen(true)}>Создать заявку</Button>` |
| UI-032 | 121 | `<Button variant="outline" onClick={() => fetchApprovals(statusFilter)}>` |
| UI-033 | 103 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-034 | 90 | `<Button onClick={() => setCreateOpen(true)}>Создать</Button>` |
| UI-034 | 142 | `<Button variant="outline" onClick={handleRetry}>` |
| UI-035 | 95 | `<Button variant="outline" onClick={fetchDelivery}>` |
| UI-035 | 126 | `<Field label="Поставщик" value={delivery.supplier?.name ?? delivery.supplierId} />` |
| UI-035 | 127 | `<Field label="Проект" value={delivery.project?.name ?? delivery.projectId} />` |
| UI-035 | 128 | `<Field label="Счёт" value={delivery.invoice?.invoiceNumber ?? delivery.invoiceId ?? "—"} />` |
| UI-035 | 129 | `<Field label="Перевозчик" value={delivery.carrier ?? "—"} />` |
| UI-035 | 130 | `<Field label="Трек-номер" value={delivery.trackingNumber ?? "—"} />` |
| UI-035 | 131 | `<Field label="Ожидаемая дата" value={fmt(delivery.estimatedDate)} />` |
| UI-035 | 132 | `<Field label="Фактическая дата" value={fmt(delivery.actualDate)} />` |
| UI-035 | 165 | `<Button onClick={handleStatus} disabled={busy &#124;&#124; !nextStatus}>` |
| UI-036 | 80 | `<Button onClick={() => setCreateOpen(true)}>Новая поставка</Button>` |
| UI-036 | 122 | `<Button variant="outline" onClick={() => fetchDeliveries(statusFilter)}>` |
| UI-037 | 182 | `<Button variant="outline" onClick={fetchAll}>` |
| UI-037 | 214 | `<Button variant="outline" size="sm" onClick={handleRecompute} disabled={busy &#124;&#124; status === "approved" &#124;&#124; !!invoice.paidAt}>` |
| UI-037 | 217 | `<Button size="sm" onClick={handleApprove} disabled={busy &#124;&#124; !canApprove}>` |
| UI-037 | 223 | `onClick={handlePay}` |
| UI-037 | 229 | `<Button variant="outline" size="sm" disabled={busy} onClick={() => setReopening(!reopening)}>Отозвать согласование</Button>` |
| UI-037 | 237 | `{invoice.paymentReadiness?.state==="missing"&&<Button size="sm" variant="outline" onClick={()=>setApprovalOpen(true)} disabled={busy}>Запросить согласование оплаты</Button>}` |
| UI-037 | 239 | `{!invoice.paidAt&&<Button variant="ghost" size="sm" onClick={fetchAll} disabled={busy}>Проверить согласование</Button>}` |
| UI-037 | 246 | `<Button size="sm" disabled={busy &#124;&#124; !reopenReason.trim()} onClick={handleReopen}>Подтвердить отзыв</Button>` |
| UI-037 | 247 | `<Button size="sm" variant="outline" onClick={() => setReopening(false)} disabled={busy}>Отмена</Button>` |
| UI-038 | 75 | `<Button onClick={() => setUploadOpen(true)}>Загрузить счёт</Button>` |
| UI-038 | 117 | `<Button variant="outline" onClick={() => fetchInvoices(statusFilter)}>` |
| UI-039 | 75 | `<Button variant="outline" onClick={fetchData}>` |
| UI-040 | 210 | `<Button variant="outline" onClick={fetchRequest}>` |
| UI-040 | 251 | `<Button variant="outline" size="sm" onClick={() => handleAction("generate")} disabled={busy}>` |
| UI-040 | 255 | `<Button size="sm" onClick={() => handleAction("send")} disabled={busy}>` |
| UI-040 | 260 | `<Button variant="outline" size="sm" onClick={() => handleAction("resend")} disabled={busy}>` |
| UI-040 | 318 | `<Button size="sm" onClick={handleSaveMatching} disabled={savingMatch}>` |
| UI-040 | 471 | `<Button variant="outline" size="sm" disabled={busy} onClick={()=>cancelReservation(it.id)}>Отменить резерв</Button>` |
| UI-040 | 476 | `onClick={() => handleReceiveItem(it.id)}` |
| UI-041 | 93 | `<Button onClick={() => setCreateOpen(true)}>Создать из спецификации</Button>` |
| UI-041 | 135 | `<Button variant="outline" onClick={() => fetchRequests(statusFilter)}>` |
| UI-042 | 100 | `<Button variant="outline" onClick={fetchItem}>` |
| UI-042 | 147 | `<Label htmlFor="warehouse-operation-type">Тип</Label>` |
| UI-042 | 162 | `<Label htmlFor="qty">Количество</Label>` |
| UI-042 | 166 | `<Label htmlFor="notes">Комментарий</Label>` |
| UI-042 | 169 | `<Button onClick={handleApply} disabled={busy}>` |
| UI-043 | 101 | `onClick={() => setLowStockOnly((v) => !v)}` |
| UI-043 | 120 | `<Button variant="outline" onClick={() => fetchItems(debouncedSearch, lowStockOnly)}>` |
| UI-044 | 380 | `<Button onClick={async () => {` |
| UI-044 | 434 | `<Button aria-label="Назад" variant="ghost" size="icon" className="shrink-0 rounded-lg border bg-card" onClick={() => router.back()}>` |
| UI-044 | 458 | `{canCompleteProject&&<Button onClick={() => setIsEditing(true)}>` |
| UI-044 | 464 | `<Button variant="destructive" onClick={handleDeleteProject} disabled={deleting}>` |
| UI-044 | 480 | `<AlertDialogTitle>Закрыть заказ?</AlertDialogTitle>` |
| UI-044 | 518 | `<Button variant="outline" size="sm" onClick={() => handleOpenCloseDialog(true)}>` |
| UI-044 | 527 | `<Button onClick={handleCompleteProject} disabled={completingProject &#124;&#124; readinessLoading &#124;&#124; !readiness?.ready}>` |
| UI-044 | 537 | `<Button onClick={handleSave} disabled={saving}>` |
| UI-044 | 541 | `<Button variant="outline" onClick={handleCancel}>` |
| UI-044 | 594 | `{canCompleteProject && project.kickoff.ready && <Button onClick={startOrder} disabled={saving}>Начать выполнение</Button>}` |
| UI-044 | 609 | `<Label htmlFor="name">Название</Label>` |
| UI-044 | 618 | `<Label htmlFor="externalNumber">Номер проекта</Label>` |
| UI-044 | 627 | `<Label htmlFor="managerId">Ответственный менеджер</Label>` |
| UI-044 | 639 | `<Label htmlFor="status">Статус</Label>` |
| UI-044 | 658 | `<Label htmlFor="currency">Валюта</Label>` |
| UI-044 | 678 | `<Label htmlFor="contractAmount">Сумма контракта</Label>` |
| UI-044 | 688 | `<Label htmlFor="marginTarget">Маржа (%)</Label>` |
| UI-044 | 701 | `<Label htmlFor="startDate">Дата начала</Label>` |
| UI-044 | 711 | `<Label htmlFor="endDate">Дата окончания</Label>` |
| UI-044 | 722 | `<Label htmlFor="description">Описание</Label>` |
| UI-044 | 966 | `<Label className="text-sm">Технические спецификации</Label>` |
| UI-044 | 998 | `onClick={() => handlePreviewSpec(specFile.id, specFile.fileName)}` |
| UI-045 | 239 | `<form className="min-w-0 flex-1 space-y-1.5 sm:min-w-64" onSubmit={(event) => {` |
| UI-045 | 249 | `{search && <Button type="button" variant="ghost" onClick={() => { setSearchInput(""); setSearch("") }}>Сбросить</Button>}` |
| UI-045 | 330 | `onClick={handleBulkDelete}` |
| UI-045 | 405 | `onClick={() => handleDeleteProject(project.id)}` |
| UI-046 | 158 | `onClick={handleRemove}` |
| UI-048 | 237 | `<form onSubmit={create} className="space-y-3 bg-card border p-4 rounded-lg">` |
| UI-048 | 301 | `<button className="hover:text-destructive" title="Снять" onClick={() => handleUnassign(a.assignmentId)}>×</button>` |
| UI-048 | 306 | `onClick={() => { setAssignFor(u); setAssignFnSel(""); setAssignRoleSel("responsible"); }}` |
| UI-048 | 326 | `<button className="text-xs underline" onClick={() => openEdit(u)}>` |
| UI-048 | 329 | `<button className="text-xs underline" onClick={() => patch(u.id, { isActive: !u.isActive })}>` |
| UI-048 | 334 | `onClick={() => {` |
| UI-048 | 341 | `<button className="text-xs underline text-destructive" onClick={() => remove(u.id, u.email)}>` |
| UI-048 | 353 | `<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55" onClick={() => setAssignFor(null)}>` |
| UI-048 | 354 | `<div className="w-[calc(100%-2rem)] max-w-md rounded-lg border bg-card p-5" onClick={(e) => e.stopPropagation()}>` |
| UI-048 | 386 | `<button className="rounded-md border px-3 py-2 text-sm" onClick={() => setAssignFor(null)}>Отмена</button>` |
| UI-048 | 387 | `<button className="rounded-md bg-primary text-primary-foreground px-3 py-2 text-sm font-medium" onClick={handleAssign} disabled={!assignFnSel}>` |
| UI-048 | 399 | `onClick={() => { if (!editBusy) { setEditFor(null); setEditErr(null); } }}` |
| UI-048 | 403 | `onClick={(e) => e.stopPropagation()}` |
| UI-048 | 404 | `onSubmit={(e) => { e.preventDefault(); saveEdit(); }}` |
| UI-048 | 472 | `onClick={() => { setEditFor(null); setEditErr(null); }}` |
| UI-049 | 72 | `<Button variant="outline" onClick={fetchAll}>` |
| UI-050 | 56 | `<Button variant="outline" onClick={fetchOverdue}>` |
| UI-051 | 249 | `<Button variant="outline" onClick={fetchTasks}>` |
| UI-051 | 269 | `<Button size="sm" onClick={openCreate}>` |
| UI-051 | 327 | `<Button variant="ghost" size="sm" disabled={busy &#124;&#124; formBusy} onClick={() => openEdit(t)}>` |
| UI-051 | 331 | `<Button variant="ghost" size="sm" disabled={busy} onClick={() => handleDone(t.id)}>` |
| UI-051 | 342 | `<Button variant="outline" size="sm" disabled={busy} onClick={() => handleReschedule(t.id)}>` |
| UI-051 | 345 | `<Button variant="ghost" size="sm" onClick={() => setRescheduleId(null)}>×</Button>` |
| UI-051 | 348 | `<Button variant="ghost" size="sm" disabled={busy} onClick={() => { setRescheduleId(t.id); setRescheduleReason("") }}>` |
| UI-051 | 352 | `<Button variant="ghost" size="sm" disabled={busy} onClick={() => handleRecreate(t.id)}>` |
| UI-051 | 385 | `<DialogTitle>{editing ? "Редактировать задачу" : "Новая задача"}</DialogTitle>` |
| UI-051 | 394 | `<Label htmlFor="my-task-title">Название *</Label>` |
| UI-051 | 404 | `<Label htmlFor="my-task-description">Описание</Label>` |
| UI-051 | 423 | `<Label htmlFor="my-task-priority">Приоритет</Label>` |
| UI-051 | 447 | `<Button variant="outline" onClick={() => setFormOpen(false)} disabled={formBusy}>` |
| UI-051 | 450 | `<Button onClick={handleSaveTask} disabled={formBusy &#124;&#124; !form.title.trim()}>` |
| UI-052 | 60 | `<form className="luxe-form" onSubmit={handleSubmit} aria-busy={loading}>` |
