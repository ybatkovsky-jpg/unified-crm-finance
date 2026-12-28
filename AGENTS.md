# AGENTS.md — правила работы с unified-crm-finance

> Контекст для любого AI-агента (Codex, Claude, Cursor) и нового разработчика.
> Читать **до** первой правки. Здесь: направление работы, карта кода, конвенции, грабли, definition of done.
> Сверено с кодом: 2026-11-05 — `npx tsc --noEmit` чисто, `npm test` 85/85.

## 0.0. Утверждённая владельцем модель совместной работы (наивысший приоритет, 2026-12-22)

Эта модель действует для всех агентов и сессий проекта поверх остальных правил.

- **Владелец** задаёт бизнес-цели, утверждает бизнес-правила и реальные необратимые gates: production/deploy, merge в `main`, расширение полномочий, изменения политик. В пределах уже выданного разрешения исполнители работают самостоятельно и не запрашивают повторные «разрешения» на рутинные шаги.
- **AI-контролёр (Вера, чат-контроль)** — независимый архитектор, ревьюер и приёмщик. Она бесплатна для владельца, поэтому на неё нужно перекладывать максимум интеллектуальной работы: чтение GitHub/исходников и доказательств, диагностику, протоколы и критерии приёмки, проектирование, ревью диффов, подготовку точных патчей/diff, приёмку и отклонение результата. Вера также умеет **генерировать изображения и читать изображения**: использовать её для диаграмм, схем, макетов, визуального ревью скриншотов и проверки UI-доказательств. Она не имеет доступа к локальному репозиторию, PostgreSQL, Chrome, ключам и CI-запускам и не должна утверждать, что запускала их.
- **Локальный AI-исполнитель (Лев)** работает там, где нужна реальная среда и платные локальные действия: применяет согласованные патчи контролёра в рабочей ветке, интегрирует изменения, устраняет конфликты применения, запускает `tsc`, Vitest, build, реальный PostgreSQL, headless Chrome на 360/768/1440, CI и готовит компактный evidence с точными SHA, логами и скриншотами. Локальный исполнитель не дублирует бесплатную аналитическую работу контролёра без причины; его задача — быстро и надёжно проверить/материализовать решение. Перед утверждением «готово» он обязан сам просмотреть итоговый diff и свежие результаты проверок.
- **Поток работы:** владелец ставит цель → Вера исследует/проектирует и при возможности готовит точный патч или исправляет код в чате → локальный исполнитель применяет это в отдельной рабочей ветке, запускает локальные проверки → при ошибке возвращает Вере конкретный лог/дифф для исправления, а не перекладывает на владельца → Вера независимо принимает/возвращает → только затем следующий этап. Для визуальных задач Вера формирует/ревьюит изображения и скриншоты; локальный исполнитель снимает реальные UI-скриншоты и публикует их в GitHub evidence.
- **Экономия:** максимум рассуждений, ревью и кода — у бесплатного контролёра; локальный исполнитель минимизирует лишние итерации, пишет краткие отчёты и не задаёт владельцу вопросы, уже решённые выданным разрешением.
- **Безопасность и честность:** до завершения плана и финальной регрессии не трогать `main`, production, merge/rebase/deploy, будущие этапы и не выдавать себя за другого агента. Не заявлять PASS без фактической проверки; ограничения чужой приёмки фиксировать явно.
- **Разрешение владельца на финальную консолидацию (2026-12-22):** после выполнения всего плана и успешной финальной регрессии локальный исполнитель обязан объединить все актуальные рабочие и evidence-ветки в `main` на GitHub и удалить лишние ветки после объединения. До этого момента `main` не трогать. При консолидации: получить актуальный `main`, сверить все принятые изменения и миграции, разрешить конфликты без потери истории, выполнить `tsc`, полный Vitest, build, изолированные UAT-регрессии и CI уже на интеграционном результате; только после зелёных проверок выполнить merge в `main`, убедиться, что ветки полностью влиты, затем удалить лишние объединённые ветки (локально и на GitHub) и выполнить prune. Не удалять невлитые/непроверенные ветки с уникальными коммитами; evidence-артефакты и история коммитов должны сохраниться. Это разрешение не включает production deploy: он по-прежнему требует отдельного решения владельца.

---

## 0. TL;DR

