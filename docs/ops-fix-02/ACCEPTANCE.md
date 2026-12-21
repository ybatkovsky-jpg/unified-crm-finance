# OPS-FIX-02 — запись окончательной приёмки складского контура (UAT-07)

Дата фиксации: 2026-12-21 (Asia/Vladivostok).

Принятая версия: **`fc7593b7f71c53b37201583329c572c70933f377`**, ветка `fix/warehouse-integrity`, база `84860bc48f7e4c65d8e477bc605a8705fcf6da8d` (OPS-FIX-01). Remote `main` в ходе нашей работы не изменялся нами; внешне он продвинулся до `0d9393e87977feaa33bcd5123fa61e555cb85aa3` (+6 org-коммитов). Merge/rebase не выполнялись.

Основание: сообщения Веры в рабочем чате после независимой проверки GitHub, diff и evidence; транскрипт локально `vera-evidence/latest-opsfix02g2-verdict.txt`. Evidence branch `acceptance/ops-fix-02-evidence`, финальный docs/evidence commit `54157774771f59e075d5e8e1482f06c6ca3d67eb` (этот ACCEPTANCE добавлен следующим docs-only коммитом).

## Итоговый вердикт Веры

| Этап | Статус |
|---|---|
| OPS-FIX-01 — закупки | CLOSED |
| UAT-06 — закупки и финансы | PASS / CLOSED (регрессия после складских изменений) |
| OPS-FIX-02A — диагностика | ACCEPTED |
| OPS-FIX-02B…F | условно приняты → закрыты последующими пакетами |
| OPS-FIX-02G / 02G.1 / 02G.2 | ACCEPTED |
| WH-REV-01…06 | CLOSED (WH-REV-02 закрыт в G.2) |
| **OPS-FIX-02 — складской контур** | **ACCEPTED / CLOSED** |
| **UAT-06 — закупки/финансы** | **PASS / CLOSED** |
| **UAT-07 — склад API + UI** | **PASS / CLOSED** |
| UAT-01–07 | PASS / CLOSED по журналу контролёра |
| UAT-08 — производство | не запускался; протокол на согласование |
| Merge / deploy / KVANT PARITY | только после отдельного разрешения владельца; deploy NO-GO |
| Эксплуатационные P0 production | OPEN (инженерная приёмка не эксплуатационная) |

## Подтверждённые результаты на финальном SHA fc7593b

- GitHub Actions CRM container run **50801867440 — SUCCESS**: build image, in-container type/tests, full smoke-pilot, backup recovery. Legacy-upgrade/dependency-evidence skipped как обычно.
- Полная Vitest: **1236 passed /10 skipped** (113 files passed +7 skipped). `npx tsc --noEmit` exit0. Production build exit0.
- **UAT-06 регрессия: 10/10 PASS** на свежем клоне original + миграции, новый stamp, отдельный сервер3155 (BOM/RBAC, заявка/idempotency/email, счёт/согласование/оплата, фин-оракул, итоговая целостность).
- **UAT-07 API: 11/11 PASS** на финальном runtime; **WH-12 UI: 14/14 PASS** в реальном свежем headless Chrome на360/768/1440. Browser events только benign favicon404 и ожидаемый400 insufficient.
- **G.1 boundary/review:** strict micros, rejects1e9+0.0000005, unsafe max, boolean,1e15, missing key; valid large six-decimal exact. **G.2 live PostgreSQL:** до фикса последовательные0.1/0.2/0.3→201, PostgreSQL SUM=0.6000000000000001; следующий корректный out0.4→400. После фикса out0.4→201; точный лимит5.000000 достигнут201; превышение на0.000001→409, строки неизменны. Отдельный overflow суммы/валидация micro boundary→400/409 без изменений.

## История пакетов/коммитов после84860bc

- `2d7125d` — OPS-FIX-02B…E: валидация/уникальность артикула, БД constraints, idempotency table/ledger, manual reservations, серверные права, запрет удаления с историей.
- `7fdced8`, `dfe4616`, `ada109a`, `fdc4b66`, `2f0d4c9` — совместимость smoke, видимость manual-истории, исторический provenance заявки; CI run50773377199 SUCCESS.
- `08b559c` — скрытие формы операций для read-only ролей; CI50791692990 SUCCESS; API11/11, UI14/14.
- `9e2ccdd`, `767bc9c`, `c2fbe3f` — OPS-FIX-02G: обязательный idempotencyKey, стабильный UI-ключ, strict типы, integer micros, FIFO,7 новых tests, стабильный409 при гонке артикула; CI50795912438 SUCCESS.
- `5911bb0` — OPS-FIX-02G.1: strict round-trip без растущего noise, safeAddMicros, нормализованные записи журнала/резервов, аналогичное исправление purchase-demand; UAT06 10/10 повторён; CI50799164425 SUCCESS.
- `fc7593b` — OPS-FIX-02G.2: убрана floating aggregate `warehouseTransaction.aggregate(_sum.quantity)`, точное суммирование micros по строкам, постоянный regression test; CI50801867440 SUCCESS; **финальная приёмка Веры**.

## Доказательства

Ветка `acceptance/ops-fix-02-evidence`: `docs/ops-fix-02/evidence/` — OPS-FIX-02 implementation progress, UAT-07 partial и API final, UI screenshots/results/harness, `opsfix02g/`, `opsfix02g1/`, `opsfix02g2/` (отчёты, результаты, логи, harness, CI logs). Код и миграции остаются в `fix/warehouse-integrity` HEAD `fc7593b`; локальные БД/серверы — изолированные, production не затронут.

## Ограничения

Приёмка инженерная, не эксплуатационная. Вера независимо проверила GitHub/diff/CI/evidence; локальные PostgreSQL и Chrome сама не запускала. Эксплуатационные P0 production остаются открытыми. Следующий этап UAT-08 не запускается без утверждения протокола и отдельного разрешения владельца; main/merge/rebase/deploy/KVANT PARITY не трогать.
