# C6-SEC-02B — Auth/admin/approval writers: аудит и проект защиты

**Дата:** 2026-12-27 (Vladivostok). **Статус:** DESIGN DRAFT на независимом ревью Веры; продуктовый код SEC02-B, миграции и change grants **не начинались**. Этот документ — только B01-инвентаризация и предложение к обсуждению.
**База:** product `7c51726e6f429db4cecf1f9f18365589410279f1` (`wip/fin-sec01-broker`), evidence `c3774dbf63e7b61061d00a01b5283eec874218ae` (включает `VERA-ACCEPTANCE-C6-SEC-02A.md`).
**Основание:** вердикт Веры 2026-12-27: SEC02-A PASS WITH CONDITIONS; SEC02-B Design GO; продуктовый код B — после ревью дизайна. Условия A-R01–A-R05 обязательны до SEC01 Final; A-R06 (runtime SELECT на RefreshToken) — P0 этого пакета. Main/merge/deploy/production — HOLD; owner D046–D047 разрешает только изолированный стенд.

## 1. Рекомендуемое решение (кратко)

**Не переписывать заново сложную финансовую валидацию согласований в PL/pgSQL и не давать web-runtime write-права на auth/admin/approval таблицы.** Рекомендуется:

1. **Trusted Governance Service** — отдельный внутренний HTTP-процесс (не web-runtime и не процесс, хранящий private signing key). Он принимает узкий набор типизированных команд, сам проверяет ES256-сессию публичным ключом и живую сессию в БД, выводит `actorId` только из сессии и выполняет команду через **отдельный PostgreSQL login** `crm_governance_svc`. Сервис переиспользует уже проверенные репозитории/формулы (`finance-approvals`, `approvals`, `payment-fingerprint`, `assignPublishedPrograms`) с исправлением порядка блокировок и свежей авторизации. Прямой DML для web-runtime отсутствует, поэтому web-код не может назначить роль или вставить согласование SQL-запросом даже при инъекции.
2. **`crm_identity_guard` (NOLOGIN, NOINHERIT) — только для высокочастотного чтения/блокировки сессии.** Runtime лишается SELECT на `RefreshToken`; вместо этого получает EXECUTE на `resolve_session(token_digest)` и `lock_session(token_digest)` (минимальный возврат: id/email/name/roleCodes/sid/expiry). Это закрывает A-R06/B05 без HTTP-вызова на каждом запросе. `getSessionForUpdate` сохраняет смысл блокировки через `lock_session`.
3. **Database invariants остаются в БД:** существующие триггеры `ApprovalRequest` уже проверяют binding/SoD/terminal immutability для `supplier_advance`/`client_refund`; добавить недостающее для `payment` (см. решение D1), запретить TRUNCATE `AuditLog`, сделать audit обязательным в той же транзакции и выдать право записи только trusted-ролям. Никакой «тихий» `.catch(() => undefined)` для аудита критичных действий.
4. **Канонический lock order** один для web/trusted-finance/service: `U0 exclusive → User rows by id FOR UPDATE → RefreshToken rows by id FOR UPDATE → F3 shared (только финансовые approvals/invoice) → domain locks → write → audit → COMMIT`. Детали в §6.

**Почему не чистый SQL-RPC для всего.** В `finance-approvals.ts` ~860 строк, `learning.assignPublishedPrograms` создаёт Task/Notification/LearningAssignment, generic approvals создают уведомления; перенос этих формул и побочных эффектов в PL/pgSQL создаст дубль финансовых правил и большой риск расхождения. V5 уже допускает trusted-контур с отдельным DB login (trusted issuer). Мы сохраняем эту модель, но добавляем второй изолированный trusted-process с более узким набором команд. Альтернатива «только SECURITY DEFINER RPC для approvals/admin» описана в §9; если Вера выберет её, объём и риски будут существенно выше.

## 2. B01 — инвентаризация всех runtime-писателей auth/admin/approval

Область: production `apps/web/src`, без тестов, seed и одноразовых `scripts/fin-*`/`opsfix*` (они используют привилегированное подключение и не являются runtime-путями). Поиск по всем Prisma-вызовам `user/userRole/role/refreshToken/approvalRequest.(create|update|delete|upsert)` и raw SQL.

### 2.1. Сессии и вход