- Всё приложение — в **`apps/web/`** (Next.js 16 + React 19 + Prisma 6 + PostgreSQL 16). Корень репозитория — обёртка, `apps/worker` — Python-стаб, в MVP не участвует.
- Источник правды по требованиям — `.gsd/integration/PRODUCT-SPEC.md`, затем `.planning/`. `docs/` — историческое, местами врёт.
- «Готово» = `npx tsc --noEmit` + `npm test` зелёные **в `apps/web`**. CI эти проверки не делает (CI — только Python-воркер).
- Деньги — `Decimal(15,2)` в БД, `number` в JS. Владелец/автор сущности — **только из сессии**, никогда из тела запроса.
- UI и тексты — по-русски. Коммиты — Conventional Commits. Ветка — `main`.

---

## 1. Что за проект и куда мы идём

ERP для **ООО «ПРО Мебель»** (производство + монтаж мебели на заказ, B2B+B2C). Объединяет две разрозненные системы (zakuppro — закупки, finpro — финансы) в одну: лиды → сделки → КП → договоры → проекты → спецификация → закупки → производство → монтаж → акт → закрытие → гарантия, плюс финансы, управленческий учёт, задачи, уведомления, аналитика.

**Направление работы (актуально):**

1. **v1.0 «доводка до спеки» — закрыт.** 10 фаз + PLAT-06, 52/52 требования (`.planning/STATE.md`).
2. **Сейчас — закрытие находок полного ревью** `.planning/REVIEW-FULL-2026-07-12.md` (35 находок: 5 CRITICAL, 8 HIGH — имперсонация через `body.authorId`, хардкод `userId`, гонки в нумерации, отсутствие ErrorBoundary, покрытие тестами) и текущая доводка CRM/финансов (КП, лента активности, поиск дублей, поиск сущностей, RBAC на запись).
3. **Дальше — v2.0 «Premium Sales Experience»** (`.planning/PREMIUM-SALES-GAP.md`): 38 PREM-ID, фазы 11–15 — сегментация B2C/B2B, КП + детальная спецификация, автоматизация + NPS, клиентский портал, сервис + рефералы. Покрытие премиум-цикла ~35% — это главный продуктовый разрыв.

**Принципы, которые здесь реально соблюдаются:**

- Не переписывать работающее: сначала читаем код, потом правим минимальным диффом.
- Время-зависимые статусы считаем **лениво при чтении** (см. §5.6), без cron/воркеров.
- Безопасность важнее удобства: история проекта знает IDOR в задачах/уведомлениях/интеракциях — любые новые роуты закрываются сессией и section-RBAC с первого коммита.
- Интерфейс — русский (наследие: часть `/finance` осталась англоязычной — при касании локализуем).

---

## 2. Источники правды (по приоритету)

| # | Документ | Что даёт | Статус |
|---|----------|----------|--------|
| 1 | `.gsd/integration/PRODUCT-SPEC.md` | ТЗ из интервью с заказчиком: 8 модулей, жизненный цикл проекта, роли, UI-раскладка | **Канон**, приоритет над всем |
| 2 | `.planning/PREMIUM-SALES-GAP.md` | Бэклог v2.0 (38 PREM-ID) | Актуален |
| 3 | `.planning/REQUIREMENTS.md`, `STATE.md`, `ROADMAP.md` | 52 требования v1.0, статусы фаз, прогресс | Актуальны |
| 4 | `.planning/DECISIONS.md` | Реестр решений D001…D037, **append-only** — не редактировать прошлые строки | Актуален |
| 5 | `.planning/REVIEW-FULL-2026-07-12.md` | 35 находок ревью — рабочий бэклог техдолга | Частично закрыт |
| 6 | `README.md` | Фактическая карта модулей и стек | Актуален (счётчики моделей/роутов дрейфуют) |
| 7 | `.gsd/integration/HANDOFF.md` | Окружение, грабли, история фаз | Локальный, в git попадает частично |
| 8 | `docs/` (24 файла) | Техдоки с первого дня | ⚠️ **Историческое**, заявки «всё готово» протухли |
| 9 | `DEVELOPMENT.md`, `Makefile` | Quick-start | ⚠️ **Частично устарели** (см. §8) |

Если документ противоречит коду — верь коду, но почини документ в том же коммите.

---

## 3. Карта кода

