# E01 API inventory — snapshot c69ecba

Всего 149 файлов маршрутов в 39 группах. Это инвентаризация путей, а не утверждение, что каждый HTTP-метод прошёл проверку прав. Глобальный контроль сессии проверен CI 51. Объектная авторизация проверяется отдельно. Public exceptions: health, login, logout (без действующей сессии), статические ресурсы. Остальные API требуют действующую сессию.

Обозначения:
- A — группа затронута E01, есть целевые проверки; это не подтверждает каждый метод.
- B — частичная проверка, остаются методы/сценарии.
- C — инвентаризировано, требуется предметная проверка в E01 либо в соответствующем следующем этапе; не считать безопасным только по наличию глобального proxy.

| Группа | Маршрутов | Статус |
|---|---:|---|
| acceptance-acts | 2 | C |
| accounting | 3 | A |
| analytics | 7 | B |
| approvals | 3 | A |
| auth | 3 | A |
| bom | 7 | B |
| budgets | 2 | A |
| cashflow-payments | 2 | A |
| categories | 2 | A |
| change-orders | 1 | C |
| contacts | 3 | A |
| contracts | 6 | A |
| counterparties | 2 | B |
| deals | 10 | B |
| deliveries | 3 | C |
| designer-bonuses | 1 | A |
| files | 3 | A |
| finance | 8 | A |
| health | 1 | Public health |
| installations | 2 | C |
| interactions | 2 | A |
| invoices | 11 | A |
| lead-sources | 1 | C |
| notifications | 2 | C |
| offers | 1 | A |
| org | 10 | C |
| pipelines | 2 | C |
| productions | 4 | B |
| project-payments | 2 | A |
| projects | 14 | B |
| purchase-requests | 10 | C |
| search | 2 | A |
| settings | 2 | B |
| stages | 1 | C |
| tasks | 4 | C |
| transactions | 2 | A |
| users | 3 | B |
| warehouse | 3 | C |
| webhooks | 2 | C |

## Приоритеты незакрытых проверок
- P0: задачи (POST: привязка к чужому проекту/сделке/контакту; назначения), персональные данные в связанных User, проектные мутации и подмаршруты, настройки пользователей/последний активный директор.
- P0/P1: object scope change-order, acceptance-act, installation/delivery, purchase requests, warehouse, notifications, org, webhooks; проверить до допуска соответствующего контура к эксплуатации. Не переносить подтверждённый P0 без явного решения.
- E03: единая конвертация, блокировка гонок старых маршрутов, коммерческий жизненный цикл; текущие исправления запрещают доступ к чужим сделкам.
- E08: CSRF, реальное S3, нагрузка, 2FA/политика паролей, release gates, UI/UAT.

## Перечень путей
### acceptance-acts (2)
- `/api/acceptance-acts/[id]`
- `/api/acceptance-acts/[id]/sign`

### accounting (3)
- `/api/accounting/cashflow`
- `/api/accounting/plan-fact`
- `/api/accounting/pnl`

### analytics (7)
- `/api/analytics/budget-vs-actual`
- `/api/analytics/cashflow`
- `/api/analytics/funnel`
- `/api/analytics/margin`
- `/api/analytics/procurement-metrics`
- `/api/analytics/team-performance`
- `/api/analytics/transactions-summary`

### approvals (3)
- `/api/approvals/[id]/decide`
- `/api/approvals/[id]`
- `/api/approvals`

### auth (3)
- `/api/auth/login`
- `/api/auth/logout`
- `/api/auth/me`

### bom (7)
- `/api/bom/[id]/items`
- `/api/bom/[id]/lock`
- `/api/bom/[id]`
- `/api/bom/[id]/unlock`
- `/api/bom/coverage-map`
- `/api/bom/items/[id]`
- `/api/bom`

### budgets (2)
- `/api/budgets/[id]`
- `/api/budgets`

### cashflow-payments (2)
- `/api/cashflow-payments/[id]`
- `/api/cashflow-payments`

### categories (2)
- `/api/categories/[id]`
- `/api/categories`

### change-orders (1)
- `/api/change-orders/[id]`

### contacts (3)
- `/api/contacts/[id]/interactions`
- `/api/contacts/[id]`
- `/api/contacts`

### contracts (6)
- `/api/contracts/[id]/documents/package`
- `/api/contracts/[id]/documents/sale-contract`
- `/api/contracts/[id]`
- `/api/contracts/[id]/signers`
- `/api/contracts/[id]/versions`
- `/api/contracts`

### counterparties (2)
- `/api/counterparties/[id]`
- `/api/counterparties`

