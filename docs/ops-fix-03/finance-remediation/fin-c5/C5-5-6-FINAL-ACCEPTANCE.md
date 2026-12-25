# FIN-C.5.5.6 — итоговая регрессия и пакет окончательной приёмки (на вердикт Веры)

**Статус:** **C5.5.6 — ACCEPTED / CLOSED; FIN-C.5.5 — CLOSED** по вердикту Веры (см. `VERA-FINAL-ACCEPTANCE-C5-5-6.md`). C5.5.1–C5.5.5 закрыты ранее. FIN-C.6.1 — GO на архитектурное проектирование; FIN-C.6.2–C.6.4, FIN-D, main/merge/deploy/production — HOLD; SEC-102-02B остаётся OPEN. Коммерческий запуск этим документом не разрешается.

## Итоговые SHA

| Что | SHA |
|---|---|
| Финальный product (C5.5.6 OBS fixes) | `83bc64d5f0e6ba0437a508ea3e602042e203aa26` |
| Финальный runtime HEAD (tests-only сверх product) | `aa577013d8b26c884b0144c2a1230dbf55645c5b` |
| Предыдущий принятый C5.5.5C–D product/runtime/evidence | `a1afe6498f64123ad5d7ea8b5b5784e3aa9f294a` / `6c30673034190224fd6a29ba89901cb6a0976d12` / `adb7ed0c7f3aa1a7cb70b103718c9b63ed11f469` |
| C5.5.5B accepted product/runtime/evidence | `673d4dcc…` / `83e9bbb4…` / `41516ace…` |
| C5.5.5A accepted product/runtime/evidence | `d9717d92…` / `5453af12…` / `da0b090d…` |
| C5.5.4 final accepted product | `d212cb80897079089c586e6b7b96f05582dc909e` |
| C5.5.3 final accepted product | `0751935c1e1eb965030ef11112d0da0aecd40945` |
| Миграции | **116** (110–116 не переписывались; новых миграций C5.5.5/5.5.6 не добавляли) |

## Миграции (финальный набор)

- Последние финансовые миграции: `20261225010000_finance_approval_binding`, `20261225020000_finance_approval_hardening`, `20261225030000_finance_client_refund_binding`, `20261225040000_finance_client_refund_hardening`, `20261225050000_finance_supplier_refund_hardening`, `20261225060000_finance_supplier_refund_date_guard`, `20261225070000_finance_client_refund_allocations` (migration116). Полный список — `prisma/migrations/` (116 каталогов); свежая БД: 116 finished, rolledBack=0; заполненная115→116: данные сохранены.
- Защищённый владелец журнала `crm_payment_received_guard` (NOLOGIN), sequence/table/functions owner; `crm_finance_runtime` не имеет прав на журнал/sequence и не член guard; DB13–DB20 PASS (см. C5-5-5A-REMEDIATION-2.md).
- Новых миграций в C5.5.6 нет.

## Закрытые дефекты/замечания

| ID | Итог |
|---|---|
| C5.5.5A R01–R07, R03A, R07A | CLOSED ранее (product d9717d92; Vera ACCEPTED) |
| C5.5.5B R01–R04 | CLOSED ранее (product 673d4dcc; Vera ACCEPTED) |
| C5.5.5C–D | ACCEPTED/CLOSED (product a1afe649; Vera ACCEPTED) |
| C5.5.6 replay scope deleted project / canViewAllProjects | исправлено в `a1afe649` (C/D) — v2/v1/offset replay требуют active project для всех ролей |
| **C55-OBS-01** designer-bonus sign-hook instability | диагностировано и исправлено в `83bc64d5`: outbox new-item `availableAt` берётся из JS `qualifiedAt` (ms) вместо DB default microseconds; fast-path drain больше не пропускает новый элемент на границе миллисекунды. См. `C55-OBS-01-DIAGNOSIS.md`; 25/25 свежих sign-hook сценариев + canonical14. Не таймаут/не ослабление. |
| **OBS-02** pre-113 client refund requestHash replay | fixed in `83bc64d5`: v1 replay принимает legacy template `client-refund:${creditId}:${amount}:${description}:${approvalId}` наряду с canonical sha256; exact replay PASS, changed amount conflict, unified v1 delegation PASS |
| **OBS-03** inactive existing return categories on upgrade | verified: pre-113 DB with existing inactive «Возврат клиенту»/«Возврат от поставщика» → migrations113–116 not auto-activate/duplicate; service explicit ConflictError; after admin activation both refunds work |
| **OBS-04** pre-115 supplier refund datetime replay | fixed in `83bc64d5`: replay of stored command by original datetime ISO (midnight and non-midnight legacy hash) returns same ids; new datetime operations still rejected by strict `YYYY-MM-DD`; invalid date rejected; no rows |

