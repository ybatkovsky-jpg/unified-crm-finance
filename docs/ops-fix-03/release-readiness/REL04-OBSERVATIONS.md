# REL-04-LOCAL — реестр остаточных замечаний Веры

**Источник:** вердикт `VERA-CRM-REL-04-LOCAL-FINAL-ACCEPTANCE.md` от 2026-12-29; product SHA 518ebc18, evidence при приёмке eda2e5ac.

| ID | Приоритет | Статус на 2026-12-29 (closure) | Замечание / действие |
|---|---|---|---|
| REL04-OBS-01 | P1 | OPEN до фактической настройки. Процедура принята Верой как эксплуатационный регламент (2026-12-29): REL04-OBS-01-PAYOUT-CATEGORY-INITIAL-SETUP-PROCEDURE.md; существующее корректное значение без необходимости не перезаписывать | Нет штатной настройки категории выплат исполнителям (Setting finance.performerPayoutCategoryId). Не блокирует LOCAL; блокирует запуск выплат сотрудникам до настройки. Временное решение — контролируемый bootstrap; постоянное — admin UI либо утверждённая процедура оператора. |
| REL04-OBS-02 | P3 (диагностика) | ADDRESSED в closure: диагностические материалы опубликованы | Опубликованы история CRLF-артефакта и фикстуры T01 (02-synthetic-upgrade/diagnostics/README.md, crlf-artifact-*), все промежуточные FAIL-отчёты adapted G4 (05-smoke-uat/diagnostics/g4-adapted-iterations/README.md + 7 JSON). В PASS они не засчитаны. |
| REL04-OBS-03 | P2 | ACCEPTED LIMITATION (staging) | Локальный RTO ≈6–7 с измерен на небольшой синтетической БД; не распространять на production. Требуется измерение/подтверждение RTO/RPO на staging с реальным объёмом и утверждение владельцем. |
| REL04-OBS-04 | P6 (staging) | OPEN (staging) | Полная репетиция переключения/восстановления рабочего контура (cutover, backup/restore/PITR, rollback, простои) — только на staging в REL-04-STAGING после разрешения собственника. |

Ни одно из замечаний не требует открытия нового пакета разработки; новое решение владельца требуется для REL-04-STAGING и для статуса REL04-OBS-01.

**Закрытие локального этапа:** Вера 2026-12-29 подтвердила CRM-REL-04-LOCAL-CLOSURE — CLOSED, ACCEPTED WITH CONDITIONS — FINAL (product 518ebc18, closure evidence 32e78645); см. VERA-CRM-REL-04-LOCAL-CLOSURE-CONFIRMATION.md.
