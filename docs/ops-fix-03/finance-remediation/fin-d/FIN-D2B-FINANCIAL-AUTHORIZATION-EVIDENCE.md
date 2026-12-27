# FIN-D.2B — финансовая авторизация, первый срез

Product `e5fdd89db9d51bb24d5017064a6d7589efe59c8c` на `wip/fin-sec01-broker`, forward migration 137. Предыдущий FIN-D.2A независимо принят на `64d1614c`. Этот срез создаёт отдельную финансовую авторизацию, без проведения финансовых эффектов.

## Контракт

- Согласование привязано ко всем действующим строкам рекламации, их суммам в копейках, виду и точным основаниям. Исторический операционный APPROVED не является финансовым разрешением. `ClaimSettlement` и неизменяемые `ClaimSettlementLine` сохраняют снимок, версию и канонический запрос.
- Бухгалтер и уполномоченные участники проекта могут подготовить предложение, независимый активный директор утверждает, отклоняет или отзывает утверждение с причиной. VOIDED сохраняет предыдущие метаданные утверждения, освобождает возможность подготовить новое предложение. Согласование не закрывает рекламацию и не меняет финансовые регистры.
- PostgreSQL проверяет источники, принадлежность проекту, суммы и агрегатные ограничения, полный набор строк, хеш запроса, роль и независимость. FIN-C проверяет действующее согласование возврата, реквизиты получателя и доступные остатки/аллокации. Источники проверяются повторно при утверждении, а проведение в будущем обязано проверить их заново под блокировками.
- Отмена рекламации и удаление проекта при SUBMITTED/APPROVED запрещены до независимого решения. U0/F3, блокировки проекта/рекламации и внутренний concurrency fence защищают от гонок; финансовые операции используют Read Committed.
- API `GET/POST /api/claims/:id/settlements` и `POST /api/claims/:id/settlements/:settlementId/approve|reject|void`. Идемпотентность, ожидаемые версии и fresh-session проверяются сервером. Новых прав restricted runtime не добавлено; SEC102 остаётся открытым.

## Ремедиация после независимого ревью

Первоначальная версия была возвращена из-за обхода прикладной валидации при прямом SQL, зависающего SUBMITTED после отмены и отсутствия выхода для устаревшего APPROVED. До первого коммита миграции 137 внесены DB source/aggregate guards, общий канонический хеш, запрет отмены/архивации при активном предложении и независимый VOIDED. История не переписывается.

## Фактические проверки

| Проверка | Результат |
|---|---|
| Prisma validate/generate и migrate deploy 134→137 | PASS |
| Filled upgrade 136→137 с исторической финансовой строкой APPROVED | PASS; сумма 12345, версия 4, четыре события сохранены, PENDING, ноль финансовых авторизаций |
| Direct PostgreSQL `fin-d2b-settlement-authorization-db-verify.ts` | PASS; hash/source/aggregate guards, roles, immutable history, void and cancellation/deletion race |
| Service PostgreSQL `fin-d2b-settlement-service-db-verify.ts` | PASS; actual ORIGINAL revenue, over-limit rejection, FIN-C approval and changed bank details rejection, idempotency, void/replacement, no ledger effects |
| Actual Next development HTTP `fin-d2b-settlement-http-verify.ts` | PASS with cookies/session, account/director permissions, replay, void and cancellation |
| Active ACL manifest | PASS, 10 roles, 77 table grants, 122 column grants, 1 sequence grant, 208 function ACLs, 5 default ACLs, 26 SECURITY DEFINER functions |
| TypeScript | PASS |
| Vitest | 1772 passed, 10 skipped (151 files passed, 7 skipped) |
| GitHub container / build | [Run 52115675976](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52115675976) SUCCESS on e5fdd89d |

## Дополнительная ремедиация 138

Независимый ревьюер обнаружил обход суммарного лимита несколькими различными утверждёнными FIN-C заявками на один этап оплаты или кредит. Коммит `0fb37605242f8e52373493a1e0f43705efb7a454` добавляет проверку совокупного остатка на уровне приложения и PostgreSQL. Несколько заявок на один кредит с освобождением ранее зачтённых сумм требуют единого FIN-C плана, поскольку отдельные неизменяемые планы рассчитаны на один начальный остаток. Отклонение и отзыв сохраняют доступность при изменившихся источниках.

Fresh 0→138 PASS, действительная PostgreSQL проверка превышения и допустимого остатка по общему этапу и кредиту PASS. Прямой SQL отвергает превышение в обеих ситуациях, допустимые предложения проходят независимое утверждение без проводок. ACL 209 функций PASS; TypeScript PASS; полный Vitest 1772 passed / 10 skipped. [CI 52178490569](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52178490569) запущен на новом SHA.

Независимый read-only ревьюер проверил миграцию 138, приложение и тесты на `0fb37605`. Вердикт GO для отдельной финансовой авторизации. Перед проведением остатков и источники необходимо повторно проверить под блокировками в одной атомарной транзакции. Авторизация не резервирует остаток. CI миграции 138 ожидается. Далее типизированные эффекты с FK, отрицательные корректировки и атомарное проведение. Main и production HOLD до финальной регрессии.