| Путь | Файл/строки | Что пишет | Текущая проблема / целевое состояние |
|---|---|---|---|
| Trusted login (trusted mode) | `server/finance-auth-broker/trusted-session-issuer.ts:28-58` | SELECT User (включая passwordHash), UPDATE `User.lastLoginAt`, INSERT `RefreshToken` | Уже доверенный отдельный процесс/роль `crm_trusted_session_issuer`; сохранить как единственный путь создания сессии и изменения login-полей. Не давать эти права runtime/service. |
| Legacy login fallback | `app/api/auth/login/route.ts:38-49, 86-90` | `user.updateMany(lastLoginAt)`, `refreshToken.create` | Оставить только для pre-cutover/dev. После активации нового cutover runtime не имеет прав; route обязан fail-closed (503/401), не молча падать SQL-ошибкой. |
| Logout | `app/api/auth/logout/route.ts:7-15` | `refreshToken.updateMany(revokedAt)` по sid/sub/token hash | Сейчас после SEC01 runtime не имеет UPDATE → logout сломан. Перенести в governance service `/session/logout` (или отдельный SECURITY DEFINER `logout_session(token_digest)`); отзывать только точное совпадение sid+user+digest, идемпотентно. |
| Runtime session reads | `lib/auth/session.ts:39-66` | SELECT RefreshToken/User/UserRole/Role | Заменить RefreshToken-часть на `crm_identity_guard.resolve_session(digest)`; иначе после B05 сломается каждая страница (`proxy.ts:14`). `getSessionForUpdate` (стр.34-43) — на `lock_session(digest)`. |
| Session authority broker | `server/finance-auth-broker/session-authority.ts:39-51` | SELECT RefreshToken/User/UserRole/Role | Доверенный read-only `crm_finance_auth_broker`; сохранить минимальные column grants. Не давать ему DML. |

### 2.2. Пользователи, роли, административный аудит

| Путь | Файл/строки | Что пишет | Текущая проблема / целевое состояние |
|---|---|---|---|
| Создание пользователя | `app/api/users/route.ts:51-103` | INSERT User + вложенные UserRole; затем `assignPublishedPrograms` (Task, Notification, LearningAssignment, AuditLog) в той же Prisma tx | Проверка актора `hasLiveLeadership` не блокирует строку актора; runtime после cutover не имеет INSERT прав. Перенести в service-команду `user.create` с U0→actor User FOR UPDATE→target/полная валидация; сервисный DB login — единственный с INSERT. |
| Изменение пользователя | `app/api/users/[id]/route.ts:14-69` | UPDATE User (`email,name,isActive,passwordHash`), DELETE/INSERT UserRole, UPDATE RefreshToken.revokedAt; `assignPublishedPrograms` | Аналогично: service-команда `user.update`; никакой actorId/роль из тела; свежие роли под U0/U1; отзыв сессий в той же tx. |
| Удаление (soft-delete) | `app/api/users/[id]/route.ts:70-86` | UPDATE User (`deletedAt,isActive=false`), UPDATE RefreshToken.revokedAt | service-команда `user.delete`; запрет self-delete и последнего активного admin/director; аудит. |
| Определения ролей | `prisma/seed.ts:79-103`; `/api/roles` writer-маршрутов нет | seed upsert Role/User/UserRole | Внешний bootstrap только привилегированным подключением; runtime получает только SELECT id,code. B03 относится к назначениям UserRole, не к переименованию Role. |
| Аудит админ-действий | сейчас отсутствует для users; finance-approvals пишет `auditLog.create(...).catch(()=>undefined)` (`finance-approvals.ts:454-460,512-522,696-703,764-771,804-810`) | INSERT AuditLog | Сделать обязательным в той же tx; ошибка audit откатывает действие. Добавить действия user/service в AuditLog; запретить TRUNCATE. Никогда не писать passwordHash/токены/полные персональные данные. |

### 2.3. ApprovalRequest

