# UAT-08 «Производство» — частичный отчёт первого API-прохода

Дата: 2026-12-21. Владелец утвердил PROD-POLICY-01…08 и дал «Разрешаю локальный UAT-08». Проверяемая версия: `fc7593b7f71c53b37201583329c572c70933f377` (ветка `fix/warehouse-integrity`). Новая изолированная БД **`unified_crm_uat08`** создана из original stand + все миграции; production build запущен на `127.0.0.1:3158`. Бизнес-мутации — только штатными API; SQL read-only для fixture/сверки. Production/main не тронуты, код не исправлялся.

**Статус: PARTIAL / FAIL — обнаружены подтверждённые дефекты; зависимые сценарии остановлены.** Протокол V3 с утверждёнными PROD-POLICY и обязательными OBS проверками; полный UAT-08 не завершён. Выполнены начальные P-01…P-07/P-10/P-11 API и OBS-01…08 (часть). P-08 складское списание по production, P-09 конкурентность/перезапуск, P-11 mail sync/attachments, P-12 UI, полная регрессия UAT06/07 и CI-пакет ещё не выполнены в этом проходе. Заключение Веры ещё не запрашивалось.

## Подтверждённые FAIL (динамика на реальном PostgreSQL/API)

| ID / политика | Факт | Ожидание | Вероятная severity |
|---|---|---|---|
| PROD-POLICY-06 / P-01 idempotency | Два POST `/api/projects/{pid}/productions` с одинаковым `title` и `idempotencyKey` → **[201,201]**, два разных id, countTitle=2 | Повтор того же запроса не создаёт второй наряд; same key replay → тот же результат | P1 |
| OBS-02 / PROD-POLICY-02 / P-04 | Наряд с **8 pending stages** (шаблон по умолчанию) после active→**completed accepted HTTP200**, progress100, status completed | Завершение при незакрытых обязательных этапах запрещено | P1 |
| OBS-01a / PROD-POLICY-04 / P-03 | Завершённый наряд: PATCH `{materialMode:'partner_materials'}`→**200**, значение изменено | Запрет смены режима после расхода/подтверждения; завершённый заказ не мутирует | P1 |
| OBS-01b / P-03 | Завершённый наряд: PATCH `{type:'COUNTERTOP', plannedEndDate:'2027-01-15'}`→**200**, оба поля изменены | Завершённый наряд защищён от изменения типа/плановых дат | P1/P2 |
| OBS-08 / P-03 | DELETE завершённого наряда без складских движений→**200**, возвращён объект; последующий GET 404 | Завершённый наряд нельзя удалять; ожидалось 409 | P1 |
| OBS-04 / P-07 | Новый `partner_materials` planning: PATCH `{status:'active'}`→**200**, `partnerConfirmedAt=null` | Для давальческих active требует подтверждение партнёра | P1 |
| OBS-03 / P-04 / P-10 | Manager-a создаёт этап POST→**201**; затем manager-a PATCH этап→**403** «Наряд вам недоступен»; admin PATCH→200 completed | Ролевой контракт создания/ведения этапов согласован для производственного менеджера | P1/P2 (политика ролей) |
| OBS-07 / P-01 | POST создания наряда с неизвестным полем `unexpectedField`→**201**, создан новый наряд | API отклоняет неизвестные поля (как PATCH objectBody) | P2 (input validation; поле не применилось) |
| OBS-06 / P-05 | POST `plannedStartDate:'2026-12-22T10:00:00Z'`→**400**; PATCH того же наряда с той же датой→**200**, сохранено `2026-12-22T10:00:00.000Z` | Единая согласованная проверка дат POST/PATCH | P2 (несогласованность контракта дат) |

Ограничение по OBS-06: это подтверждённая разница парсеров; бизнес-требование о допустимых форматах дат в POST нужно сопоставить с матрицей. По OBS-03 подтверждено фактическое разделение прав; classification P1/P2 оставляем Вере.

## PASS в этом проходе

- P-01a: создание собственного наряда manager-a: 201, status planning, progress0, type PLATE, materialMode our_materials, авто-создано8 stages.
- P-01b: тип COUNTERTOP создаётся, type сохранён.
- P-02a/b: manager-a own GET карточки200; manager-b foreign GET→404 «Наряд не найден».
- P-03a: planning→paused→409 «Этот переход для наряда недоступен».
- P-05: progress25→200; progress101→400; POST invalid date2026-02-30 not separately recorded in final run but parser strict.
- P-06a: our_materials active без materialsReceived→409 «Подтвердите доставку наших материалов партнёру».
- P-06b/P-03b: после подписанного договора и внесённой предоплаты через API: PATCH active+materialsReceived:true→200, status active, materialsReceivedAt установлен.
- P-10: manager-b foreign write→404; technologist non-manager write→403; accountant read→403 (нет projects section/scope); installer→403; director write→200; supply write→200. manager-a own work allowed. Технолог read GET→200; storekeeper/accountant read→403 (фактическая матрица).
- P-04c/d: admin завершает созданный этап→200 completed; повторное изменение completed stage→409.
- P-11 read only: GET `/api/productions/{activePartnerOrder}/mail` supply→200, manager-a→200, messages/unmatched пусто; внешней отправки не выполнялось.

## Артефакты

`docs/uat-08/evidence/`: `uat08_api.py` (основной harness), `uat08-results.json`, `uat08-fixtures.json`, `uat08-console.txt`; `uat08_supplement.py`, `uat08-supplement-results.json`, `uat08-supplement-console.txt`; `uat08-migrate.txt`. SQL read-only; все создания/переходы через API. Harness использует существующий original stand fixture F2 (pipeline/stage/contact) для нового synthetic deal→project; оплата предоплаты через API accountant после подписи договора.

## Не выполнено / почему остановлено

- В протоколе требование при P0/P1 остановить зависимые сценарии. Подтверждены P1 в целостности производственного жизненного цикла (дубли, завершение с pending stages, мутации/удаление завершённого, partner active без подтверждения). Поэтому не продолжались зависимые P-08/P-09 (складские списания/гонки), mail sync/attachment (P-11), P-12 UI, перезапуск/повторная идемпотентность списаний, полная регрессия UAT06/07 и CI-прогон изменённого runtime.
- Код исправлять до получения результатов UAT и согласования отдельного пакета — запрещено; код не менялся. Предварительная классификация дефектов и возможный отдельный OPS-FIX-пакет — после вердикта Веры.
- UAT-08 НЕ PASS/НЕ CLOSED. Финальная приёмка OPS-FIX-02/UAT-07 остаётся на fc7593b.