## C5.5.6.1 — observations: результаты

Лог `c556-review/observations-obs01-obs02-obs04.log`:
- `C556_OBS01_DESIGNER_BONUS_SIGN_HOOK_IMMEDIATE_AUTO_EARN_STABILITY_25_OF_25_PASS`
- `C556_OBS02_PRE113_CLIENT_REFUND_LEGACY_TEMPLATE_HASH_REPLAY_COMPATIBLE_PASS`
- `C556_OBS04_PRE115_SUPPLIER_REFUND_DATETIME_REPLAY_COMPATIBLE_STRICT_NEW_DATETIME_REJECTED_PASS`
- `FIN_C556_OBS PASS`
OBS-03: `c556-review/obs03-upgrade-pre112.log`, `obs03-upgrade-verify.log`:
- `C556_OBS03_EXISTING_INACTIVE_CLIENT_AND_SUPPLIER_CATEGORIES_NOT_AUTO_ACTIVATED_EXPLICIT_ERROR_ADMIN_ACTIVATION_WORKS_PASS`
- Upgrade snapshot `c55-up112` (112 migrations) → current migrations116; categories preserved inactive; dedicated ids not inserted.
Примечание к OBS-02/OBS-04 тесту: чтобы смоделировать историческую строку, тест временно отключал только `finance_b1_command_guard` на `FinancialCommand` (или использовал legacy requestHash) в изолированной тестовой БД; продуктовая миграция/схема не менялась.

## C5.5.6.2 — сквозная регрессия на едином финальном кандидате (fresh116)

| Проверка | Результат | Лог в `c556-review/` |
|---|---|---|
| DB01–DB20 (foundation: RELEASE/journal/roles/locks) | PASS `FIN_C55A_DB PASS` | `db01-db20.log` |
| BRT01–BRT12 (B remediation: FIN-C.4 receipts, net snapshot, strict validation, replay) | PASS `FIN_C55BR_DB PASS` | `brt01-brt12.log` |
| Primary C5.5.5B (G01/G02/C1/C2/mixed/G08/B3) | PASS `FIN_C55B_DB PASS` | `primary-b.log` |
| C/D matrices E01–E07, G03/G07, H04–H06, replay deleted project | PASS `FIN_C55CD PASS` | `matrices.log` |
| Controlled concurrency G04 (refund/receipt both orders, refund/OFFSET both orders, two refunds, same approval) | PASS `FIN_C55CD_CONC PASS` | `concurrency.log` |
| C5.5.3 client refund DB (v1) | PASS `FIN_C55R_DB PASS` | `client-refund-v1.log` |
| C5.5.3 remediation DB (R01–R04, RT01–RT08 etc) | PASS `FIN_C55RR_DB PASS` | `client-refund-remediation.log` |
| C5.5.4 supplier refund DB | PASS `FIN_C55S_DB PASS` | `supplier-refund.log` |
| C5.5.4 remediation DB (RT01–RT07 etc) | PASS `FIN_C55SR_DB PASS` | `supplier-refund-remediation.log` |
| C5.5.2 approvals A/B/H01/A08 etc (including H07) | PASS `FIN_C55_APPROVAL_DB PASS` | `approval.log` |
| Upgrade filled115→116 (schema objects, v1 replay) | PASS upgrade marker | `upgrade115-116-before.log`, `upgrade115-116-after.log` |
| OBS-01/02/04 observations | PASS | `observations-obs01-obs02-obs04.log` |
| OBS-03 inactive categories upgrade | PASS | `obs03-upgrade-*.log` |
| Final oracle | PASS | `final-oracle.log` |
| PRIMARY HTTP v2 / BRT HTTP / v1 compat HTTP / HTTP roles | PASS `FIN_C55B_HTTP`, `FIN_C55BR_HTTP`, `FIN_C55R_HTTP`, `FIN_C55CD_HTTP` | `primary-v2-http.log`, `brt-http.log`, `v1-compat-http.log`, `http-roles.log` |
| Real Chromium browser (login admin, /finance, /finance/transactions, /projects/[id], 1440/360) | PASS `FIN_C556_BROWSER_REAL_CHROMIUM_FINANCE_TRANSACTIONS_PROJECT_DETAIL_PASS` | `browser.log`, `screenshots/` (4 PNG) |
| Canonical FIN-B6 | PASS 14/14 first final run | `canonical-14of14.log`, `canonical-14of14-summary.json` |
| Full Vitest | PASS 145 passed /7 skipped files; 1729 passed /10 skipped | `vitest.log` |
| TypeScript | exit0 | `tsc.log` |
| Next build | exit0 | `nextbuild.log` |