| Операция | Код | Текущее поведение / проблема | Целевой защищённый путь |
|---|---|---|---|
| Создать `payment` | `lib/db/approvals.ts:50-129`, API `app/api/approvals/route.ts:73-88` | Блокирует Invoice, считает fingerprint, вставляет pending; уведомляет admin/director. Нет U0/User lock/fresh actor; `requestedBy` приходит аргументом (route берёт из session). | service `approval.create {kind:'payment'}` с actor из session; U0→actor lock→F3→Invoice→Counterparty share→insert/notification→audit. |
| Создать `supplier_advance` | `lib/db/finance-approvals.ts:662-706` | `lockFreshActorForUpdate`→F3→Project FOR UPDATE→binding→insert→audit best-effort. | service `approval.create {kind:'supplier_advance'}`; сохранить точный `supplierAdvanceBinding` + SHA-256; сервис — единственный writer, fresh director не нужен (создатель — finance officer). |
| Создать `client_refund` v1/v2 | `finance-approvals.ts:411-525` (legacy 421-463, v2 465-525) | То же; recipient/plan binding и fingerprint; audit best-effort. | service `approval.create {kind:'client_refund', ...}`; сохранить обе формулы; проверки live credit/stage/recipient. |
| Решение по `supplier_advance`/`client_refund` | `finance-approvals.ts:729-773` | U0→actor User lock→F3→Project→ApprovalRequest; только active director; self-decision запрещён; binding revalidated; audit best-effort. | service `approval.decide`; повторять fresh проверку после блокировок; audit обязательный. |
| Решение по legacy `payment` | `approvals.ts:175-234`, API `decide/route.ts:37-50` | Только `getSession`+isAdminOrDirector; внутри `approvals.decide` нет U0/actor lock; DB-триггер SoD к `payment` не применяется; потенциальное самосогласование admin/director. | service `approval.decide` с тем же каноническим lock order; для payment — active admin/director; **см. D1 о SoD**. |
| Отзыв финансового approval | `finance-approvals.ts:777-813` | U0→actor lock→F3→Project→ApprovalRequest; director или requester(pending); audit best-effort. | service `approval.revoke`; terminal → отказ без изменений. |
| Открытие счёта заново | `lib/db/invoices.ts:336-357` | Внутри tx: F3→Invoice→перевод pending/approved payment→revoked→audit. Нет U0/actor lock в самом методе; route-обёртка должна дать service fresh actor. | service `invoice.reopen` (или отдельная команда approval); U0→actor→F3→Invoice→approvals→audit одной tx. |
| Потребление approval при выплате/возврате | `finance-credits.ts:146,294`; `finance-supplier-credits.ts:60` | UPDATE ApprovalRequest approved→consumed. В защищённом SEC01-контуре возвраты потребляются внутри receipt guard RPC; старые runtime-репозитории без DML работать не могут. | **Не менять consumption-контракт SEC01:** receipt guard остаётся единственным, кто переводит approved→consumed для refund RPC. Для `supplier_advance`/legacy payment consumption — отдельная команда/guard-путь, см. §5; нельзя обходить триггеры и rebinding. |

Других production-писателей в `User`, `UserRole`, `Role`, `RefreshToken`, `ApprovalRequest` не найдено. Чтение approval (GET, отчётность, payment readiness) не является writer-ом и остаётся за runtime, пока отдельный RLS-дизайн не потребуется.

## 3. Целевые trust boundaries и роли

| Компонент / роль | Тип | Что может | Чего не может |
|---|---|---|---|
| `crm_finance_runtime` (web login наследует её) | NOLOGIN, INHERIT; login-роль runtime отдельно | SELECT необходимых read-моделей (`ApprovalRequest`, `Role`, `UserRole`, ограниченные колонки User); EXECUTE `resolve_session`/`lock_session`; существующие SEC01/RPC права | INSERT/UPDATE/DELETE auth/admin/approval таблиц; SELECT `RefreshToken` после B05; SELECT passwordHash; SET ROLE в trusted-роли |
| `crm_trusted_session_issuer` | NOLOGIN NOINHERIT; trusted issuer login наследует | проверка пароля (passwordHash), login-bookkeeping `lastLoginAt`, INSERT RefreshToken, чтение ролей | не управляет ролями, не согласовывает, не читает чужие сессии вне login lookup |
| `crm_finance_auth_broker` | read-only trusted broker | проверка сессии/JWT grant, регистрация operation grant | никакого DML User/UserRole/Approval/RefreshToken |
| `crm_payment_receipt_guard` | NOLOGIN trusted finance guard | существующие receipt/bank/refund RPC, UPDATE ApprovalRequest только consumption-колонок, AuditLog insert в RPC | не управляет пользователями/ролями; не создаёт/не решает approvals в рекомендуемом варианте |
| `crm_identity_guard` (новый) | NOLOGIN NOINHERIT, владелец session-read функций | SELECT User(id,email,name,isActive,deletedAt), UserRole, Role(id,code), RefreshToken(id,userId,token,revokedAt,expiresAt); SECURITY DEFINER `resolve_session`, `lock_session`; UPDATE RefreshToken.revokedAt только в lock/logout при необходимости | никакого INSERT/DELETE User/UserRole/ApprovalRequest; не читает passwordHash; не назначает роли |
| `crm_governance_svc` (новый) | LOGIN role только для trusted governance process; пароль вне repo/runtime | EXECUTE service commands; выданные колонками DML на User/UserRole/RefreshToken/ApprovalRequest/AuditLog и вспомогательные read-таблицы; read User/RefreshToken для аутентификации | не superuser/createdb/createrole; не может менять Role; никакого доступа из web-runtime к его паролю/роли |
| trusted-governance-process | отдельный OS/container процесс (цель) | принимает только allowlisted HTTP RPC, проверяет ES256 сессию публичным ключом и живой статус в БД; владеет DB login `crm_governance_svc` | не хранит private signing key/HMAC material; не логирует токены/пароли; недоступен напрямую пользователям |
| PUBLIC | — | нет EXECUTE на guard SECURITY DEFINER функций; нет CREATE на public; default EXECUTE для новых guard-функций revoked | — |

**Матрица runtime до/после SEC02-B (цель):**

