# FIN-C.5.5.5A remediation-2: C555A-R03A (protected journal owner) + C555A-R07A (F3 statement prelock) + DB13–DB20

**Статус:** SQL-фундамент migration116 исправлен по повторному ревью Веры (R03A, R07A); **сервисы C5.5.5B всё ещё НЕ изменялись**. Прошу повторное ревью SQL, матрицы привилегий защищённого журнала и DB13–DB20. После approval — C5.5.5B.

## SHA

| Что | SHA |
|---|---|
| Product SQL remediation-2 | `d9717d928bf46075b0667cbe7e00b90925bfd046` |
| Runtime HEAD (test-only сверх product) | `5453af12ac419bbfbcc26c2c5c8c0caad1ac26a7` |
| Предыдущий product remediation (R01–R07) | `6b4c60458fa0c30b46738991776da47911259d74` |
| Evidence предыдущего remediation | `ebadff1187feaba9e57b458a0b538209092f6bf0` |
| Миграции | 116 (110–115 не переписывались); следующая RELEASE — 117 (HOLD) |
| SQL | `apps/web/prisma/migrations/20261225070000_finance_client_refund_allocations/migration.sql` (копия `c555a-rem2-review/migration116.sql`) |
| Тесты | `fin-c55a-db-foundation-verify.ts` (DB01–DB20), `fin-c55-upgrade-115-116-verify.ts` (DB12) |

## C555A-R03A — защищённый владелец журнала (FIN-B.4 / SEC-102-02A pattern)

Введена роль `crm_payment_received_guard`: `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT` (создаётся в DO-блоке, если отсутствует). Runtime-роль `crm_finance_runtime` **не является её членом** (`pg_has_role(...,'MEMBER')=false`, `USAGE=false`, pg_auth_members membership=false).

Владение/привилегии (в конце migration116):
- `ALTER TABLE "ProjectPaymentReceivedJournal" OWNER TO crm_payment_received_guard;`
- `ALTER SEQUENCE "ProjectPaymentReceivedJournal_id_seq" OWNER TO crm_payment_received_guard;`
- Все триггерные функции записи/сверки журнала переведены владельцем на `crm_payment_received_guard`, `SECURITY DEFINER`, `SET search_path = pg_catalog, public, pg_temp`:
  `finance_project_payment_refund_journal()`, `finance_project_payment_received_guard()`, `finance_project_payment_received_commit_guard()`, `finance_payment_received_journal_immutable()`, плюс новый `finance_project_payment_received_prelock()` (R07A).
- `GRANT USAGE ON SCHEMA public TO crm_payment_received_guard; GRANT SELECT ON ALL TABLES IN SCHEMA public TO crm_payment_received_guard;` (как в принятом WIP-guard pattern); далее guard-владелец имеет SELECT/INSERT/UPDATE/DELETE на журнал (явно GRANT после REVOKE) — фактически владелец.
- `REVOKE ALL ON TABLE "ProjectPaymentReceivedJournal" FROM PUBLIC; REVOKE ALL ... FROM crm_finance_runtime; REVOKE ALL ... FROM crm_payment_received_guard; GRANT SELECT, INSERT, UPDATE, DELETE ... TO crm_payment_received_guard;`
- `REVOKE ALL ON SEQUENCE "ProjectPaymentReceivedJournal_id_seq" FROM PUBLIC; REVOKE ALL ... FROM crm_finance_runtime; GRANT USAGE, SELECT, UPDATE ... TO crm_payment_received_guard;`
- `REVOKE crm_payment_received_guard FROM crm_finance_runtime;` (членства нет).
- `DATABASE_URL` не переключался; SEC-102-02B (полный переход приложения на непривилегированную роль) остаётся открытым.

### Матрица привилегий защищённого журнала (проверено SQL на fresh116, DB16)