```
apps/web/
├── prisma/
│   ├── schema.prisma          # 60 моделей — единственная схема
│   ├── migrations/            # применяются через prisma migrate dev
│   └── seed.ts                # идемпотентный upsert (admin@local / admin123)
└── src/
    ├── app/(app)/<раздел>/    # страницы: 51 page.tsx (crm, deals, contracts, offers, projects,
    │                          #   procurement, finance, accounting, analytics, tasks, org, settings)
    ├── app/api/<resource>/    # 143 route.ts — REST по имени ресурса (/api/contacts, /api/deals)
    ├── app/login/             # вход (публичный)
    ├── components/            # 66 tsx: ui/ = shadcn-примитивы (base-ui), <домен>/ = модульные
    ├── lib/auth/              # session, jwt (jose), password (bcrypt), roles.ts, permissions.ts, rate-limiter
    ├── lib/db/                # 36 репозиториев — ВСЯ работа с БД (Prisma)
    ├── lib/api/               # типизированные клиенты для фронта + DTO (types.ts, shared.ts)
    ├── lib/{finance,notifications,org,email,storage,webhooks,services}/
    ├── server/documents/generator.ts + server/templates/*.docx   # DOCX через docxtemplater
    ├── __tests__/             # vitest, зеркалит структуру (api/, auth/, db/, notifications/)
    └── middleware.ts          # auth + section-RBAC для страниц; для /api — только 401
```

Корень: `docker-compose.yml` (Postgres/RabbitMQ/MinIO — для других машин), `.github/workflows/ci.yml` (только Python), `.gsd.migrating/` (архив, руками не трогать).

---

## 4. Запуск и проверки

```powershell
# PostgreSQL 16 — нативно (Docker Desktop на этой машине отдаёт HTTP 500)
D:\CLAUDE\tools\pgsql\bin\pg_ctl.exe -D D:/CLAUDE/tools/pgdata -l D:/CLAUDE/tools/pg.log -W start

cd apps/web
npm run dev        # next dev --webpack -p 3000
npx tsc --noEmit   # типы — прогонять всегда перед коммитом
npm test           # vitest (8 файлов, 85 тестов)

npx prisma migrate dev --name <slug>   # только если менял schema.prisma
npx tsx prisma/seed.ts                 # пересеять (upsert, безопасно)
```

- Логин: `admin@local` / `admin123` (роль `director`).
- `apps/web/.env`: обязательны `DATABASE_URL` и `AUTH_SECRET` (без второго `jwt.ts` бросает FATAL). `SESSION_COOKIE_SECURE=false` — чтобы cookie ходила по http в проде-подобном режиме.
- Корневой `.env.example` — легаси: там `NEXTAUTH_*`, которых код не читает.
- Порты: web 3000, Postgres 5432, worker 8000, RabbitMQ 15672, MinIO 9001 — **не нужны** для работы web.

---

## 5. Маршрут новой фичи и конвенции по слоям

Порядок, который держит кодовую базу однородной:

```
schema.prisma → lib/db/<entity>.ts → lib/api/<entity>.ts → app/api/<resource>/route.ts
              → app/(app)/<section>/page.tsx + components/<домен>/* → __tests__/
```

### 5.1 API-роут (мутации)

```ts
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { deals } from '@/lib/db/deals'

export async function POST(request: NextRequest) {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'crm')   // 401 / 403
    if (denied) return denied

    const body = await request.json()
    if (!body.title) {
      return NextResponse.json({ error: 'Validation failed', message: 'title is required' }, { status: 400 })
    }

    const created = await deals.create({ ...body, createdBy: session.id })  // владелец — из сессии
    return NextResponse.json(created, { status: 201 })
  } catch (error) {
    return mapErrorToResponse(error, 'create deal')
  }
}
```

- Формат ошибки всегда `{ error, message }`; коды — 400/401/403/404/409/500.
- `requireSectionWrite` — **единственная** section-проверка для API: middleware проверяет на `/api/*` только наличие токена.
- Запрещено принимать из тела `authorId`, `userId`, `createdBy`, `managerId` как «владельца»; запрещены заглушки `'current-user-id'`, `MOCK_USER_ID`, `'system'` (были реальные баги → история фаз).
- Валидация — руками в роуте (zod не подключён). Переход на zod — бэклог ревью (§16).
- Параметры списков: `page`, `pageSize` (≤100), `search`; ответ списка — `{ data, count, totalCount, page, pageSize, totalPages }`.

### 5.2 Репозиторий (`lib/db`)

