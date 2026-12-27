# FIN-D.2A — baseline и as-is аудит перед реализацией

**Дата:** 2026-12-27. **Ветка:** `wip/fin-sec01-broker`. **Product baseline:** `98475fb820fbd2e42a0c1beee1dc9f54a31434ef` (origin совпадает). **Evidence baseline:** `f20cdfa9b226cac946534d60ab8fb3fd9e093388`. **Миграций:** 132. Owner подтвердил FIN-D.2; Vera: FIN-D.2A GO — приоритет №1. Main/merge/deploy/production HOLD.

## 1. Существующий функционал (проверено по коду)

| Область | Фактическое состояние | Вывод для D.2A |
|---|---|---|
| Prisma `ClaimCase` / `ClaimEvent` / `ClaimLine` / `ClaimFinancialEffect` | Моделей и таблиц нет. Поиск по `src` и `schema.prisma` не находит claims | Создаём новый операционный регистр с additive migration от132 |
| Prisma `Project.warrantyStartDate`, `warrantyEndDate`, `warrantyNotes` | Есть поля проекта (`schema.prisma:773-778`); проектная логика проставляет даты при закрытии (`src/lib/db/projects.ts:607`) | Используем окно гарантии для валидации WARRANTY-обращения, не дублируем поля |
| `ChangeOrder` | Есть модель/CRUD (`schema.prisma:1078`; `src/lib/db/change-orders.ts`; `/api/change-orders/[id]`), обычные update/delete, не связана с гарантией/рекламацией/финансами | Не используем как ClaimCase или основание проводки; не меняем |
| `FinanceCostClass` / `FinanceCostSourceType` | `CLAIM_MATERIAL`, `CLAIM_WORK`, `WARRANTY`, `CLAIM_COST` присутствуют в допустимых значениях (`src/lib/finance/recognition-input.ts:84-92`), но claim-процесса/ссылок на claim-line нет | В D.2A не создаём финансовых эффектов и не меняем существующие регистры; резервируем будущие срезы |
| `AcceptanceAct` | Модель с projectId/status/signedAt (`schema.prisma:824-849`), у проекта может быть несколько актов | ClaimCase может ссылаться на acceptanceActId; проверяем принадлежность проекту |
| Роли/RBAC | `RoleCode`: admin,director,manager_designer,technologist,supply,installer,accountant,storekeeper (`src/lib/auth/roles.ts:7-15`). `Project.managerId`, `ProjectMember` — существующие project-scope источники | Реализуем отдельную claim policy поверх свежего SessionUser/project membership; UI/раздел в меню не входит в D.2A |
| Auth/session | B.1/B.2 приняты: runtime session through identity guard; U0 advisory/U1 user locks helper `lockFreshActorForUpdate` (`src/lib/auth/fresh-actor.ts`) | Все claim-мутации: U0→U1 fresh actor, затем claim row/version; без F3/финансовых блокировок, т.к. финансовых эффектов нет |
| Существующие финансовые регистры | FinanceCost/CostEvent/RevenueRecognition/Inventory/Refund/Approval/PeriodClose и их guard'ы не менялись и остаются source-of-truth | D.2A их не касается; settlement/корректировки/компенсации/склад/ClaimSettlement — последующие срезы |

## 2. Границы D.2A

Включено: additive schema/table для `ClaimCase`, `ClaimEvent`, `ClaimLine`; enum operationStatus отдельно от settlementStatus; создание черновика с project/client context через Project.ContactId и optional signed/unsigned AcceptanceAct; назначение ответственного; рассмотрение (submit/approve/reject) с серверной свежей RBAC/SoD; история append-only; операции start/resolve/close/cancel по согласованному workflow; immutability DB triggers; repository/API; real PostgreSQL проверки.

Не включено: `ClaimFinancialEffect`, `ClaimSettlement`, финансовые корректировки/компенсации/складские движения, изменение существующих финансовых регистров, UI, approval-waiver (исключён V2 remediation).

## 3. Рабочие правила D.2A

- `operationStatus`: DRAFT → SUBMITTED → APPROVED/REJECTED → IN_PROGRESS → RESOLVED → CLOSED; CANCELLED только до исполнения. REJECTED/CANCELLED/CLOSED — read-only.
- `settlementStatus`: независимое поле. `NOT_REQUIRED` — только диагностическое обращение без ClaimLine; `PENDING` — есть строки/требуется будущий settlement. D.2A не переводит в SETTLED/PARTIAL/BLOCKED. DB CHECK запрещает `operationStatus=CLOSED` при settlementStatus не в {SETTLED,NOT_REQUIRED}; waiver отсутствует.
- Строки `ClaimLine` — план/требование, не финансовая проводка. D.2A принимает строки с amountKopecks>0 и описанием, но не исполняет и не создаёт эффектов. Закрытие claims с PENDING строками требуемого среза D.3 невозможно.
- Создание/правка черновика: активный проект; `Project.managerId`/активный `ProjectMember` или роли с viewAllProjects (admin/director/accountant и т.п.); для WARRANTY discoveredAt внутри warrantyStartDate..warrantyEndDate; acceptanceAct должен принадлежать проекту. Contact/Project остаются существующими связями.
- Review: approve/reject только admin/director, не создатель; reject требует причину. Assign — admin/director или создатель. Start/resolve — ответственный/admin/director. Close — admin/director только RESOLVED + settlementStatus NOT_REQUIRED/SETTLED. Cancel — создатель/admin/director до IN_PROGRESS, причина обязательна.
- Каждая мутация создаёт ClaimEvent (append-only) в той же транзакции; version увеличивается; при конкуренции один winner, остальные получают409 по version/status. Удаление ClaimCase/ClaimLine и UPDATE/DELETE/TRUNCATE ClaimEvent запрещены триггерами.