| Таблица | Сейчас после SEC01/02A | После SEC02-B |
|---|---|---|
| `User` | SELECT id,email,name,isActive,deletedAt | без изменений (плюс никакого passwordHash) |
| `UserRole`, `Role` | SELECT | без изменений (readonly для RBAC/UI); никаких DML |
| `RefreshToken` | SELECT (A-R06) | **никого из runtime: 0 прав**; только функции сессии и trusted issuer/broker/service |
| `ApprovalRequest` | SELECT | SELECT для чтения; DML отсутствует (уже нет) |
| `AuditLog` | нет прав | нет прав; INSERT только trusted-сервисов/guard |
| `LearningAssignment`, `Task`, `Notification`, `LearningProgram` | DML отсутствует у runtime | не добавлять runtime; выдавать только `crm_governance_svc` для существующих побочных эффектов service |

## 4. Предлагаемые RPC

### 4.1. PostgreSQL session RPC — `crm_identity_guard` (SECURITY DEFINER, владелец NOLOGIN)

- `resolve_session(p_token_digest text) RETURNS TABLE(user_id text, email text, name text, role_codes text[], sid uuid, expires_at timestamptz)`
  Возвращает строку только при существующем `RefreshToken.token = digest`, `revokedAt IS NULL`, `expiresAt > clock_timestamp()`, активном `User`, непустых ролях. Никаких hash/metadata наружу. Runtime всё так же локально проверяет ES256 подпись публичным ключом (`verifySession`) и передаёт **sha256(raw cookie)**; БД повторно проверяет живой bearer.
- `lock_session(p_token_digest text) RETURNS TABLE(...)`
  То же после U0 + User (actor) FOR UPDATE + RefreshToken(actor) FOR UPDATE; вызывается внутри существующей внешней Prisma tx как замена `getSessionForUpdate`. Возвращает только минимальные поля; не даёт DML.
- `logout_session` не обязателен в SQL: logout можно отправить в governance service `/session/logout` (единый writer). Если оставляем SQL-вариант — только UPDATE `revokedAt` у строки, точно совпадающей с digest, U0→User→RefreshToken, идемпотентно; не принимать произвольные sid/user.
- EXECUTE: только `crm_finance_runtime` (для первых двух) и `crm_governance_svc` при необходимости. PUBLIC — нет.

### 4.2. Trusted Governance HTTP RPC — отдельный сервис

Общие правила: `Authorization: Bearer <session JWT>` (не в body/логах); actorId и его роли только из проверенной живой сессии; `requestId`/idempotency для мутаций; строгая whitelisted схема входа; `Cache-Control: no-store`; ответы только коды/поля DTO; тело ≤64 KiB; rate limit на актор/IP; ошибки не содержат SQL/секретов. Сервис проверяет подпись публичным ключом (ES256) и живой токен через БД (U0/U1 при мутации). Runtime-маршруты остаются валидаторами UX, но не источником полномочий.

| RPC (HTTP POST) | Вход | Кто по живой БД | Транзакция / результат |
|---|---|---|---|
| `/session/logout` | Bearer token | владелец сессии | U0→User→RefreshToken; revoke только exact digest; идемпотентно 200 |
| `/governance/user/create` | email, name, password (≥4≤72 UTF-8), roleCodes[] | active admin или director | U0→actor User lock→проверка live roles→проверка ролей/уникальности→INSERT User+UserRole→assignPublishedPrograms→audit→commit; 201/409/403 |
| `/governance/user/update` | targetId, patch whitelist {email,name,isActive,password,roleCodes} | active admin/director | U0→actor+target User locks (id order)→проверка live roles→last-leadership guard→UPDATE/замена UserRole→revoke target RefreshToken rows при email/password/роль/isActive=false→learning side-effect→audit→commit |
| `/governance/user/delete` | targetId | active admin/director; не self | U0→actor+target locks→last-leadership guard→soft-delete (`deletedAt`, `isActive=false`)→revoke sessions→audit, идемпотентно/404 |
| `/governance/approval/create` | discriminator `kind`: `payment` (invoiceId, comment), `supplier_advance` (projectId,counterpartyId,amount,description,comment), `client_refund` (v1/v2 plan) | активная сессия; policy ниже | U0→actor lock→F3 shared→domain locks→recompute binding/fingerprint→INSERT pending ApprovalRequest→notifications/audit→commit |
| `/governance/approval/decide` | approvalId, decision `approved/rejected`, comment | active director для financial types; active admin/director для payment (D1) | U0→actor lock→F3→Project/Invoice/ApprovalRequest locks→recompute binding/fingerprint→SoD→UPDATE decision→audit→commit; conflict если уже решено |
| `/governance/approval/revoke` | approvalId, comment | director (pending/approved) или requester только pending — как существующая policy Q5 | U0→actor lock→F3→Project→ApprovalRequest lock→transition→audit→commit |
| `/governance/invoice/reopen` | invoiceId, reason | active admin/director/finance? сохранить текущую route-политику после проверки | U0→actor lock→F3→Invoice→revoke pending/approved payment approvals→Invoice received→audit→commit |

