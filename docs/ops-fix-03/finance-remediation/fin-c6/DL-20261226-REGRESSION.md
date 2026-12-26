# FIN-C.6 · проверка платежей 26 декабря 2026

Рабочая ветка `wip/fin-c6-dl-regression`, ревизия `4e73e995fe8fa4ae233d20bc57b136b227c10790`. Локальная проверка исполнителя. Отдельной независимой подписи нет. Утверждение владельца и область работ зафиксированы в D044–D047 и DL-20261226-POSTING.md.

## Изменения и ограничения

- `b9191024` привёл прямые вызовы блокировки финансового периода в репозиториях к порядку U0 перед F3. Закрытие периода и проекта получает исключительную F3 сразу. Для операций монтажа, доставки, закрытия, начисления бонуса и отложенной обработки проверяются актуальные полномочия. Запись очереди читается до блокировки, затем повторно сверяются получатель полномочий и проект под блокировкой строки.
- `e2f0bf43` разрешает один автоматический повтор оплаты с ключом при истечении времени транзакции до первой попытки записи. Повтор начинает новую транзакцию с повторной проверкой прав. Ключ, дата и сумма сохраняются. Без ключа, при иных ошибках и после начала записи автоматический повтор исключён. Для 40P01 проверен явный повтор после отката. Ограничение времени Prisma не увеличено.
- `69f4ae7a` изолирует тесты от AUTH_SECRET и DATABASE_URL. `005c401a` перепроверяет актуальные права на ручные и плановые операции, включая удаление плана и потерю прав администратора. Автор исходной операции сохраняется, в очередь при корректировке передаётся исполнитель корректировки.
- `4e73e995` сверяет повтор двух одинаковых POST с суммой покрытия этапа. Изменённый запрос с тем же ключом должен получить 409. Переплата без ключа должна получить 400 с объяснением.
- Локальная сборка Next.js выполнена в копии на диске D. Копия на диске C не могла разрешить междисковые пути webpack. HTTP на loopback выполнил начало smoke-pilot.mjs до создания спецификации, включая повтор и проверку суммы.
- 17 сценариев PostgreSQL выполнены на отдельных клонах чистой базы со 116 миграциями. Последняя правка после этих сценариев передала actorId в неиспользуемый updateStatus. Старый FIN-C.5.2 ошибочно ожидал возможность прямой выдачи аванса поставщику без согласования на схеме 116. Получен FIN_APPROVAL_REQUIRED. На исторической схеме 109 исходный сценарий прошёл. В актуальную выборку из 17 входят проверки возвратов C5.5.
- Нагрузочный тест измеряет локальную среду. Он не гарантирует время ответа рабочего сервера. Статический тест выявляет прямое использование ключа F3 в API и репозиториях, но не доказывает корректность всех вложенных транзакций и триггеров. Остались аудит прочих путей записи и разделение полномочий при переоткрытии периода. Переход на ограниченную роль БД и FIN-D не выполнялись.

## Результаты локальных команд

