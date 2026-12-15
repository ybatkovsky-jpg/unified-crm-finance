# D00 — аудит Signature Business OS
Дата: 14.12.2026. Исходная ревизия: 9084c9e8cf7d8985b5e0d5289f0be1ba94989f8b. Статус: статический аудит начат, динамическая часть не выполнена; D00 открыт.

## Инвентаризация
Дерево исходной ревизии: 51 page.tsx (49 под (app), login и корневая переадресация), 14 UI-компонентов, 17 файлов web-тестов, 3 workflow. Группы: accounting 5, analytics 5, contracts 2, crm/contacts 2, deals 2, finance 8, offers 1, org 3, procurement 13, projects 2, settings 3, tasks 3, login/root 2. Есть вложенные копии interaction-form.tsx и interaction-timeline.tsx в apps/web/apps/web/src/components/crm; проверить импорт и историю, не удалять автоматически.
Стек по package.json: Next 16.5.1, React 19.2.7, Tailwind 4.3.1, Framer Motion 12.42.0, next-themes, Base UI/shadcn, dnd-kit. Версии декларативные; установка/сборка не проверены.

## Реестр наблюдений
| ID | Приоритет редизайна | Источник (apps/web/src/) | Наблюдение / действие |
|---|---|---|---|
| UI01 | P0 | components/layout/app-shell.tsx, sidebar.tsx | Desktop padding использует полную ширину, sidebar отдельно меняет width. Общий источник состояния/ширины, проверить CLS и восстановление предпочтения. |
| UI02 | P1 | app/globals.css, app-shell.tsx | Indigo accent и фон, каскадные повторные токены; единый семантический набор, поиск hardcoded colors по всем маршрутам. |
| UI03 | P1 | app/layout.tsx, theme-toggle.tsx | default light, enableSystem=false, disableTransitionOnChange; добавить system и сохранение пользовательского выбора без вспышки темы. |
| UI04 | P1 | use-brand.ts | fetch при смене pathname и brand-updated; единый кэш с корректной инвалидацией, не утратить загруженный пользователем логотип. |
| UI05 | P1 | use-me.ts, sidebar.tsx, topbar.tsx | Отдельные вызовы useMe; проверить число сетевых запросов, общий контекст с очисткой при выходе. |
| UI06 | P1 | topbar.tsx, sidebar.tsx | sticky backdrop-blur-md и мобильный blur; измерить paint/compositing, предпочесть непрозрачный слой. |
| UI07 | P1 | app/login/page.tsx | Типовая форма без знака, label не связан с input, Suspense fallback=null; доступная форма и устойчивый fallback. |
| UI08 | P1 | middleware.ts, next.config.ts | Публичный список не предусматривает произвольные статические пути, CSP ограничивает источники self; предусмотреть точечный публичный бренд-ресурс без ослабления auth/CSP. |
| UI09 | P1 | global-search.tsx | Есть поиск с debounce 300ms и Escape, но нет Ctrl/Cmd+K, отмены stale fetch, roving selection; скрыт на mobile. Улучшить текущий компонент. |
| UI10 | P1 | deals/kanban-board.tsx | PointerSensor, DragOverlay 200ms; клавиатурный альтернативный путь, проверка rollback и reduced-motion. |
| UI11 | P1 | app/(app)/analytics/page.tsx | Пять параллельных fetch, фиксированные сетки 5/2/4, единый loading spinner, жестко заданные цвета; адаптивные панели, независимые состояния, переиспользование существующих API, сохранить период и семантику KPI. |
| UI12 | P1 | app/page.tsx | redirect /deals; проектировать role-aware landing с сохранением доступности сделок и roleHome. |
| UI13 | P2 | components/ui/skeleton.tsx, globals.css | бесконечный shimmer, глобальный reduced-motion уже есть; ограничить эффекты, при скрытой вкладке остановить декор. |
| UI14 | P1 | nav-config.ts, middleware.ts, lib/auth/permissions.ts, lib/auth/analytics-rbac.ts | Sidebar фильтрует directorOnly, middleware проверяет разделы страниц, API имеет отдельные проверки и scope. Навигацию согласовать с действующей матрицей, не считать скрытие UI авторизацией. |

Это наблюдения исходного кода, не доказанные runtime-дефекты. Не менять серверную логику в D00/D01.
Существующий README описывает семь ролей и контейнерный пилот от сделки до закрытия заказа. Реальные тесты не запускались. CI worker и crm-container запускаются на main push / PR в main; обычный push feature-ветки сам по себе не подтверждает тесты. crm-container проверяет типы, vitest, миграции, smoke, восстановление БД. В дереве не найден Playwright/Lighthouse config по названию.

## Воспроизводимая динамическая проверка (предлагаемый протокол D00)
Использовать отдельное тестовое окружение на исходной ревизии и обезличенную БД, не production. По README: npm ci, prisma generate, migrate deploy, seed --pilot с отдельными тестовыми настройками, tsc --noEmit, npm test, next build --webpack, next start. Использовать контейнерный workflow как эталон серверных зависимостей. Не запускать миграции на рабочей БД. Фиксировать commit, версии Node/Chromium, ОС, CPU/RAM, viewport, сеть, количество записей и роли.
Сценарии: login; deals Kanban и фильтры; deal detail; contacts; projects/detail; finance/transactions; accounting/pnl/cashflow; analytics; procurement/warehouse; tasks; settings. Проверить desktop 1440x900, 1920x1080 и mobile 390x844, 360x800; дополнительно 2560/3840 и обе темы. Проверить длинные названия, суммы, пустые состояния, ошибки, медленную сеть, keyboard, reduced motion, свёрнутый sidebar. Тестовые размеры — предложенная методика, уточнить на живом стенде.
Для одинаковых сценариев baseline/after: 5 холодных и 5 тёплых повторов, фиксировать медиану/разброс, Lighthouse, LCP, CLS, лабораторную отзывчивость и trace долгих задач; INP/LCP/CLS p75 подтверждать полевыми данными, не выдавать лабораторию за поле. Начальный JS измерять по фактически загруженным чанкам gzip, сравнивать одинаковые маршруты. DnD/scroll/panels проверять trace на реальном согласованном ПК. Бюджет +20 KiB gzip, регрессия <=5%, цель Lighthouse >=90, LCP <=2.5s, INP <=200ms, CLS <=0.1. Если baseline уже не проходит — зафиксировать и согласовать отдельно.
Скриншоты хранить только с синтетическими данными. Проверить отсутствие утечек клиентских данных и финансов по ролям. Тесты существующих API не заменяют browser e2e. Не ослаблять CSP.
## Gate
Для закрытия D00 нужны реальные скриншоты, протокол baseline, подтверждение роли/маршрутов и результаты запуска. Сейчас получен только статический аудит через GitHub. Доступ к запущенному стенду и измерения не подтверждены. D01 допускается как проектирование макетов, но код реализации не начинать до Design Gate.