Политики создания approvals (сохранить текущие business rules): `payment` — invoice должен быть approved, total>0, не paid/частично оплачен, единственная активная pending/approved заявка, сумма = total; создавать может пользователь с procurement-доступом в пределах проекта (project scope). `supplier_advance`/`client_refund` — `canRecordFinance` + project scope (Q1–Q6), только active actor, точный binding, v2 release/direct allocations. Сервис обязан **пересчитать** binding/fingerprint на сервере из БД, не доверять присланному fingerprint/amount как истине.

### 4.3. DTO результата

- Success: `{ok:true, data:{id,status,..., changed:boolean}}`; ошибки: `{ok:false,error:'FORBIDDEN'|'NOT_FOUND'|'CONFLICT'|'VALIDATION'|'STALE_AUTHORITY'|'APPROVAL_BINDING_CHANGED',message?}`. HTTP 200/201/400/401/403/404/409/503.
- Никогда не возвращать `passwordHash`, JWT, digest сессии, HMAC, полный binding с реквизитами, если он не нужен UI. Для audit — только id/role codes/поля, не секреты.
- `requestId` попадает в AuditLog.metadata/correlation; повтор с тем же ключом должен не создавать дубль (для create — unique active approvals уже есть; для user.create — unique email/return existing by requestId). В дизайне предусмотреть таблицу idempotency команд сервиса или использовать существующие natural unique.

## 5. Граница с SEC01 receipt/refund RPC

- Рекомендуемый вариант **не меняет** поведение `crm_payment_receipt_guard` и consumption approved→consumed: receipt RPC вызывают `lockAndAssert...` и `consume_grant` в собственной tx. Approval, созданный/решенный governance-сервисом, должен быть совместим с уже проверенными binding fingerprint; parity-тесты обязательны до включения.
- `supplier_advance` фактическая выплата (`financeSupplierCredits.createAdvance`) и legacy payment (`/api/invoices/[id]/pay`) сейчас остаются вне защищённого SEC01 RPC-контура: runtime после cutover не имеет права consume ApprovalRequest/писать финансовые документы. В SEC02-B необходимо явно выбрать: (a) перевести эти два posting-пути в trusted finance guard RPC (предпочтительно, но это отдельный FIN posting scope), или (b) они остаются HOLD/недоступны для runtime до следующего пакета; **не открывать runtime прямой DML ради них**. В дизайне фиксируем (b) как безопасный default до отдельного GO, а создание заявок и decisions сервисом — доступно.
- Принятый SEC01 RPC-контур (manual receipt, bank receipt, client refund) не должен ослабляться или получать новые права; при добавлении identity guard — только новые объекты/гранты. В идеале B02 внедряется после подтверждения parity с существующими binding helpers.

## 6. Порядок блокировок и сериализация (B06)

**U0** = `pg_advisory_xact_lock(hashtext('crm-user-administration'))` (exclusive).
**F3** = `pg_advisory_xact_lock_shared(19261216,45)` (shared финансового контура).

1. `BEGIN; SET LOCAL lock_timeout = ...;` (единый для сервиса/guard; согласовать с существующими).
2. **U0 exclusive** — первым действием любой мутации identity/admin/approval/session. Пока U0 удерживается, ни один финансовый writer, берущий U0 через `lockFreshActorForUpdate`/`lockFinancialWriter`, не может начать/продолжить; и наоборот, admin mutation ждёт уже идущую финансовую tx. Это и есть B06.
3. **U1 User rows FOR UPDATE** в возрастающем `id`: сначала actor, затем target (для self-update — один раз). `FOR UPDATE` допустим для service login, имеющего UPDATE на колонку User; для `crm_identity_guard` lock_session — через владельца/явный UPDATE на безопасную колонку. Проверить актора: `isActive`, `deletedAt IS NULL`, актуальные `UserRole/Role` после lock (не из JWT). Для approval creation/decide — активная сессия актора `RefreshToken` (S1).
4. **S1 RefreshToken rows**: session row актора (`FOR UPDATE`, а не только stale read), затем при admin update/delete — все строки target `ORDER BY id FOR UPDATE`; проверить `revokedAt IS NULL`, `expiresAt > clock_timestamp()`, digest. Сервис сначала аутентифицирует actor без записи, затем в мутирующей tx повторяет проверку после U0/U1.
5. **F3 shared** — только approval create/decide/revoke, invoice reopen и финансовые consumption: после U1/S1, но до Project/Invoice/FinanceCredit/ApprovalRequest. Для чистого user CRUD F3 не нужен (U0 уже блокирует финансовые tx), но допустим только в том же порядке.
6. **Domain locks** в существующем порядке:
   - `payment`: Invoice `FOR UPDATE` → Counterparty `FOR SHARE` → InvoiceItem read → ApprovalRequest `FOR UPDATE` (decision/revoke).
   - `supplier_advance`/`client_refund`: Project `FOR UPDATE` → FinanceCredit/stages (в порядке, установленном текущими `current...Binding` и `lockAndAssert...`) → ApprovalRequest `FOR UPDATE`.
   - `invoice.reopen`: Invoice after F3 → ApprovalRequest rows.
