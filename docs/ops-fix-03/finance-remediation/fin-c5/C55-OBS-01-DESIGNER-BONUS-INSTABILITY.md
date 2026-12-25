# C55-OBS-01 — нестабильность авто-начисления дизайнерского бонуса (OPEN, обязательно в C5.5.6)

**Источник:** Вера, техническая приёмка C5.5.4 (CONDITIONAL HOLD), 2026-12-25. **Статус:** **CLOSED в C5.5.6** (диагностика/исправление — `C55-OBS-01-DIAGNOSIS.md`; Вера ACCEPTED/CLOSED: product `83bc64d5`). Не считать устранённым успешным повторным запуском.

## Наблюдение

- Product `c3f4b4f6b7ed7907c037dd50fc0fdca0069b02c5`, runtime HEAD `2aef849c449c39fefa52093ce2cad34b62b8b80c` (первая подача C5.5.4).
- Первый финальный прогон canonical FIN-B6: **13/14**; `fin-r01-designer-bonus-db-verify` → `BONUS-00b signed final act with full payment already received automatically earns OPEN liability :: ASSERT: sign hook posts one COGS event5000`. То есть после `acceptanceActs.sign` ожидалось одно `CostEvent(sourceType='DESIGNER_BONUS_EARNED')` на 5000 коп., но проверка не прошла.
- Немедленный повтор только этого сценария на свежей БД114: `BONUS_DB_VERIFY SUMMARY pass=18 fail=0`.
- Полный повтор canonical FIN-B6 на том же HEAD без изменений продукта/тестов: **14/14 PASS**.
- Логи первой подачи: `c554-logs/first-run-13of14-fin-b6-run.log`, `c554-logs/first-run-failed-designer-bonus.log`, `c554-logs/designer-bonus-single-rerun.log`, `c554-logs/final-fin-b6-run.log`.
- На remediation-HEAD `f81b2c65` / `fe6c7bae` (C5.5.4 remediation) canonical FIN-B6 прошёл **14/14 с первого прогона** (`c554rem-logs/final-fin-b6-run.log`, `fin-b6/`), designer-bonus PASS. Это не закрывает OBS-01.

## Что делать в C5.5.6 (обязательно)

- Если нестабильность повторится в текущей регрессии — начать диагностику сразу, не ограничиваясь повтором.
- Не увеличивать таймауты и не ослаблять проверки без установления причины.
- Установить причину возможной гонки/несинхронности авто-начисления через outbox-хук (`acceptanceActs.sign` → outbox → `tryEarnDesignerBonusInTx`) и зафиксировать результат в evidence C5.5.6.
- Проверять стабильность повторными прогонами canonical/designer-bonus как часть итоговой регрессии.

## Контекст

На момент первого сбоя единственным новым поведением были migration114 (supplier-refund категория/guard) и supplier-refund сервис. Прямой зависимости designer-bonus от них не выявлено; причина не установлена. На remediation-HEAD canonical с первого прогона зелёный, но OBS-01 остаётся открытым до диагностики в C5.5.6.
