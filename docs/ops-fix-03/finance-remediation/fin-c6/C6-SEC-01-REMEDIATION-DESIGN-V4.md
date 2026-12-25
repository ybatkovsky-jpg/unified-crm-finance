# C6-SEC-01 — REMEDIATION DESIGN V4 (FIX-07 authenticity + T19–T22 + atomic cutover)

**Статус:** архитектура на ревью Веры; Implementation/миграции/DB-привилегии HOLD. Product `9dfb5768…` не менялся. V3 Components (FIX-03 column-level grants, FIX-04 trusted receipt path, FIX-05 canonical lock order/RPC, FIX-06 per-stage boundary, T01–T18) сохраняются; V4 добавляет только доверенную привязку аутентифицированного пользователя к DB-вызову и атомарный cutover.

## 1. SEC01-FIX-07 — доверенная привязка actor к DB-вызову

**Проблема:** общий `crm_finance_runtime` + переданный `actorId` не доказывает, что запрос пришёл от этого пользователя; проверка «пользователь существует/имеет роль» позволяет подставить ID другого активного пользователя. `current_user` в SECURITY DEFINER — владелец guard, `SET LOCAL`/session vars подделываются runtime. Обычный actorId из HTTP/body не является доказательством.

**Рекомендуемое решение (вариант A): отдельный trusted auth broker + одноразовый подписанный execution grant.**
- `crm_auth_broker` — отдельный процесс/сервис (другой OS-аккаунт/привилегированный контур), недоступный для изменения/чтения секрета runtime-ролью. Он **не заменяет существующую аутентификацию**: проверяет уже выданную пользовательскую сессию (session JWT/cookie + active session/refresh DB) и живое состояние пользователя/ролей; после успешной проверки выпускает краткоживущий (например ≤30s) одноразовый `ReceiptOperationGrant`.
- Grant (HMAC-SHA-256 ключом, известным только broker и DB guard-функции; runtime ключ не видит) подписывает канонический payload: `iss='crm-auth-broker'`, `aud='finance_receipt_rpc'`, `jti` random unique, `sub=userId`, `sidHash=sha256(sessionId/token digest)`, `operationHash=sha256(canonical payload+commandKey+projectId+stage allocations+amounts+intended endpoint)`, `iat`, `nbf`, `exp`, `keyVersion`. `sub` берётся **только** из проверенной сессии; runtime не может выбрать/изменить actorId. Grant передаётся RPC как единственный authority-context (не `actorId`).
- DB RPC (`SECURITY DEFINER`, owner `crm_payment_receipt_guard`, fixed search_path, ограниченный EXECUTE) не доверяет ни actorId, ни session variables:
  1. Проверяет HMAC подпись grant по guard-owned секрету (таблица/функция недоступна runtime), `aud`, `exp`, `nbf`, `iss`, `keyVersion`; истёкший/чужая подпись/чужая audience → отказ до записей.
  2. В той же tx вставляет `jti` в guard-owned `AuthOperationGrant` (PK jti, sub, sidHash, operationHash, expiresAt, consumedAt) — unique violation = повтор; сверяет `operationHash` с canonical фактическими аргументами RPC (amounts/stage/project/commandKey). Изменённый payload/другой endpoint → отказ.
  3. Блокирует U0 → User row FOR UPDATE и заново проверяет live active/roles/finance permission/project scope; `sub` из grant сравнивается с заблокированным пользователем; `sidHash` должен соответствовать активной сессии. Никакой `actorId` из тела/`SET LOCAL` не используется как authority.
  4. Все записи/журнал/audit фиксируют sub и jti; success COMMIT поглощает jti (replay после commit невозможен). При rollback jti вставка также откатывается: повтор того же ещё не поглощённого grant с тем же operationHash допустим только в рамках новой tx и снова проходит все проверки; изменённый payload/другой session не проходит. Это явно фиксируется как replay-семантика (same grant+same canonical op+same live actor/session; иначе fail).
- **Runtime не может подделать контекст:** секрет HMAC/таблица AuthOperationGrant недоступны runtime (нет SELECT/INSERT/UPDATE; SECURITY DEFINER guard); прямой SQL под runtime не может создать валидный grant; `SET ROLE`/наследуемые гранты/owner bypass исключены FIX-03 и тестами T13/T21. Auth broker доступен runtime только через аутентифицированный запрос сессии; без валидной сессии/при unavailable broker — fail closed.
- **Альтернатива B (не выбираем для текущего пакета):** индивидуальная PostgreSQL-идентичность на каждого CRM-пользователя (per-user DB login roles, короткоживущие credentials/connection pool per user). Гарантия сильная, но требует переработки аутентификации/connection pooling и заметно большего объёма; оставляю как возможное будущее архитектурное решение при отдельном согласовании. Вариант A выбран как минимальный, не переписывающий пользовательскую аутентификацию.

## 2. SEC01-FIX-07 — границы изменений/внедрения