```text
npx tsc --noEmit exit=0
npm test exit=0
 Test Files  147 passed | 7 skipped (154)
      Tests  1755 passed | 10 skipped (1765)
   Duration  44.67s (transform 5.60s, setup 0ms, import 31.08s, tests 13.70s, environment 41ms)
✓ Compiled successfully in 47s
  Finished TypeScript in 27.1s ...
✓ Generating static pages using 3 workers (78/78) in 2.5s
Budget permissions, amount, scope, duplicate and concurrent org creation verified.
PILOT_RECEIPT_PASS
close-fin-a-lock-matrix-db-verify.ts.log: FIN_A_LOCK_MATRIX_01_02_03_04_05_06_10 PASS
close-fin-a-lock07-period-close-db-verify.ts.log: FIN_A_LOCK_07 PASS
close-fin-a-lock09-delete-qualification-db-verify.ts.log: FIN_A_LOCK_09 PASS
close-fin-b1-inventory-concurrency-db-verify.ts.log: FIN_B1_INV_CONCURRENCY PASS
close-fin-b1-inventory-valuation-db-verify.ts.log: FIN_B1_INV_BASIC PASS
close-fin-b2-delivery-db-verify.ts.log: FIN_B2_DELIVERY PASS
close-fin-b2-partial-receipt-db-verify.ts.log: FIN_B2_PARTIAL_DIRECT PASS
close-fin-b3-wip-db-verify.ts.log: FIN_B3_WIP_DB PASS
close-fin-b5-release-db-verify.ts.log: FIN_B5_2_DB PASS
close-fin-c55-client-refund-db-verify.ts.log: FIN_C55R_DB PASS
close-fin-c55-supplier-refund-remediation-db-verify.ts.log: FIN_C55SR_DB PASS
close-fin-c6-3-lifecycle-db-verify.ts.log: FIN_C6_3_LIFECYCLE PASS
close-fin-r01-cost-recognition-db-verify.ts.log: COST_DB_VERIFY SUMMARY pass=19 fail=0
close-fin-r01-designer-bonus-db-verify.ts.log: BONUS_DB_VERIFY SUMMARY pass=18 fail=0
close-fin-r01-revenue-recognition-db-verify.ts.log: R01_DB_VERIFY SUMMARY pass=19 fail=0
close-fin-r03-auto-earn-concurrency-db-verify.ts.log: AUTO_DB_VERIFY PASS exactly one OPEN accrual after concurrent sign+payment
close-fin-r03-installation-concurrency-db-verify.ts.log: AUTO12_VERIFY PASS stored cost equals one posted cost and cannot be rewritten after completion
FIN_C6_PERF02_MIXED START c6perf02x-1798260777110
DL mismatched refund rejected, snapshot unchanged
Raw query failed. Code: `40P01`. Message: `ERROR: deadlock detected
DL rollback verified, retrying same key in mixed batch
PERF02_MIXED_JOBS receipts=4 refunds=4 sign_with_WIP=4 total=12 only=all selected=12
PERF02_MIXED_RESULT elapsedMs=2086 outcome={"receipt":{"ok":4,"fail":0},"sign":{"ok":4,"fail":0},"refund":{"ok":4,"fail":0}} incomeTx=8 refundDocs=4 revenue=4000000 costByLocation=[{"l":"WIP","s":"0"},{"l":"COGS","s":"1600000"}]
DL revoked actor rejected for five postings, close/reopen and outbox. Restored actor drained once.
DL manual and planned payments reject revoked roles and stale administrator override
FIN_C6_PERF02_MIXED COMPLETE per-row checks and replay PASS
FIN_C6_PERF02_RECORD START c6perf02r-1798261412447
C6_PERF02_u0_KEYED_CONTENTION_MS=7028
C6_PERF02_RECORD_U0_P2028_AFTER_6266MS_ROLLBACK_NO_PARTIAL_SAME_KEY_RETRY_ONCE_PASS
C6_PERF02_f3_KEYED_CONTENTION_MS=6298
C6_PERF02_RECORD_F3_P2028_AFTER_6257MS_ROLLBACK_NO_PARTIAL_SAME_KEY_RETRY_ONCE_PASS
C6_PERF02_RECORDPAYMENT_U0_F3_P2028_ROLLBACK_RETRY_DIAGNOSTIC_PASS
FIN_C6_PERF02_RECORD PASS
FIN_C6_PERF02_MATRIX START c6perf02m-1798261444632 NS=1,2,4,5,6,7,8,10,20,50
PERF02_MATRIX profile=SAME N=1 run=1 ok=1 fail=0 totalMs=212 okLat={"min":212,"p50":212,"p95":212,"max":212,"avg":212} failLat=null
PERF02_MATRIX profile=SAME N=1 run=2 ok=1 fail=0 totalMs=47 okLat={"min":47,"p50":47,"p95":47,"max":47,"avg":47} failLat=null
PERF02_MATRIX profile=SAME N=1 run=3 ok=1 fail=0 totalMs=45 okLat={"min":45,"p50":45,"p95":45,"max":45,"avg":45} failLat=null
PERF02_MATRIX profile=SAME N=2 run=1 ok=2 fail=0 totalMs=187 okLat={"min":54,"p50":54,"p95":54,"max":187,"avg":121} failLat=null
PERF02_MATRIX profile=SAME N=2 run=2 ok=2 fail=0 totalMs=86 okLat={"min":39,"p50":39,"p95":39,"max":86,"avg":63} failLat=null
PERF02_MATRIX profile=SAME N=2 run=3 ok=2 fail=0 totalMs=80 okLat={"min":43,"p50":43,"p95":43,"max":80,"avg":62} failLat=null
PERF02_MATRIX profile=SAME N=4 run=1 ok=4 fail=0 totalMs=346 okLat={"min":48,"p50":84,"p95":215,"max":346,"avg":173} failLat=null
PERF02_MATRIX profile=SAME N=4 run=2 ok=4 fail=0 totalMs=142 okLat={"min":40,"p50":75,"p95":109,"max":142,"avg":92} failLat=null
PERF02_MATRIX profile=SAME N=4 run=3 ok=4 fail=0 totalMs=135 okLat={"min":41,"p50":74,"p95":102,"max":135,"avg":88} failLat=null
PERF02_MATRIX profile=SAME N=5 run=1 ok=5 fail=0 totalMs=648 okLat={"min":38,"p50":160,"p95":193,"max":648,"avg":234} failLat=null
PERF02_MATRIX profile=SAME N=5 run=2 ok=5 fail=0 totalMs=175 okLat={"min":37,"p50":102,"p95":135,"max":175,"avg":104} failLat=null
PERF02_MATRIX profile=SAME N=5 run=3 ok=5 fail=0 totalMs=180 okLat={"min":34,"p50":103,"p95":147,"max":180,"avg":107} failLat=null
PERF02_MATRIX profile=SAME N=6 run=1 ok=6 fail=0 totalMs=276 okLat={"min":38,"p50":98,"p95":154,"max":276,"avg":127} failLat=null
PERF02_MATRIX profile=SAME N=6 run=2 ok=6 fail=0 totalMs=179 okLat={"min":33,"p50":89,"p95":152,"max":179,"avg":106} failLat=null
PERF02_MATRIX profile=SAME N=6 run=3 ok=6 fail=0 totalMs=197 okLat={"min":36,"p50":116,"p95":170,"max":197,"avg":122} failLat=null
PERF02_MATRIX profile=SAME N=7 run=1 ok=7 fail=0 totalMs=308 okLat={"min":32,"p50":129,"p95":187,"max":308,"avg":138} failLat=null
PERF02_MATRIX profile=SAME N=7 run=2 ok=7 fail=0 totalMs=201 okLat={"min":34,"p50":122,"p95":175,"max":201,"avg":120} failLat=null
PERF02_MATRIX profile=SAME N=7 run=3 ok=7 fail=0 totalMs=201 okLat={"min":38,"p50":117,"p95":175,"max":201,"avg":119} failLat=null
PERF02_MATRIX profile=SAME N=8 run=1 ok=8 fail=0 totalMs=1416 okLat={"min":31,"p50":116,"p95":196,"max":1416,"avg":278} failLat=null
PERF02_MATRIX profile=SAME N=8 run=2 ok=8 fail=0 totalMs=241 okLat={"min":41,"p50":124,"p95":214,"max":241,"avg":141} failLat=null
PERF02_MATRIX profile=SAME N=8 run=3 ok=8 fail=0 totalMs=252 okLat={"min":34,"p50":124,"p95":217,"max":252,"avg":141} failLat=null
PERF02_MATRIX profile=SAME N=10 run=1 ok=10 fail=0 totalMs=356 okLat={"min":67,"p50":156,"p95":251,"max":356,"avg":174} failLat=null
PERF02_MATRIX profile=SAME N=10 run=2 ok=10 fail=0 totalMs=246 okLat={"min":52,"p50":128,"p95":224,"max":245,"avg":142} failLat=null
PERF02_MATRIX profile=SAME N=10 run=3 ok=10 fail=0 totalMs=299 okLat={"min":50,"p50":140,"p95":272,"max":299,"avg":162} failLat=null
PERF02_MATRIX profile=SAME N=20 run=1 ok=20 fail=0 totalMs=526 okLat={"min":307,"p50":311,"p95":496,"max":525,"avg":357} failLat=null
PERF02_MATRIX profile=SAME N=20 run=2 ok=20 fail=0 totalMs=577 okLat={"min":364,"p50":369,"p95":551,"max":577,"avg":414} failLat=null
PERF02_MATRIX profile=SAME N=20 run=3 ok=20 fail=0 totalMs=555 okLat={"min":341,"p50":346,"p95":529,"max":554,"avg":391} failLat=null
PERF02_MATRIX profile=SAME N=50 run=1 ok=50 fail=0 totalMs=1549 okLat={"min":1170,"p50":1185,"p95":1316,"max":1549,"avg":1205} failLat=null
PERF02_MATRIX profile=SAME N=50 run=2 ok=50 fail=0 totalMs=1727 okLat={"min":1210,"p50":1223,"p95":1641,"max":1726,"avg":1287} failLat=null
PERF02_MATRIX profile=SAME N=50 run=3 ok=50 fail=0 totalMs=1615 okLat={"min":1329,"p50":1342,"p95":1491,"max":1614,"avg":1362} failLat=null
PERF02_MATRIX profile=CROSS N=4 run=1 ok=4 fail=0 totalMs=250 okLat={"min":38,"p50":138,"p95":165,"max":250,"avg":148} failLat=null
PERF02_MATRIX profile=CROSS N=4 run=2 ok=4 fail=0 totalMs=119 okLat={"min":31,"p50":61,"p95":92,"max":119,"avg":76} failLat=null
PERF02_MATRIX profile=CROSS N=4 run=3 ok=4 fail=0 totalMs=113 okLat={"min":31,"p50":59,"p95":86,"max":113,"avg":72} failLat=null
PERF02_MATRIX profile=CROSS N=8 run=1 ok=8 fail=0 totalMs=227 okLat={"min":32,"p50":115,"p95":200,"max":227,"avg":130} failLat=null
PERF02_MATRIX profile=CROSS N=8 run=2 ok=8 fail=0 totalMs=277 okLat={"min":35,"p50":169,"p95":249,"max":276,"avg":176} failLat=null
PERF02_MATRIX profile=CROSS N=8 run=3 ok=8 fail=0 totalMs=232 okLat={"min":34,"p50":117,"p95":203,"max":232,"avg":132} failLat=null
PERF02_MATRIX_SUMMARY profiles=36 failedRuns=0
FIN_C6_PERF02_MATRIX COMPLETE
```

## Дополнительные исправления

- `bb43609e` устраняет повторное включение выплаты дизайнеру в отчёт о затратах. Связь с исходным бонусом проверяется через обязательство и событие затрат. Тесты покрывают полную оплату, частичные выплаты, чужой бонус и иной отчётный период.
- `6cb953be` обновляет пилотный заказ с распределением затрат и проверками фактической выплаты.
- CI 51904474501 дошёл до выплаты дизайнеру и обнаружил, что банковская оплата не классифицировалась как клиентское поступление.
- `37a26f03c1b6f09d77ea07c8701cbec4eb3bbc07` создаёт документ CLIENT_RECEIPT и команду при проведении входящей банковской операции, учитывает ранее зачтённый аванс, относит превышение на кредит клиента, повторно проверяет роль и запускает начисление бонуса. Две одновременные сверки 3,04 рубля дали один документ, 3 рубля на этапе и кредит 4 копейки. Старый банковский идентификатор разрешён для исторического повтора. Историческая классификация банковских поступлений требует сверки FIN-E.
- TypeScript и Vitest на новых изменениях прошли (1756 успешных, 10 пропущено). Смешанный сценарий на PostgreSQL прошёл. CI 51905130803 запущен, итоговая приёмка ещё не завершена.

CI 51905130803: сборка контейнера, TypeScript и Vitest прошли. Пилот завершил первый заказ с выплатой и перешёл к исторической проверке задолженности E02-03. Ожидание долга по незаработанному бонусу противоречило OD-03. Коммит 397b5c47 исправляет это ожидание. Запущен CI 51905773790. Локальная production-сборка кода 37a26f03 также завершилась с кодом 0.

CI 51905773790 и 51906301030: последующие исторические проверки E02-05 ожидали сообщение о закрытом периоде при более раннем отказе по неизменяемости проведённых затрат и отсутствию права на бонус. Исправлены ожидания с сохранением 409 и проверок состояния. CI 51906455468 прошёл E02-04 банковские подтверждения, переплату 0,04 и дошёл до гонки закрытия периода. Коммит 90116870 проверяет ожидание блокировки от конкретного backend PID, поскольку собственная блокировка пользователя может предшествовать F3. Запущен CI 51907140841.

CI 51907140841 прошёл E02-05 (включая гонки закрытия периода) и E03, затем остановился в старой E04-01: Prisma WarehouseTransaction.findUnique больше не принимает purchaseRequestItemId как уникальный ключ после введения частичных поставок. Кроме того, прежний запрос не передавал количество, стоимость и Idempotency-Key. Коммит b9ed322e обновляет начало E04-01 с реальной оценённой начальной поставкой и проверкой числа движений. Новый CI 51907845146 запущен. E04 и дальнейшие проверки, независимая финальная приёмка и консолидация остаются открытыми.

CI 51907845146: E04-01 успешно прошёл до проверки старого текста примечания, включая новую оценённую поставку, контроль RBAC и одновременную приёмку. 6135b20e заменяет проверку текста на связь PurchaseItemReceipt с движением, количество 2,5 и 5000 копеек. fd1e8e02 дополнительно обновляет сценарий конкуренции DIRECT/DELIVERY: существующая оценённая карточка, заполненный payload, проверка частичной связанной поставки на три единицы. CI 51908536814 запущен. Приёмка этих дополнительных изменений ожидается; этап 1 остаётся открытым.

CI 51908826154 прошёл E04-01, INVOICE-LINK, SEC-RECEIPT и остановился на POST закупочной заявки: сериализация новых BigInt полей ломала JSON и транзакционный снимок повтора. 13d85bc9 исправляет сериализацию точных целых чисел в десятичные строки в API закупок и в снимке идемпотентности. Unit-тест проверяет число выше Number.MAX_SAFE_INTEGER. На PostgreSQL повтор создания заявки возвращает тот же сериализованный результат и одну строку заявки. Повтор смешанного финансового сценария прошёл. TypeScript exit 0, Vitest 1757 passed / 10 skipped. CI 51943826596 запущен.

Локальная сборка 13d85bc9 прошла. На чистом стенде HTTP создание закупки, повтор, чтение карточки и списка подтвердили строковые точные поля и отсутствие дублей (PILOT_PURCHASE_JSON_PASS).

CI 51943826596 прошёл закупки и дошёл до E05-02. Обнаружен регресс полномочий подписания: старое правило разрешало владельцу проекта подписывать акт, усиление C6 ошибочно требовало финансовую роль и возвращало HTTP 500 при отказе. 4293588c сохраняет исходную область доступа через актуальную роль, перед финансовой транзакцией U0/User/F3. Фоновое начисление от нефинансового подписанта допускается при доказанной подписи исходного акта, актуальной роли и области проекта, а не для произвольной заявки. На PostgreSQL проверены отказ после отзыва роли, запрет чужого акта и ровно одно начисление после собственной подписи. Ошибки 403 преобразуются в соответствующий HTTP-код. 1757 тестов пройдены, 10 пропущено, TypeScript exit 0. Повтор 17 актуальных сценариев PostgreSQL прошёл. a2a3b440 обновляет E05-04/05 на положительный полностью оплаченный договор с заработанным бонусом и фактическое ожидание блокирующего backend. CI 51945066095 запущен.

CI 51945066095 прошёл полный пилот (PASS, включая E05-05 гонки выплаты/закрытия, E06 и маржу 25%), затем SQL test-financial-retention.sql успешно проверил неизменяемость финансовой истории. Остановился на preflight старой модели. ebc79e0e добавляет отдельную диагностику v2 для актуальной схемы: исходные переплаты исключаются из наличного покрытия этапов, прямые возвраты уменьшают полученную сумму, остаток зачёта учитывается для статуса, зачтённый аванс в оплате счёта. Все 30 проверок сохранены; preflight v1 сохранён для старых схем. На локальной PostgreSQL чистый диагностический результат: schema=2 blockers=0 checks=30. pg_dump/pg_restore дал идентичный JSON; искусственный orphan approval в восстановленном экземпляре обнаружен (count=1).

В одном прогоне mixed-load 12 операций два возврата завершились ошибкой допуска транзакции P2028, остальные 10 проведены. Сохранён отрицательный лог preflight-fin-c6-perf02-mixed-load.ts.log. e311a872 ограничивает автоматический повтор возврата одним случаем P2028 с текстом unable to start, когда callback ещё ни разу не вызван; проверены обе ветви unit-тестами. После изменения три холодных mixed прогона 12/12 (3388, 2593, 2594 ms), матрица 36 профилей без ошибок, TypeScript exit 0 и Vitest 1759 passed / 10 skipped. CI 51946491330 запущен. Этап 1 до его завершения остаётся открытым.

CI 51946491330 на ebc79e0e4b74c62fc7b879b1851304e96792d41f завершился SUCCESS, job smoke включает контейнерную сборку, TypeScript/Vitest, полный пилот, удержание истории, preflight, backup/restore и проверку обнаружения повреждения. dependency-evidence и legacy-upgrade SKIPPED по условиям ветки. Первый этап принят в текущем чате по результатам локальной проверки и зелёного CI. Отдельная независимая подпись исполнителя/контролёра недоступна, она не имитировалась. Предыдущий P2028 сохранён; эксплуатационная производительность остаётся отдельной частью финальной интеграционной проверки. C6-SEC-01/02/03 и SEC-102-02B открыты. Владелец уже разрешил изолированную реализацию V5. Следующая рабочая ветка wip/fin-sec01-broker от этого кандидата.
