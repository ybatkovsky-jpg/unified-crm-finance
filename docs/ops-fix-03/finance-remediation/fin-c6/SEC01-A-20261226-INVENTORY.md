# SEC01-A — инвентаризация доступа на стенде

Дата 2026-12-26. Рабочая ревизия 37a26f03. Это предварительное обследование перед реализацией V5. Проверка PostgreSQL выполнена на отдельном локальном кластере с 116 миграциями.

| Путь | Записи и особенности |
|---|---|
| project-payments.ts recordPayment | Финансовая команда, поступление, денежный документ, переплата, этап оплаты, аудит, квалификация и очередь |
| finance/matching-engine.ts confirmMatch | Банковская сверка; с 37a26f03 входящие имеют собственную финансовую команду, документ и кредит, исходящие оплачивают счёт. Исторический повтор по старому ключу сохраняется |
| finance-credits.ts | Возвраты v1/v2, освобождение зачёта, прямое уменьшение этапа, подтверждение согласования, документы и финансовая команда |
| project-payments.ts create/createMany/update/delete и order-conversion.ts | Создание, планирование и удаление этапов. Нужны столбцовые ограничения и проверка существующего остатка |
| finance-credits.ts offset | Меняет покрытие и статус этапа; не увеличивает receivedAmount напрямую |

На свежей схеме роль crm_finance_runtime существует без LOGIN, без SUPERUSER, INHERIT включён. У неё нет табличного SELECT/INSERT/UPDATE/DELETE для ProjectPayment, Transaction, FinanceCashDocument, FinanceCredit, ProjectPaymentRefund, ProjectPaymentReceivedJournal. Для FinancialCommand есть SELECT и INSERT; права UPDATE/DELETE на всю таблицу отсутствуют (столбцовые права ещё проверяются). Административная роль PostgreSQL имеет SUPERUSER.

crm_payment_received_guard без LOGIN и INHERIT, имеет SELECT по перечисленным таблицам и SELECT/INSERT/UPDATE/DELETE на собственном журнале. Функции finance_project_payment_received_guard, finance_project_payment_received_commit_guard, finance_payment_received_journal_immutable выполняются с SECURITY DEFINER и эффективным EXECUTE для crm_finance_runtime. Это конкретная область для сокращения прав по V5.

Остаётся полный аудит ролей и эффективных столбцовых прав, триггеров и зависимостей SQL вне TypeScript, тест под runtime и защита пути подтверждения поступлений. Реализация V5 начинается после завершения технического контроля первого этапа.

Дополнительная фактическая проверка: UPDATE для crm_finance_runtime разрешён только на completedAt, resultId, resultJson, resultKind, status, updatedAt таблицы FinancialCommand. Проверенные ProjectPayment и FinanceCashDocument не имеют столбцовых UPDATE. Членства crm_payment_received_guard нет. В public разрешён USAGE, CREATE отсутствует.