- Требуется отдельный trusted auth broker (новый процесс/сервис или изолированный signer-контур) и согласование инфраструктуры/владельца; это **не входит** в текущий C6-SEC-01 implementation без отдельного GO и не должно незаметно расширяться до полной переработки auth.
- До внедрения broker C6-SEC-01 остаётся OPEN; нельзя считать текущий `actorId` достаточной защитой.
- Implementation этапы: migration/new tables/column privileges/receipt RPC/guard + auth broker integration + T01–T22; изменения `recordPayment`/refund flows на trusted RPC/grant; legacy boundary.
- Auth broker key rotation: keyVersion/current+previous verify window; revoke compromised key отдельным incident process; guard secret в БД не выдаётся runtime.

## 3. Атомарный cutover boundary (FIX-06 + V4)

Нельзя допустить финансовую операцию между снятием opening и установкой boundary:
1. Migration выполняется в одной PostgreSQL транзакции (явно обёрнута; при Prisma migrate — проверить/обеспечить одну tx для всего cutover).
2. В начале tx взять **U0 exclusive** `pg_advisory_xact_lock(hashtext('crm-user-administration'))`, затем **F3 exclusive** `pg_advisory_xact_lock(19261216,45)` — все писатели берут U0/F3 (fresh actor→F3), поэтому они остановлены; reads могут идти, но не меняют.
3. `LOCK TABLE "ProjectPayment" IN SHARE ROW EXCLUSIVE MODE` (или эквивалент, совместимый с writer row locks) / `SELECT ... FROM "ProjectPayment" ORDER BY id FOR UPDATE`; зафиксировать `openingReceivedKopecks = receivedAmount` для каждого stage в `ProjectPaymentReceivedBoundary`; `boundaryAt=statement_timestamp()`, `cutoverVersion=<migration id>`, `verifiedFromStart=false` для существующих (opening может быть0, но legacy history всё равно unverified; true только новые rows после boundary).
4. Создать boundary rows/новые таблицы/триггеры/функции/гранты; установить `received_integrity_version`/migration marker; проверить CHECK/constraints; **commit одной tx**.
5. После commit release U0/F3; все ожидавшие writers идут через protected path и видят boundary. Любая операция до lock — либо уже committed до cutover и включена в opening (но история до boundary unverified), либо ждёт и выполняется после boundary. Gap невозможен. Reads во время cutover могут видеть pre/post snapshot; financial writes не проходят.
6. Rollback migration → boundary не установлен, writers ждут до rollback; схема/данные не частичны (DDL транзакционна в PG; новые triggers/tables создаются в той же tx).
7. После cutover: `currentReceived = openingReceivedKopecks + Σ signed verified deltas after boundary`; INV09/10: historical opening / verifiedFromStart=false → `integrityUnverified=true`; только новые stage opening0 и проверенные ops могут PASS. Старые refund/journal rows не переписываются.

## 4. Дополнение матрицы T19–T22

- **SEC01-T19:** подмена actorId активным пользователем с более высокими правами — RPC принимает только grant с `sub` из проверенной сессии; попытка runtime передать actorId B с сессией/подписанным grant A → signature/sub/operationHash mismatch; финансовые записи отсутствуют; audit не приписывает действие B.
- **SEC01-T20:** повторное использование чужого контекста — same jti после успешного commit → unique/consumed отказ; changed payload/operationHash, другая сессия sidHash, другой aud/endpoint, истёкший grant, grant без jti/exp, попытка replay после rollback с изменённым payload → отказ; same grant+same canonical operation после rollback (ещё не consumed) может выполниться ровно один раз при live actor/session. Audit sub/jti.
- **SEC01-T21:** подделка контекста прямым SQL под runtime — runtime не может SELECT/INSERT secret/AuthOperationGrant, не может сгенерировать валидный HMAC (нет ключа/доступа broker), SET LOCAL/custom GUC/current_user/SET ROLE не даёт authority; fabricated/copied grant от другого actor/operation → invalid signature/operationHash/jti; отказ/no rows; SECURITY DEFINER grant/owner/privilege тест T13 наследование.
- **SEC01-T22:** конкурентный отзыв доступа (роль/user deactivated) после выдачи grant / во время RPC — U0+User row lock сериализует: revocation winner → RPC видит revoked/failed и откатывается (grant не поглощён/не созданы строки); RPC winner → commit до revocation, после revocation grant больше не даёт authority; повторный вызов после revoke → отказ; нет partial/stale authority; audit.
T19–T22 дополняют T01–T18 (V2/V3), все 22 — обязательная матрица приёмки C6-SEC-01.

## 5. Решение/статус

FIN-C.6.1–6.4 CLOSED/приняты earlier; C6-PERF-02 OPEN (Load GO отдельно); C6-SEC-01 OPEN — V4 на ревью; implementation/migration/DB privileges HOLD до приёмки V4 и отдельного согласования владельцем auth-broker/SEC-102-02B. C6-SEC-02/03, SEC-102-02B OPEN; FIN-D.2 HOLD (owner policy); main/merge/deploy/production HOLD.
