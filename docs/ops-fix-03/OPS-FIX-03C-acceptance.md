# OPS-FIX-03C — engineering closure

**OPS-FIX-03C — ENGINEERING CLOSED.**

- Accepted final SHA: `693f3a225de86be8fa5d1a20aacc8d441ae5130e`
- Runtime code: `9e8b43825a9eed7e1d539a0a03c42dad4122ac38`
- Evidence: `248b03233065a970f56ac1f4d3606d10505193c1`
- Final CI: run `50924796677` on `693f3a225de86be8fa5d1a20aacc8d441ae5130e` — **SUCCESS**
- Working branch: `wip/ops-fix-03c3`

## Принятые пакеты

| Этап | Вердикт |
|---|---|
| OPS-FIX-03C.1 | CLOSED |
| OPS-FIX-03C.2 | CLOSED |
| OPS-FIX-03C.3 | CLOSED |
| OPS-FIX-03C.4 | ACCEPTED / CLOSED |
| OPS-FIX-03C | ENGINEERING CLOSED |

## Итог приёмки 03C.4

TypeScript, build — PASS; полный Vitest — **1348 passed / 10 skipped**; обе C4-миграции
(`20261223110000_production_reservation_ownership`, `20261223111000_production_reservation_movement_shape`)
применены; исторические данные сохранены (108/108 таблиц, checksums совпадают);
nonempty warehouse, rollback, конкурентные операции, завершение наряда, идемпотентность
отмены и идентичность runtime между live и финальным кандидатом — PASS; финальный CI — PASS.

Фикстура создана через поддерживаемые HTTP API: товар с физическим остатком 35, активные
ручной и закупочный резервы на одном товаре, собственный производственный резерв и резерв
чужого наряда. `opsfix03c4-live.py`: `C4_ROLLBACK_PASS`, `C4_RACES_PASS`,
`C4_COMPLETION_PASS`, `C4_NONEMPTY_PASS`; баланс before `[34,6,28]`, after `[33,4,29]`.
Подробности — в `docs/ops-fix-03/evidence/03C4/`.

## Неблокирующие замечания

- Runbook актуализирован: указаны обе миграции и проверка movement-shape.
- Включение C4 nonempty harness непосредственно в CI остаётся техническим долгом.
- Полную ролевую матрицу проверить в 03E.
- Расширенные проверки готовности материалов и списания после завершения — в 03D.

Ограничение приёмки Веры: независимо подтверждены GitHub CI, сравнение коммитов и
опубликованный live-лог; локальные тесты и PostgreSQL ею повторно не запускались.

## Следующий этап

**GO: OPS-FIX-03D — готовность материалов и производственные ограничения.**
**HOLD: OPS-FIX-03E–03G, UAT-08, merge, production deploy.**
`main` и `fix/production-lifecycle-integrity` пока не изменять. Архитектуру и код 03D
готовит Вера; локальный исполнитель применяет и проверяет.