| Объект/привилегия | crm_finance_runtime | crm_payment_received_guard |
|---|---|---|
| роль: LOGIN / SUPERUSER / INHERIT / CREATEROLE / CREATEDB | (runtime как раньше) | false / false / false / false / false |
| членство runtime в guard | **false** | — |
| pg_has_role(runtime, guard, MEMBER/USAGE) | **false / false** | — |
| TABLE ProjectPaymentReceivedJournal: SELECT | **false** | true |
| TABLE: INSERT | **false** | true |
| TABLE: UPDATE | **false** | true |
| TABLE: DELETE | **false** | true |
| TABLE: TRUNCATE | **false** | (владелец/owner) |
| TABLE owner | — | **crm_payment_received_guard** |
| SEQUENCE ProjectPaymentReceivedJournal_id_seq: USAGE / SELECT / UPDATE | **false / false / false** | владелец |
| sequence owner | — | **crm_payment_received_guard** |
| function finance_project_payment_refund_journal (writer) owner / SECURITY DEFINER | — | **crm_payment_received_guard / true** |
| function finance_project_payment_received_guard owner / SECURITY DEFINER | — | **crm_payment_received_guard / true** |
| function finance_project_payment_received_commit_guard owner | — | **crm_payment_received_guard** |
| function finance_project_payment_received_prelock owner | — | **crm_payment_received_guard** |
| function finance_payment_received_journal_immutable owner | — | **crm_payment_received_guard** |

Все функции имеют фиксированный `search_path=pg_catalog, public, pg_temp` (pg_temp последний). Runtime-роль не может: INSERT/UPDATE/DELETE/TRUNCATE журнал, SELECT/DELETE/TRUNCATE/ALTER/DROP таблицу, `nextval()`/ALTER SEQUENCE, `ALTER FUNCTION`/`CREATE OR REPLACE FUNCTION`, `ALTER FUNCTION ... OWNER TO crm_finance_runtime` — все попытки DENIED (`permission denied` / `must be owner`). Попытка `SET LOCAL ROLE crm_payment_received_guard` из сессии с session_user=superuser не является проверкой членства (superuser может SET ROLE всегда); membership проверяется отдельно в матрице (false). Runtime-роль не имеет грантов на журнал/sequence, поэтому подделать ALLOCATION/RECEIVED_DELTA insert'ом от её имени нельзя. Журнал пишется только SECURITY DEFINER триггерами.

## C555A-R07A — F3 до блокировки строк ProjectPayment

- Добавлен отдельный `BEFORE UPDATE ON "ProjectPayment" FOR EACH STATEMENT` триггер `finance_project_payment_received_prelock()`: `PERFORM pg_advisory_xact_lock_shared(19261216,45); RETURN NULL;`. Он срабатывает до получения PostgreSQL row-lock и до row-level BEFORE trigger.
- Из `finance_project_payment_received_guard()` (FOR EACH ROW) вызов F3 удалён; row trigger только проверяет точность/неотрицательность и пишет фактическую дельту `RECEIVED_DELTA` в защищённый журнал.
- `finance_payment_refund_guard()` (BEFORE INSERT ProjectPaymentRefund) по-прежнему берёт F3 первой строкой до `SELECT ... FOR UPDATE` этапа/документа (R07 принят).
- Порядок блокировок: **F3 shared → ProjectPayment row lock → journal insert**. DB18 доказывает: при удержании row-lock на ProjectPayment другим tx, UPDATE этапа уже держит F3 shared (statement trigger), и параллельный periodCloses.close ждёт; после освобождения row-lock UPDATE завершается, затем close завершается; deadlock нет. При старой схеме F3 внутри row trigger close не ждал бы (row lock → F3), что и было дефектом.
- Примечание: произвольный предварительный `SELECT ... FOR UPDATE` вне утверждённого порядка — неподдерживаемый прикладной сценарий.

## DB20 — точность до копейки