### deals (10)
- `/api/deals/[id]/comments`
- `/api/deals/[id]/contacts`
- `/api/deals/[id]/convert-to-project`
- `/api/deals/[id]/convert`
- `/api/deals/[id]/create-project`
- `/api/deals/[id]/move`
- `/api/deals/[id]/offers`
- `/api/deals/[id]`
- `/api/deals/[id]/workflow`
- `/api/deals`

### deliveries (3)
- `/api/deliveries/[id]`
- `/api/deliveries/[id]/status`
- `/api/deliveries`

### designer-bonuses (1)
- `/api/designer-bonuses/[id]/mark-paid`

### files (3)
- `/api/files/[id]`
- `/api/files/download`
- `/api/files`

### finance (8)
- `/api/finance/bank-transactions/[id]/confirm`
- `/api/finance/debts`
- `/api/finance/designer-debt`
- `/api/finance/statements/[id]/match`
- `/api/finance/statements/[id]`
- `/api/finance/statements/import`
- `/api/finance/statements`
- `/api/finance/summary`

### health (1)
- `/api/health`

### installations (2)
- `/api/installations/[id]`
- `/api/installations/[id]/status`

### interactions (2)
- `/api/interactions/[id]`
- `/api/interactions`

### invoices (11)
- `/api/invoices/[id]/approve`
- `/api/invoices/[id]/items`
- `/api/invoices/[id]/pay`
- `/api/invoices/[id]/recompute`
- `/api/invoices/[id]/reopen`
- `/api/invoices/[id]`
- `/api/invoices/[id]/status`
- `/api/invoices/items/[id]/match`
- `/api/invoices/items/[id]`
- `/api/invoices/items/[id]/unmatch`
- `/api/invoices`

### lead-sources (1)
- `/api/lead-sources`

### notifications (2)
- `/api/notifications/[id]`
- `/api/notifications`

### offers (1)
- `/api/offers/[id]`

### org (10)
- `/api/org/assignments/[id]`
- `/api/org/assignments`
- `/api/org/departments/[id]`
- `/api/org/departments`
- `/api/org/functions/[id]`
- `/api/org/functions`
- `/api/org/tasks`
- `/api/org/templates/[id]`
- `/api/org/templates/preview`
- `/api/org/templates`

### pipelines (2)
- `/api/pipelines/[id]`
- `/api/pipelines`

### productions (4)
- `/api/productions/[id]/mail`
- `/api/productions/[id]`
- `/api/productions/[id]/stages`
- `/api/productions/mail/attachments/[id]`

### project-payments (2)
- `/api/project-payments/[id]/record`
- `/api/project-payments/[id]`

### projects (14)
- `/api/projects/[id]/acceptance-act`
- `/api/projects/[id]/change-orders`
- `/api/projects/[id]/closure-readiness`
- `/api/projects/[id]/complete`
- `/api/projects/[id]/designer-bonus`
- `/api/projects/[id]/finances`
- `/api/projects/[id]/history`
- `/api/projects/[id]/installations`
- `/api/projects/[id]/payments/coverage`
- `/api/projects/[id]/payments`
- `/api/projects/[id]/productions`
- `/api/projects/[id]`
- `/api/projects/[id]/stages/[stageId]`
- `/api/projects`

### purchase-requests (10)
- `/api/purchase-requests/[id]/generate-email`
- `/api/purchase-requests/[id]/items`
- `/api/purchase-requests/[id]/resend`
- `/api/purchase-requests/[id]`
- `/api/purchase-requests/[id]/send`
- `/api/purchase-requests/[id]/status`
- `/api/purchase-requests/group`
- `/api/purchase-requests/items/[id]/receive`
- `/api/purchase-requests/items/[id]`
- `/api/purchase-requests`

### search (2)
- `/api/search/entities`
- `/api/search`

### settings (2)
- `/api/settings/brand/image`
- `/api/settings/brand`

### stages (1)
- `/api/stages/[id]`

### tasks (4)
- `/api/tasks/[id]/recreate`
- `/api/tasks/[id]/reschedule`
- `/api/tasks/[id]`
- `/api/tasks`

### transactions (2)
- `/api/transactions/[id]`
- `/api/transactions`

### users (3)
- `/api/users/[id]`
- `/api/users/list`
- `/api/users`

### warehouse (3)
- `/api/warehouse/[id]`
- `/api/warehouse/[id]/transactions`
- `/api/warehouse`

### webhooks (2)
- `/api/webhooks/[id]`
- `/api/webhooks`

Состояние: E01 не принят. CI 54/55 failure (старый interaction mock), CI 56/57 pending при составлении.