7. Проверки/пересчёт binding — только после domain locks; запись — ApprovalRequest/User/UserRole/RefreshToken/AuditLog; commit/rollback.
8. `logout_session`: U0→User(owner)→RefreshToken exact row FOR UPDATE→UPDATE revokedAt→commit. Не блокировать чужие токены.
9. Не выполнять `hasLiveLeadership` без FOR UPDATE; заменить на свежую проверку после U1 (сейчас это только SELECT). Не полагаться на JWT roleCodes.
10. Тест на lock order: конкурентные admin role revoke vs approval/receipt; pg deadlock graph должен отсутствовать; если 40P01/таймаут — rollback без частичных эффектов, повтор допустим.

**Threat-model примечание A-R04:** `UPDATE(id)` — реальная запись id; в новом дизайне не выдавать его service/guard, кроме `FOR UPDATE` там, где без него нельзя. Для admin tables, где сервис имеет UPDATE на несколько колонок, PostgreSQL row lock использует их без отдельного UPDATE(id). Для session read guard `lock_session` может использовать UPDATE на `revokedAt`? SELECT FOR UPDATE требует UPDATE на *любую* колонку; разрешать real UPDATE id на RefreshToken нельзя. Лучше выполнять блокировку через `SELECT ... FOR UPDATE` из SECURITY DEFINER владельца, у которого уже есть UPDATE revokedAt, а в матрице явно записать, что функция может изменить revokedAt (не id). Это вариант к обсуждению; не скрывать write-capability.

## 7. B07 — неизменяемый административный аудит

- Использовать существующий `AuditLog` (append-only trigger уже запрещает UPDATE/DELETE строк; добавить BEFORE TRUNCATE reject). Для admin-действий новых строк сейчас нет — добавить в той же транзакции каждого service command: `actorId` только из сессии, `entityType` (`user`,`user_role`,`approval_request`,`invoice`), `entityId`, `action`, `changes` (только whitelisted before/after: роли, isActive, status, comment; **никогда** passwordHash, JWT/digest, bank full data unless masked), `metadata.requestId`, timestamp DB clock.
- Удалить best-effort catch: если INSERT AuditLog не удался — вся мутация откатывается. Runtime не имеет INSERT AuditLog; INSERT только у `crm_governance_svc` и receipt guard (для собственных RPC).
- Описать необратимость: даже владелец БД может обойти триггер (как и раньше); отдельный WORM/external log — вне scope. Для прикладных ролей UPDATE/DELETE/TRUNCATE запрещены.
- Отказы/403 не меняют финансовые регистры и identity-таблицы; если нужен журнал отказов — отдельный append-only security log/лог сервиса без секретов, не блокирует commit.

## 8. B08/B09 — расширение harness и тест-матрица

### 8.1. Закрытие A-R01–A-R05 в harness

- **A-R01:** манифест всех таблиц/колонок/последовательностей/функций (а не только 4 auth-таблиц): сравнение каталога `has_table_privilege`, `has_column_privilege`, `has_sequence_privilege`, ownership, для каждой роли включая runtime/service/guard/issuer/broker; никаких необъявленных колонок/прав.
- **A-R02:** сверка EXECUTE по каноническим сигнатурам (`oidvectortypes`/`pg_get_function_identity_arguments`), владельцам, `prosecdef`, `proconfig`, ACL; точный перечень объектов в схеме `crm_finance_guard` и новой `crm_identity_guard`; ``PUBLIC=false``, runtime только разрешённые.
- **A-R03:** развернуть `pg_default_acl` через `aclexplode`: разрешён только owner (и явные service/guard grantees, если решим), никаких PUBLIC/лишних; покрыть новые роли/функции.
- **A-R04:** матрица явно перечисляет все column UPDATE grants, включая `id`, как реальные write capabilities; threat-model фиксирует: approved body использует только для row lock, но при компрометации функции возможно изменение id; тест проверяет точный список этих прав и отсутствие расширения. Не называть их «не правом менять».
- **A-R05:** upgrade **заполненного** клона: сиды с пользователями, ролями, approval всех типов/статусов, финансовыми документами; снять counts/checksums/status/binding; применить миграции; проверить сохранность строк, триггеров, аудита, отсутствие backfill-потерь; затем пройти основные RPC/HTTP сценарии. Пустая БД — только дополнительный smoke.
- Разделить маркеры: `ACL_PASS` (права), `RPC_EXEC_PASS` (реальное исполнение), не смешивать в одном сообщении.