- Добавлена проверка `NEW.receivedAmount = round(NEW.receivedAmount*100)/100` → при дробном NEW `FIN_PROJECT_PAYMENT_RECEIVED_PRECISION`.
- Для уменьшения: `decr = round(OLD*100)::bigint − round(NEW*100)::bigint`; если NEW<OLD, но `decr <= 0` → `FIN_PROJECT_PAYMENT_RECEIVED_PRECISION` (нельзя пропустить журнал при нулевой целой дельте).
- `ProjectPayment.receivedAmount` имеет тип numeric(15,2); попытка `receivedAmount = receivedAmount - 0.001` коэрцируется шкалой столбца в отсутствие изменения: значение остаётся тем же (100000.00), запись RECEIVED_DELTA/ALLOCATION не создаётся, обход журнала невозможен. DB20 PASS (no change, no journal, precision assert passes). Маркер: `C55A_DB20_FRACTIONAL_KOPECK_DECREASE_DENIED_NO_CHANGE_NO_JOURNAL_PASS`.

## Результаты DB01–DB20 (realPG fresh116 final SQL)

Лог: `c555a-rem2-review/foundation-db.log`; выход `FIN_C55A_DB PASS (DB01-DB20; DB12 upgrade is separate script)`.

DB01–DB11 — прежние сценарии remediation-1 повторно PASS на final SQL (DB19 = повтор DB01–DB11 + DB12):
`C55A_DB01_MIXED_REFUND_50000_DIRECT_50000_DOC100000_PASS`, `C55A_DB02_DIRECT_ONLY_NO_REFUND_MOVEMENT_PASS`, `C55A_DB03_CREDIT_CREATOR_AND_EXECUTOR_DIFFERENT_PASS`, `C55A_DB04_DOUBLE_RECEIVEDAMOUNT_DECREASE_DENIED_ROLLBACK_PASS`, `C55A_DB05_ALLOCATION_WITHOUT_RECEIVEDAMOUNT_DECREASE_DENIED_ROLLBACK_PASS`, `C55A_DB06_RELEASE_OTHER_CREDIT_SAME_COMMAND_DENIED_ROLLBACK_PASS`, `C55A_DB07_RELEASE_EXCEEDS_REFUND_DENIED_ROLLBACK_PASS`, `C55A_DB08_LEGACY_V1_APPROVAL_CANNOT_RELEASE_OR_DIRECT_REFUND_PASS`, `C55A_DB09_SUBSTITUTED_RESULTJSON_IDENTIFIERS_DENIED_ROLLBACK_PASS`, `C55A_DB09C_SUBSTITUTED_RELEASE_MOVEMENT_IDS_DENIED_ROLLBACK_PASS`, `C55A_DB10_CONCURRENT_PERIOD_CLOSE_SERIALIZED_BY_F3_SHARED_LOCK_PASS`, `C55A_DB11_REPEATED_OFFSET_AFTER_RELEASE_WITHIN_COVERAGE_PASS`.