Fresh install: все fresh-БД сценарии выше запускались с 116 migrations / rolledBack0. Заполненная БД: upgrade115→116 + OBS-03 pre112→116. Исторические первые попытки/логи сохранены в `c554-logs`, `c554rem-logs`, `c555b-rem-review` и не переписываются.

### C5.5.6.3 — итоговый финансовый оракул

`c556-review/final-oracle.log`: `C556_ORACLE_BEFORE_500_500_0_500_240_260_52_AFTER_500_450_50_500_240_260_52_PASS`.
| Показатель | До возврата | После возврата |
|---|---|---|
| Стоимость договора | 500 000 ₽ | 500 000 ₽ |
| Чистые поступления | 500 000 ₽ | 450 000 ₽ |
| Признанная выручка | 500 000 ₽ | 500 000 ₽ |
| Себестоимость | 240 000 ₽ | 240 000 ₽ |
| Валовая прибыль | 260 000 ₽ | 260 000 ₽ |
| Дебиторская задолженность (recognized receivable) | 0 ₽ | 50 000 ₽ |
| Валовая маржа | 52% | 52% |

Оригинальный receipt не изменён; создан ровно один expense refund; новых revenue/cost rows нет; ранее заработанный бонус не сторнируется (BRT03).

## C5.5.6.4 — пакет доказательств и ограничения

- Каталог `c556-review/`: 26 сырых логов + `screenshots/` (finance-1440.png, finance-360.png, finance-transactions-1440.png, project-detail-1440.png). Все логи получены на финальном продукте `83bc64d5` / runtime `aa577013`; SHA evidence-коммита указан в сообщении Вере и в README.
- `C55-OBS-01-DIAGNOSIS.md` — первопричина, исправление и доказательства OBS-01; OBS-02/03/04 — в этом документе и `observations-*.log`/`obs03-*`.
- Ограничения/открытые пункты: SEC-102-02B (полный переход production на непривилегированную DB-роль) OPEN; production deploy не разрешён; FIN-C.6, FIN-D, main/merge/deploy — HOLD. Коммерческая приёмка не заявляется. Браузерный smoke покрывает read-страницы финансов/проекта, не форму возврата (в C5.5.5 UI возвратов не добавлялся).
- Тестовые временные вмешательства (не продукт): отключение retention/guard trigger только в изолированных test DB для моделирования архивного проекта/исторического requestHash; разные `x-forwarded-for` для обхода login rate limiter в HTTP-тесте ролей. В продуктовой схеме/миграциях ничего не менялось.
- Итоговый вердикт и закрытие FIN-C.5.5 — за Верой; до него статус C5.5.6 — на приёмке.