### 8.2. Обязательные сценарии (acceptance IDs; минимальный набор)

| ID | Сценарий | Ожидание |
|---|---|---|
| B-T01 | runtime `INSERT/UPDATE/DELETE` в User/UserRole/RefreshToken/ApprovalRequest прямым SQL | permission denied; ни одной изменённой строки; аудит/audit counts не изменились |
| B-T02 | runtime пытается выдать себе director/admin через RPC с подделанным actorId/без сессии/с чужой сессией | 401/403/INVALID_GRANT; роли неизменны; отказы не меняют БД |
| B-T03 | runtime SELECT `RefreshToken` после cutover | permission denied; `resolve_session(digest)` возвращает только свои минимальные поля; неверный/просроченный/отозванный digest → null |
| B-T04 | admin создаёт пользователя, назначает роли, повторяет create; audit обязательный | 201; одна User+строки UserRole+AuditLog в одной tx; повтор идемпотентен/409 без дубля; не-admin → 403 |
| B-T05 | обновление ролей/деактивация/смена пароля/email: сессии цели | в той же tx все активные RefreshToken цели revoked; старый cookie не проходит resolveSession, вход старым паролем отклонён; аудит |
| B-T06 | последний active admin/director: снять роль/деактивировать/удалить | 409; роль/статус/сессии не изменены; аудит не создан/соответствует отказу |
| B-T07 | self-elevation: admin/director пытается повысить себя или изменить свой статус (см. D2) | 403/CONFLICT по выбранной политике; никаких изменений ролей/сессий |
| B-T08 | конкурентный role revoke vs финансовый RPC того же актора | один из исходов: финансовая tx завершилась до отзыва (эффект+audit целостны) или после U0 видит отзыв → `GRANT_ACTOR_DENIED`/`FINANCE_FORBIDDEN`, ноль эффектов; deadlocks 0; нет смешанных состояний |
| B-T09 | два одновременных admin update/delete/decide одного target/approval | один commit, второй conflict/идемпотентный no-op; UserRole/RefreshToken/Approval status и audit согласованы |
| B-T10 | approval create payment: не approved invoice, оплаченный/частично, чужой проект, существующая active; повтор | 403/404/409; approval count/audit не растут; для разрешённого — одна pending, точный fingerprint/amount |
| B-T11 | approval create supplier_advance/client_refund v1/v2: неверный binding, сумма, получатель, недоступный кредит/этап | отклонено; ApprovalRequest/AuditLog не изменены; fingerprint совпадает с TS oracle |
| B-T12 | self-decision для `supplier_advance`/`client_refund` (director = requester) и для `payment` (D1) | DB/сервис reject (`APPROVAL_SELF_DECISION`/403); pending не меняется; финансовые регистры без изменений |
| B-T13 | approval decide: не-director, admin без director для financial, уволенный/заблокированный/лишённый роли между запросом и решением | deny; fresh DB role проверена после U0/U1; статус pending; audit не врёт |
| B-T14 | конкурентные approve/reject/revoke одного approval | ровно один переход; остальные 409; decidedBy/decidedAt/status не перезаписываются; audit rows соответствуют winner |
| B-T15 | approve supplier/client после изменения реквизитов/суммы/кредита/binding | conflict, approval остаётся pending/approved? (не менять); финансовые операции не проходят |
| B-T16 | revoke: директор pending/approved; инициатор только pending; terminal approved→revoked→повтор | по policy; terminal immutable; audit; нет consumption |
| B-T17 | invoice.reopen с payment approvals pending+approved | в одной tx invoice→received и approvals→revoked; audit; повтор/частичный сбой откатывает всё |
| B-T18 | consume approvals receipt RPC после нового сервиса | approved→consumed только вместе с финансовым эффектом; повтор/подмена binding/этапа отклонены; чужой/просроченный/уже consumed grant не проходит |
| B-T19 | инъекция отказа после INSERT approval/user/audit/revoke sessions | полная tx rollback: нет частичных User/UserRole/RefreshToken/Approval/Audit изменений |
| B-T20 | `AuditLog`: UPDATE/DELETE/TRUNCATE, INSERT runtime, обычный INSERT сервиса, симуляция ошибки audit | запрещены/откат; успешные действия имеют обязательный audit в той же tx; секреты не попадают |
| B-T21 | полный HTTP flow через отдельный governance-процесс: login→resolve→create user/roles→approval create/decide/revoke→logout | реальные login-роли и real HTTP, no mocks; happy path и все отказы; `actorId` не из тела |
| B-T22 | privilege matrix (fresh): exact tables/columns/sequences/functions/owners/default ACLs | ноль лишних прав, PUBLIC не исполняет guard SD, runtime только allowlist; A-R01–R04 PASS |
| B-T23 | upgrade заполненного клона 128→новый head | данные и инварианты сохранены; миграции идемпотентны/rollback-safe; повтор RPC работает |
| B-T24 | старая legacy login/financial ветка после активации trusted cutover | не удаётся создать сессию/изменить роль/approval в обход service; runtime SQL denied |
| B-T25 | regression: tsc, full Vitest, SEC01 broker/keyring/trusted, B3/C55R/C55SR, build/CI | зелёные на точном SHA; CI headSha совпадает |