```ts
export class FooRepository {
  async findById(id: string) {
    return prisma.foo.findFirst({ where: { id, deletedAt: null } })
  }
  async softDelete(id: string) {
    const res = await prisma.foo.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } })
    if (res.count === 0) throw new NotFoundError(`Foo ${id} not found`)
  }
}
export const foos = new FooRepository()   // + типизированный singleton
```

- Ошибки — из `lib/db/errors.ts` (`NotFoundError` 404, `ValidationError` 400, `ConflictError` 409). API-слой превращает их в ответ через `mapErrorToResponse`.
- Prisma-типы дальше `lib/db` не текут: на фронт отдаём DTO (`lib/api/types.ts`).
- Внутри `prisma.$transaction` типы ломаются из-за decimal-extension — параметр колбэка и хелперы типизируем как `tx: any` (осознанный компромисс, см. HANDOFF §8).
- Soft-delete по умолчанию: `deletedAt` (Deal, Contract, Contact, Project…) или `isActive` (Category). Жёсткое удаление — исключение, требует обоснования.

### 5.3 Клиент API (`lib/api`)

Класс + `bindMethods`-синглтон + деструктурированные экспорты (иначе теряется `this`):

```ts
class FooApiClient { /* fetchFn инъектируется через config.fetch для тестов */ }
export const foosApi = bindMethods(new FooApiClient())
export const { getFoos, createFoo } = foosApi
```

Ошибки в UI обрабатываем так (`ApiClientError` + русский фолбэк), без `alert`:

```ts
try { await dealsApi.create(payload) }
catch (err) {
  setError(err instanceof ApiClientError ? err.message : 'Не удалось создать сделку. Попробуйте снова.')
}
```

### 5.4 RBAC

Единый источник — `src/lib/auth/roles.ts`: 7 бизнес-ролей + `admin`, мультироль, права = union.

Добавляешь раздел/маршрут → правь **все** точки: `ROLE_MATRIX[].sections`, тип `Section`, `pathToSection()`, `components/layout/nav-config.ts`, `section-home.ts`, при необходимости `requireSectionWrite(session, '<section>')` в новых роутах.

Точечные правила (`isAdmin`, `canCreateDealsAndProjects`, `canModify`, `analyticsManagerScope`) — в `lib/auth/permissions.ts` / `lib/auth/analytics-rbac.ts`. Скрытый в UI раздел ≠ закрытый API.

### 5.5 Деньги, нумерация, документы

- Деньги: `Decimal(15,2)` в схеме; `lib/db/decimal-extension.ts` нормализует в `number` на выходе. Считать в JS `number` допустимо, хранить float — нельзя. Формат — `lib/format.ts` (`formatCurrency`, `formatSigned`, `formatMonthLabel`, ru-RU/RUB).
- Номера: проекты/договоры — `ПМ{YYYY}-{NNNN}` (`lib/db/sequence.ts.nextProjectNumber`, вызывать внутри `tx`); сделки — `С-YYYY-NNNNN` (`DealRepository.generateNumber`). Оба места — с известными гонками, при правке делать атомарно.
- DOCX (договор, акт, гарантийный талон, памятка): шаблоны в `src/server/templates/*.docx`, генерация — `src/server/documents/generator.ts`. Правка текста договора = правка .docx, не кода.

### 5.6 Время-зависимые статусы

Просрочки, дни до конца, материализация повторяющихся задач — **ленивый расчёт при чтении** (`lib/db/project-stages.ts`, `lib/db/task-templates.ts`, `lib/notifications/events.ts`), идемпотентно (dedupe-ключ / `templateId + plannedDate`). Cron/воркер для этого не заводим.

⚠️ Побочные эффекты (создание уведомлений, материализация строк) в `GET` — известный смелл из ревью (§18). Новые фичи так не делаем: считаем в `GET`, пишем — в явной мутации.

### 5.7 UI

- `app/(app)/<section>/page.tsx` — серверные оболочки + клиентские виджеты; `'use client'` только там, где есть интерактивность.
- Компоненты: `components/ui/*` (shadcn/base-ui примитивы, не форкать) и `components/<домен>/*` (модалки, формы, секции).
- Текущий пользователь на клиенте — `useMe()` (`components/layout/use-me.ts`), не хардкод и не «угадывание» id.
- Загрузка/пусто/ошибка — три состояния на каждом списке (`skeleton.tsx`, `error.tsx`).
- Токены темы — в `app/globals.css` (Tailwind v4, CSS-based конфиг; `tailwind.config.ts` — наследие).

