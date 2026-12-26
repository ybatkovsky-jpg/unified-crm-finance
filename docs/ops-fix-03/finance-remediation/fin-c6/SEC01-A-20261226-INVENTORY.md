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

Дополнение по pg_class/pg_proc/pg_trigger на локальном clone116. Восемь таблиц денежных операций и команд имеют владельца postgres, исключение ProjectPaymentReceivedJournal с crm_payment_received_guard. Все обнаруженные прикладные триггеры в этих восьми таблицах включены (tgenabled=O). Пять SECURITY DEFINER функций guard-owned (received_guard, received_commit_guard, received_prelock, refund_journal, journal_immutable) имеют закреплённый search_path pg_catalog, public, pg_temp; у runtime всё ещё эффективный EXECUTE на все пять. Шесть функций проверки cash document/reverse/immutable принадлежат postgres, работают SECURITY INVOKER и также открыты runtime для EXECUTE. Это фактическая граница существующих прав. При реализации V5 необходимо отдельно доказать запрет вызова внутренних функций и защиту новых RPC, а также допустимые непривилегированные права для SQL-триггеров. На этапе инвентаризации права не менялись.

Аудит доверия сессии: src/lib/auth/jwt.ts использует симметричный AUTH_SECRET для signSession и verifySession. login/route.ts создаёт RefreshToken с SHA-256 отпечатком JWT. resolveSession проверяет jti, sub, отпечаток, expiresAt/revokedAt, активность и текущие роли. logout и users/[id] обновляют revokedAt. При сохранении в runtime одновременно ключа подписи и прав создания/изменения RefreshToken приложение может изготовить подтверждённую сессию другого пользователя. Для SEC01-B/D необходимо вынести доверенную выдачу сессии либо независимое подтверждение происхождения в защищённый контур, запретить runtime подделывать поля идентичности/отпечатка и менять свои роли, сохранить законный отзыв сессии через ограниченный интерфейс. Проверка: синтетическая сессия с чужим sub, подписанная известным runtime ключом и попытка подменить запись RefreshToken, не должна получать execution grant. Это уточнение реализации FIX-07 и критериев уже принятой V5, не новая финансовая политика.
