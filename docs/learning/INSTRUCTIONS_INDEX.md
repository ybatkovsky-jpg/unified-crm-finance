# Индекс инструкций

Источник v1 — `apps/web/src/lib/learning/sales-draft.json`. Из приложения руководитель может импортировать его как черновик. Публикация — отдельное явное действие руководителя после проверки. Основные материалы хранятся в версии программы в БД.

| ID | Операция | Источник UI | Статус |
|---|---|---|---|
| INS-CRM-001 | Создание физлица | components/contacts/contact-form-modal.tsx | PARTIAL |
| INS-CRM-002 | Создание сделки | components/deals/create-deal-modal.tsx | PARTIAL |
| INS-CRM-003 | Создание КП | components/deals/deal-offers-section.tsx | PARTIAL |

Независимый методолог/аналитик сверил код, уточнения по поиску контакта, ролям, обязательности и ограничениям включены. Отсутствие браузерной проверки всей операции помечено в реестре покрытия.


| ID | Операция | Источник UI/API | Статус |
|---|---|---|---|
| INS-CRM-004 | Оформление договора из сделки | app/(app)/deals/[id]/page.tsx; lib/api/order-conversion.ts | PARTIAL |
| INS-CRM-005 | Проверка проекта | app/(app)/deals/[id]/page.tsx; lib/db/order-conversion.ts | PARTIAL |

V2: `apps/web/src/lib/learning/sales-draft-v2.json`, отдельная редакция; не опубликована.