---

## 6. Тесты

- Vitest, только `src/__tests__/**/*.test.ts` (не `.tsx`), Prisma мокается (`vi.mock('../../lib/db/prisma')`), реальная БД не нужна.
- Что покрыто: репозитории (deals, tasks), auth (jwt, password, permissions, analytics-rbac), notifications, api/interactions — 85 тестов.
- Новая логика (особенно права/фильтры/расчёты) → тест рядом с зеркальным путём. Покрытие — открытый пункт ревью (§5).
- `npm run test:watch` для итераций.

---

## 7. Git и коммиты

- Conventional Commits: `feat(scope):`, `fix(scope):`, `refactor(scope):`, `docs(scope):`, `chore(scope):`. Scope — домен (`deals`, `crm`, `finance`, `prisma`, `auth`).
- Трейлер `Co-Authored-By: Claude <noreply@anthropic.com>` — как в существующей истории.
- Работаем напрямую в `main` (solo-проект), без PR-ритуалов; `git push` после зелёных проверок.
- Разделяй коммиты по смыслу; не мешай рефакторинг и фичу. Не коммить `.next/`, `node_modules/`, `.env`, `*.log`.
- **Чужой грязный worktree — норма**: перед `git add -A` смотри `git status` и стейджи точечно, чтобы не утащить незавершённые правки других агентов/сессий.

---

## 8. Грабли (Windows, Prisma, кодировки)

- **UTF-8 без BOM.** BOM в `package.json` уже один раз ломал Turbopack («Неверная функция»). Все файлы — UTF-8 без BOM, LF.
- **Кракозябры в консоли PowerShell.** `Get-Content` показывает русский текст искажённым (проблема консоли, не файла). Читай файлы read-инструментом, пиши через write (UTF-8), не «исправляй» кодировку по консольному выводу.
- **`prisma generate`/`migrate` падают с EPERM**, если запущен dev-сервер (держит `query_engine-windows.dll`). Сначала убей dev-сервер.
- **`pg_ctl` зависает без `-W`.** Порт занят → `netstat -ano | findstr :3000` → `taskkill /PID <pid> /F`.
- **`apps/web/nul`** — Windows-резерв имени, ломает Turbopack; удалять через `\\?\`-префикс.
- **`next dev` терпит ошибки типов**, `next build` — нет. Поэтому отдельный `tsc --noEmit`, о нём легко забыть.
- **`README`/`DEVELOPMENT`/`Makefile` расходятся с реальностью**: `make dev|test|typecheck` в корне нерабочие (в корневом `package.json` нет `scripts`); CI (`ci.yml`) гоняет только Python-воркер. Реальные команды — §4.
- **Prisma в корне и в `apps/web`** зафиксирован на 6.6.0 — не поднимать версию в одном месте.
- **Счётчики в README дрейфуют** (там 68 моделей/131 роут, реально 60/143) — цифры перепроверяй, а не копируй.

---

## 9. Definition of Done

- [ ] `npx tsc --noEmit` — чисто (в `apps/web`).
- [ ] `npm test` — зелёный; новая логика покрыта тестом.
- [ ] Мутирующий роут → `getSession()` + `requireSectionWrite` + проверка владения; UI-скрытие не считается защитой.
- [ ] Затронуты только нужные файлы; нет «попутного» реформата и мусора в диффе.
- [ ] Обновлены затронутые документы: `.planning/STATE.md` (при фазовой работе), `.planning/DECISIONS.md` (новое решение — новой строкой), README при изменении структуры/команд.
- [ ] Коммит Conventional Commits, по-русски допустимо в теле, scope по домену.

---

## 10. Чего не делать

- Не строить архитектуру заново: это модульный монолит на Next.js API Routes + Repository pattern, и он таким остаётся.
- Не добавлять «на будущее» абстракции, фоновые очереди и cron для того, что считается лениво при чтении.
- Не трогать `docs/` как источник истины и `.gsd.migrating/` (архив планирования).
- Не хранить секреты в коде/сидах; не печатать `AUTH_SECRET`, пароли и содержимое `.env` в логи.
- Не оставлять `console.log` в проде, не глотать ошибки пустым `catch {}`.
- Не отмечать фазу/фичу завершённой по факту «код написан» — только по факту проверки (§9).