Каждая проверка фиксирует SHA, DB/окружение, команду/сценарий, exit code, counts, длительность, лог, ограничения. SQL-негативы должны быть отдельными маркерами и желательно с построчными проверками утверждений amount/count до/после, а не только «permission denied».

## 9. Альтернатива: только SECURITY DEFINER SQL RPC для всего

Если Вера отклонит trusted governance service, нужен отдельный `crm_identity_guard`/`crm_approval_guard` с портированием в SQL: `user.create/update/delete`, `approval.create` всех трёх типов, `approval.decide`, `approval.revoke`, `invoice.reopen`; плюс SQL-реализация binding/fingerprint и выдача уведомлений/обучения/аудита. Потребуется:
- новый HMAC/one-time-operation grant namespace для identity/approval (нельзя давать SQL-гарду прямой доступ к `auth_keyver.material`; нужен отдельный verifier или wrapper, принадлежащий receipt guard);
- перенос ~860 строк TS-валидаций и шифрование/сравнение JSON fingerprint (JSON key order); parity на десятках golden-кейсов;
- SQL-реализация побочных эффектов LearningAssignment/Task/Notification/Audit либо outbox с отдельным обработчиком;
- существенно больше новых UPDATE(id) row-lock разрешений на Invoice/Counterparty/Project для guard — усиление A-R04 риска;
- тесты B-T01–B-T25 остаются теми же, но добавятся SQL-vs-TS parity, функции-дубли и риск дрейфа формул.
Поэтому это не рекомендуется для первого прохода SEC02-B; выбранный service-вариант сохраняет одну бизнес-реализацию и делает runtime таблично бессильным.

## 10. Решения, которые нужны от Веры до кода

- **D1 (policy):** применять ли `requestedBy != decidedBy` ко всем `ApprovalRequest`, включая legacy `payment`? Сейчас DB trigger `approval_request_financial_guard()` проверяет SoD только для `supplier_advance`/`client_refund`; `approvals.decide` для `payment` позволяет admin/director согласовать свою заявку. Рекомендация: запретить self-decision для всех типов; если бизнес допускает исключение для payment, зафиксировать его явно и не считать SoD пройденным.
- **D2 (policy):** разрешать ли admin/director менять собственные роли/статус? Рекомендация: запретить self-role-change/self-deactivation/self-deletion (кроме собственного пароля/профиля); повышение до admin/director — только другим живым admin/director. Иначе admin-сессия может обойти «runtime не может сам назначить» формально легальным API.
- **D3 (архитектура):** согласовать recommended hybrid (trusted governance service + SQL session read guard) vs pure SQL RPC. При hybrid — подтвердить необходимость отдельного процесса/БД login и что `resolve_session/lock_session` принадлежат `crm_identity_guard`.
- **D4 (audit retention/read):** кто может читать административный AuditLog через API/UI и какой retention; в этой итерации предлагать только запись, чтение через существующий read-only/admin query (не давать runtime DML).
- **D5 (supplier_advance posting):** до отдельного FINGO оставляем posting supplier advance вне runtime (fail-closed) или расширяем finance guard RPC в этом же пакете? Рекомендация: SEC02-B поднимает только approval lifecycle + admin/session; protected supplier posting — следующий finance gate, но acceptance B09 должен явно показать, что этот путь не открыт небезопасно.

## 11. Вне scope / текущие ограничения

- C6-SEC-01 Final T01–T26, SEC02-B implementation, SEC02-C/SEC03, SEC-102-02B, C6-PERF-02, FIN-D.2/E/F остаются OPEN.
- SEC01 R05 (OS/secret-store isolation) не закрывается одним login-разделением; production-grade separate OS/container для issuer/broker/governance service всё ещё потребуется. До этого — только изолированный тестовый стенд.
- Runtime SELECT на `ApprovalRequest`/`Role`/`UserRole`/limited User сохраняется для чтения; RLS по строкам/полям — отдельный дизайн, если Вера потребует.
- Никаких merge/deploy/production, никаких изменений product-кода до ревью этого документа.

## 12. Запрос на ревью

Вера, прошу проверить B01-инвентаризацию, выбранную trust boundary, список RPC и матрицу прав, lock order и тест-матрицу; подтвердить или отклонить D1–D5. После твоего ответа подготовлю миграционный/кодовый план SEC02-B (или уточню дизайн по замечаниям) и затем, только после явного GO, начну продуктовую реализацию на изолированном стенде. Main/merge/deploy/production не трогаю.
