# Индекс инструкций

Источник v1 — `apps/web/src/lib/learning/sales-draft.json`. Из приложения руководитель может импортировать его как черновик. Публикация — отдельное явное действие руководителя после проверки. Основные материалы хранятся в версии программы в БД.

| ID | Операция | Источник UI | Статус |
|---|---|---|---|
| INS-CRM-001 | Создание физлица | components/contacts/contact-form-modal.tsx | PARTIAL |
| INS-CRM-002 | Создание сделки | components/deals/create-deal-modal.tsx | PARTIAL |
| INS-CRM-003 | Создание КП | components/deals/deal-offers-section.tsx | PARTIAL |

Независимый методолог/аналитик сверил код, уточнения по поиску контакта, ролям, обязательности и ограничениям включены. Браузерный сценарий на 3298c15 прошёл для v2 (INS-CRM-001–005): контакт → сделка → КП → договор и проект → тест. Статус PARTIAL — контент остаётся черновиком без утверждения владельцем.


| ID | Операция | Источник UI/API | Статус |
|---|---|---|---|
| INS-CRM-004 | Оформление договора из сделки | app/(app)/deals/[id]/page.tsx; lib/api/order-conversion.ts | PARTIAL |
| INS-CRM-005 | Проверка проекта | app/(app)/deals/[id]/page.tsx; lib/db/order-conversion.ts | PARTIAL |

V2: `apps/web/src/lib/learning/sales-draft-v2.json`, отдельная редакция; в рабочей среде не опубликована, в изолированном UAT проходит целиком.

## Дополнение: явный импорт v2 и регрессия

0549999: POST /api/learning action `sales-draft-v2`, только черновик, существующий leadership guard; кнопка v1 не изменена. 6f820c4: два теста состава и сохранения черновика; b27cbf0: четыре теста cooldown, исчерпания, роли и защиты задач; d0e8df4: 11 параметризованных проверок управляющих действий и импорта. Тесты проверены ведущим на 7318a19 (LMS 27/27, full 922/922); моки не доказывают конкурентную работу PostgreSQL. 2041398 восстановил рендер DealOffersSection в карточке сделки; cea3d8e добавил статический тест. На 3298c15 v2-браузерный UAT и CI LMS UAT — PASS. NO-GO сохраняется.

## LMS-06: материалы семи ролей

Пути страниц ниже относительно `apps/web/src/app/(app)/`, API относительно `apps/web/src/app/`, компоненты и lib относительно `apps/web/src/`.

| ID | Операция | Источник | Статус |
|---|---|---|---|
| INS-ADMIN-001 | Создание пользователя | settings/users/page.tsx; api/users/route.ts | Черновик |
| INS-ADMIN-002 | Управление доступом | settings/users/page.tsx; auth/roles.ts | Черновик |
| INS-DIRECTOR-001 | Контроль назначения обучения | components/learning/learning-center.tsx; api/learning/route.ts | Черновик |
| INS-DIRECTOR-002 | Контроль финансовых транзакций | finance/transactions/page.tsx; api/transactions/route.ts | Черновик |
| INS-TECHNOLOGIST-001 | Создание спецификации | components/procurement/bom-section.tsx; api/bom/route.ts | Черновик |
| INS-TECHNOLOGIST-002 | Редактирование и блокировка BOM | components/procurement/bom-section.tsx; api/bom/[id]/lock/route.ts | Черновик |
| INS-SUPPLY-001 | Запросы поставщикам | procurement/purchase-requests/page.tsx; api/purchase-requests/route.ts | Черновик |
| INS-SUPPLY-002 | Регистрация счёта поставщика | components/procurement/invoice-upload-dialog.tsx; api/invoices/route.ts | Черновик |
| INS-INSTALLER-001 | Просмотр доступных заказов | projects/page.tsx; api/projects/[id]/route.ts | Черновик |
| INS-INSTALLER-002 | Работа с личными задачами | tasks/page.tsx; lib/db/tasks.ts | Черновик |
| INS-ACCOUNTANT-001 | Проверка и регистрация транзакций | finance/transactions/page.tsx; api/transactions/route.ts | Черновик |
| INS-ACCOUNTANT-002 | Просмотр прибылей и убытков | accounting/pnl/page.tsx | Черновик |
| INS-STOREKEEPER-001 | Проверка складских остатков | procurement/warehouse/page.tsx | Черновик |
| INS-STOREKEEPER-002 | Складские операции | procurement/warehouse/[id]/page.tsx; api/warehouse/[id]/transactions/route.ts | Черновик |

Ограничения: installer — GET проекта ограничен managerId при одиночной роли, назначение монтажником не гарантирует доступ; supply — не canRecordFinance; storekeeper — нет раздела projects, запись BOM требует отдельного права; отдельное утверждение владельцем в LMS UI не подтверждено. Практика монтажа/акта, полная сверка складских и финансовых операций и регламенты требуют отдельной проверки. Новые программы не импортированы и не опубликованы.
