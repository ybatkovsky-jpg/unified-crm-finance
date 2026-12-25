# FIN-C.6.4 — итоговая регрессия и пакет приёмки FIN-C.6

**Статус:** финальный пакет передан Вере; самостоятельный ACCEPTED/CLOSED не заявляется. Product `9dfb5768be6f03128330845a1db2f4939b85b876`, Runtime HEAD `a53cd9fe5ed94126a8414be5bce8bb187ebfc2b0` (tests-only), Evidence SHA — финальный коммит ветки. Миграции 116, без изменений; новых нет.

## Принятые этапы

- **FIN-C.6.1** — ACCEPTED with conditions, уточнения внесены; C6.2 GO.
- **FIN-C.6.2** — **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-2.md`): product `9dfb5768…`, runtime `bc010eca…`, evidence `7b2b26af…`; RT01–RT09 9/9, INV-01…INV-10, read-only RepeatableRead API, C6-SEC-01 воспроизведён отдельно.
- **FIN-C.6.3** — **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-3.md`): product `9dfb5768…`, runtime `a53cd9fe…`, evidence `7e17059e…`; lifecycle 15/15, LC-13 concurrent sign; BLOCKER-01/02 closed.

## C6.4 финальный гейт на `a53cd9fe…`

| Проверка | Результат | Evidence |
|---|---|---|
| C6.2 RT regression 9/9 | PASS `FIN_C6_RECON PASS` | `../c6-3-review/final-runtime-rt9of9.log` |
| C6.3 lifecycle 15/15 (LC01–15) | PASS | `C6-3-FINAL-EVIDENCE.md`, `../c6-3-review/*` |
| C6.3 LC-13 concurrent sign | PASS | `../c6-3-review/final-runtime-rt9of9.log`, `lc13-concurrent-sign.log` |
| HTTP/RBAC | PASS | `../c6-3-review/final-runtime-http.log` |
| real Chromium LC15 (display=API=DB) | PASS | `../c6-3-review/final-runtime-browser.log`, `screenshots/final-runtime-lc15.png` |
| TypeScript | exit0 | `../c6-3-review/final-runtime-tsc.log` |
| full Vitest | 146 passed /7 skipped files; 1741 passed /10 skipped | `../c6-3-review/final-runtime-vitest.log` |
| Next build | exit0 (next-env restored) | `../c6-3-review/final-runtime-nextbuild.log` |
| fresh116 116 migrations | PASS | `final-runtime-rt-migrate.log`, `lifecycle-*` logs |
| filled 115→116 upgrade | PASS 116 finished/rolledback0; data preserved/v1 replay/new v1 | `c6-4-review/upgrade115-116-before.log`, `upgrade115-116-after.log` |
| OBS-03 pre112→116 inactive categories upgrade | PASS | `c6-4-review/obs03-upgrade-verify.log` |
| canonical FIN-B6 | attempts 2 and 3: **14/14 PASS** | `c6-4-review/canonical-attempt2-14of14.log`, `canonical-attempt3-14of14.log`, summary json |

## Важное наблюдение стабильности (не скрывать)

**Canonical attempt 1:** `FIN_B6_DB SUMMARY pass=12 fail=2 total=14` — `fin-a-lock-matrix-db-verify` (LOCK-05) и `fin-r01-revenue-recognition-db-verify` (R01-03/04/05) упали по **Prisma P2028 transaction timeout 5000 ms** (`Transaction already closed ... 5537 ms`, `7866 ms`). Это не функциональное расхождение бухгалтерских инвариантов; оба скрипта полностью прошли в немедленных повторах.
**Attempt 2:** 14/14 PASS. **Attempt 3:** 14/14 PASS (нагрузка хоста росла: отдельные скрипты 35–91с). Лог неудачной попытки сохранён (`canonical-attempt1-12of14-transaction-timeout.log`) и не переписывался. Не ослаблялись assertions/таймауты; продукт не менялся.
**Регистрируемое неблокирующее наблюдение C6-PERF-02:** возможный таймаут 5-секундной интерактивной транзакции при высокой нагрузке/медленном хосте в canonical lock/revenue сценариях; требуется отдельная оценка/оптимизация/политика таймаутов до production, не маскировать повторным PASS.
Ранее Vera также зарегистрировала предупреждение Next build о чрезмерном file tracing `storage/s3.ts` (неблокирующее).

## Остаточные ограничения

- C6-SEC-01/02/03 и SEC-102-02B остаются OPEN; приёмка C6.4 не закрывает security gates.
- 10 skipped тестов не считаются пройденными.
- Main/merge/deploy/production — HOLD.
- C6.4 final review/вердикт — за Верой; после ACCEPTED FIN-C.6 закрывается, следующий этап по GLOBAL GOAL — FIN-D (архитектура/реализация рекламаций и корректировок).
