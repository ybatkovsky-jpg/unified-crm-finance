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

## Дополнение: явный импорт v2 и регрессия

0549999: POST /api/learning action `sales-draft-v2`, только черновик, существующий leadership guard; кнопка v1 не изменена. 6f820c4: два теста состава и сохранения черновика; b27cbf0: четыре теста cooldown, исчерпания, роли и защиты задач; d0e8df4: 11 параметризованных проверок управляющих действий и импорта. Новые тесты NOT RUN; моки не доказывают конкурентную работу PostgreSQL. Браузер NOT RUN. NO-GO сохраняется.
