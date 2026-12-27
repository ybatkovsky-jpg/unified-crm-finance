# Вера — ревью SEC02-B.1 (первая итерация)

**Дата:** 2026-12-27. **Product:** `0978abe0637d49f5bfa34bfcca59705bf036e8db`. **Evidence:** `1d130866636359733922900d55f3e09b21b7ef56`. **CI:** 52065233285 SUCCESS; соответствие SHA PASS; выхода за scope не обнаружено.
**Вердикт:** **CONDITIONAL ACCEPTANCE.** Основная реализация PASS; RPC/minimal DTO/JWT sub-sid/session recheck/audit accepted; evidence fresh/filled/Vitest подтверждены по логам. Окончательная приёмка B.1 PENDING до remediation B1-R01–R06. B.2–B.6 HOLD; production NO-GO.

## Обязательные замечания

| ID | Приоритет | Требование |
|---|---|---|
| B1-R01 | P1 | Расширить ACL manifest на private schemas, включая таблицы, колонки, sequences и владельцев объектов (сейчас запросы ограничены public). |
| B1-R02 | P1 | Включить в manifest функции bootstrap-owner без SECURITY DEFINER, включая `reject_audit_truncate`; проверять эффективный EXECUTE, а не только записанный ACL. |
| B1-R03 | P1 | Дополнить реальные отрицательные SQL-проверки под runtime, identity и governance ролями. |
| B1-R04 | P1 | Проверить конкурентный отзыв сессии, блокировку пользователя и истечение срока действия во время ожидания U0. |
| B1-R05 | P2 | Полная матрица resolve_session и lock_session: все отрицательные сценарии для обеих функций. |
| B1-R06 | P2 | Безопасные default function privileges новых guard-ролей, исключить автоматический PUBLIC EXECUTE будущих функций. |

**Важно:** `UPDATE(id)` — фактическое право изменения колонки, а не специальное право исключительно на row lock. Оставить согласно архитектуре, но корректно описать границу доверия. ACL fixture — утверждённый allowlist, не автоматически обновляемый снимок. Проверить все вызовы `getSessionForUpdate` на отсутствие domain locks до нового U0. Не расширять права runtime ради тестов.

## Следующее поручение

`TASK ID: C6-SEC-02B-1-REMEDIATION`: закрыть B1-R01–R06 одним ограниченным пакетом; сохранить миграцию 129 неизменной, необходимые SQL-изменения — отдельной миграцией 130. Вывести отдельные маркеры `B1_ACL_COMPLETE_PASS`, `B1_RPC_EXEC_PASS`, `B1_DIRECT_SQL_DENIAL_PASS`, `B1_SESSION_CONCURRENCY_PASS`, `B1_SESSION_NEGATIVE_MATRIX_PASS`, `B1_DEFAULT_ACL_PASS`, `B1_LOCK_ORDER_PASS`. Повторить fresh, filled upgrade, digest, SEC01/SEC02-A regression, tsc, full Vitest и CI на новом SHA. Логи первой итерации сохранять. B.2 не начинать; main/merge/deploy/production/stash — без изменений.