| ID | Проверка | Результат |
|---|---|---|
| DB13 | Поддельная ALLOCATION через runtime-роль (`SET LOCAL ROLE crm_finance_runtime`, INSERT в журнал) | **DENIED** `permission denied for table ProjectPaymentReceivedJournal`; маркер `C55A_DB13_FAKE_ALLOCATION_VIA_RUNTIME_ROLE_DENIED_PASS` |
| DB14 | Поддельная RECEIVED_DELTA через runtime-роль | **DENIED** `permission denied`; `C55A_DB14_FAKE_RECEIVED_DELTA_VIA_RUNTIME_ROLE_DENIED_PASS` |
| DB15 | Двойное уменьшение с подделкой журнала: после легитимного direct refund (100000→75000) runtime пытается вставить ALLOCATION 25000 и уменьшить ещё на 25000; затем отдельный control: привилегированный UPDATE receivedAmount −25000 без аллокации | **DENIED** (permission denied on journal; runtime update denied; control rollback `FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH`); receivedAmount остаётся75000, журнал без изменений; `C55A_DB15_DOUBLE_DECREASE_WITH_FORGED_JOURNAL_DENIED_PASS` |
| DB16 | Изменение журнала/функций/sequence runtime-ролью: UPDATE/DELETE/TRUNCATE журнала, ALTER TABLE ADD COLUMN, DROP TABLE, ALTER SEQUENCE RESTART, nextval(), ALTER FUNCTION, CREATE OR REPLACE FUNCTION, ALTER FUNCTION OWNER, SET ROLE protected owner / membership | **DENIED** все; владельцы и функции после атак не изменены; матрица выше; `C55A_DB16_RUNTIME_CANNOT_CHANGE_JOURNAL_FUNCTIONS_SEQUENCE_TABLE_OR_SET_ROLE_PASS` |
| DB17 | Легитимный direct-only refund 30000 после смены владельца журнала: триггеры SECURITY DEFINER guard пишут ALLOCATION & RECEIVED_DELTA; receivedAmount100000→70000; суммы журнала равны3000000/3000000 | **PASS** `C55A_DB17_LEGITIMATE_REFUND_THROUGH_PROTECTED_TRIGGERS_PASS` |
| DB18 | Конкурентный UPDATE ProjectPayment и закрытие периода (R07A): gate tx держит row lock; UPDATE этапа берёт F3 shared statement-триггером и ждёт row-lock; periodCloses.close ждёт >700ms; после release gate UPDATE завершается, close завершается; reopen | **PASS без deadlock** `C55A_DB18_CONCURRENT_UPDATE_STAGE_AND_PERIOD_CLOSE_NO_DEADLOCK_F3_BEFORE_ROW_PASS` |
| DB19 | Повтор DB01–DB12 после исправлений R03A/R07A: DB01–DB20 PASS на fresh116 final SQL; DB12 upgrade115→116 заново PASS на final SQL (лог `c555a-rem2-review/upgrade115-after.log`) | **PASS** |
| DB20 | Попытка уменьшения на дробную часть копейки (receivedAmount−0.001): numeric(15,2) no-op, значение не изменено, записей журнала не добавилось; precision guard для дробного NEW и нулевой delta; stored receivedAmount*100 = round(...) | **DENIED (no change / no journal)** `C55A_DB20_FRACTIONAL_KOPECK_DECREASE_DENIED_NO_CHANGE_NO_JOURNAL_PASS` |

## DB12 — upgrade 115→116 на final SQL

`c555a-rem2-review/upgrade115-*.log`: before: migrations115 finished115 rolledback0; tx2, cashDocs2, credits1, movements1, approvals1, consumedClientRefunds1, clientRefundCommands1. deploy apps/web (только migration116 final) → after: total116 finished116 rolledback0, counts идентичны; replay v1 credit refund, созданного на115 → те же id, remaining4000000; новый v1 credit-only refund5000 после116 → remaining3500000. Маркер `C55_UPGRADE_115_TO_116_DATA_PRESERVED_FOUNDATION_INSTALLED_V1_REPLAY_AND_NEW_V1_PASS`. Владелец журнала/новые функции/sequence после upgrade также создаются (миграция проходит на заполненной БД).

## Регрессия

После final SQL (protected owner) на fresh116: `FIN_C55R_DB PASS` (C5.5.3 v1), `FIN_C55RR_DB PASS` (C5.5.3 remediation), `FIN_C55S_DB PASS` (C5.5.4 supplier); `npx tsc --noEmit` exit0. HTTP/canonical/полная регрессия — после C5.5.5B/C/D; сервисы сейчас не менялись.

## Границы

- Проверка runtime-роли выполнена в этой БД через `SET LOCAL ROLE crm_finance_runtime` (как в ранее принятых тестах SEC-102-02A/workshop WIP). Harness session_user=superuser; поэтому проверка «нельзя SET ROLE guard» проверяется через отсутствие членства/`pg_has_role` и матрицу прав, а не через повторный SET ROLE в суперпользовательской сессии. Реальный переход приложения на непривилегированную роль — SEC-102-02B (остаётся открытым).
- C55-OBS-01 остаётся открытым (обязательная диагностика в C5.5.6); C55-OBS-01/неактивная категория «Возврат клиенту/от поставщика» не затрагивались.
- HOLD: C5.5.5B–D, C5.5.6, FIN-C.6, FIN-D, main/merge/deploy/production.
