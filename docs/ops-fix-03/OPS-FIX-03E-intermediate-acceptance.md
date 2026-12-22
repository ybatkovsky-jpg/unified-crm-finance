# OPS-FIX-03E — intermediate acceptance checkpoint

**E3 expanded Chrome matrix: ACCEPTED (47/47 PASS). Final candidate CI: SUCCESS. Runtime regression: PASS. Full E3 / OPS-FIX-03E: HOLD — remaining mandatory UI mutation coverage (E3-FINAL-UI).**

- Verified candidate: `6268290d1566569edb804e4028a6fe4cb78e3799`
- Runtime code identical to `44ec060cbdc3b5b53635ac5b152cc7d5f2027c44`; after it only Chrome harness/test code changed.
- Chrome report: `report.json` exact SHA, **47/47 PASS**, 39 PNG; entry `docs/ops-fix-03/evidence/03E/chrome-expanded-final/`.
- Final CI run **`50973324946`** on exact candidate — **SUCCESS** (image build, types/tests, pilot scenario, backup recovery; legacy markers preserved).
- Server/API evidence: `acceptance/opsfix-03e-evidence` commit `62d5b17c`; local live **24/24 PASS**, CI `50955827988` SUCCESS on server candidate `8bd7a78c`.
- Initial read-only Chrome matrix: 27/27 PASS, evidence `47903887`.
- Expanded Chrome evidence final evidence commit: `e233463348b4123185b18d19be5b718eeab77fd3` (CI log attached).
- Runtime verification at `44ec060c`: tsc0, full Vitest **1600 passed / 10 skipped**, Next build0.

## Verdicts at this checkpoint

| Stage | Verdict |
|---|---|
| E1 authorization audit | ACCEPTED |
| E2 server authorization policy | ACCEPTED |
| E3 expanded Chrome matrix 47/47 | ACCEPTED |
| E3 full functional coverage | HOLD |
| E4 server integration checks | ACCEPTED |
| OPS-FIX-03E final acceptance | HOLD |

## Real product defects found and corrected during verification

- Revoked manager session showed an empty alert after HTTP401: normalized nonempty error feedback / Russian revoked-auth explanation (`9d399c94`, regression `5c20690c`); Chrome revoked-manager case then PASS.
- Combined manager+technologist saw the planned-dates editor on foreign production: per-project-owner capability fix (`422110f0`, `44ec060c`); combined-role Chrome case then PASS.

Other stopped retries were harness expectations/timing, not product defects: response shape/role restore finally, async partner-mail disclosure, allocation quantity full coverage, scoped alert role, Base UI dialog role and transient focus guard settling.

## Remaining mandatory E3-FINAL-UI scenarios

1. Отправка письма через UI с сохранённой записью.
2. Ручная синхронизация входящей переписки через UI и отображение письма.
3. Привязка письма к наряду через UI с подтверждённой связью после reload.
4. Запрещённое подтверждение материалов партнёра: видимый отказ, состояние неизменно.
5. Назначенный технолог: фактическое начало и завершение этапа через UI.

Nonblocking improvements: semantic `alertdialog` role (Base UI currently renders `dialog`), searchable production selector instead of explicit IDs.

E4 API/loopback evidence and hidden forbidden controls do not substitute for these five browser flows. Vera's own independent verification covered published report/evidence composition/commit comparison/CI metadata; she did not individually visually inspect all PNGs or rerun local Chrome. Main, production, fix branch, 03F/G/UAT-08 untouched. Next package: **E3-FINAL-UI**.
