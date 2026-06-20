# GSD context snapshot (2026-06-20T10:24:48.967Z)

## Active context
Active: M001 / S02 / T01 - Add Prisma 6 to apps/web and create Identity schema

## Top project memories
- [MEM001] (architecture) Организация монорепозитория Chose: Feature-sliced структура внутри apps/web. Rationale: Модули пересекаются по данным — нужна гибкость между автономией и совместным использованием кода.
- [MEM002] (architecture) Docker Compose стратегия Chose: Всё в Docker с volume mounting. Rationale: Environment parity как в проде HMR работает через volumes одна команда запуска для всех окружений.
- [MEM003] (architecture) Deploy стратегия Chose: Coolify для autodeploy на VPS. Rationale: Автодеплой из Git UI для мониторинга SSL из коробки сэкономит время при разработке от 0 до продакшена.
- [MEM004] (architecture) Tech stack Chose: Next.js 16 React 19 Python 3.12 FastAPI PostgreSQL 16 Prisma 6 RabbitMQ. Rationale: По спецификации docs tech stack md промышленные стеки с хорошей экосистемой.
- [MEM005] (architecture) Error handling стратегия Chose: Прагматичный подход для M001 критичные сценарии без over engineering. Rationale: M001 инфраструктурный milestone критично чтобы сервисы не крашились и ошибки были видны в логах.
- [MEM008] (architecture) Hybrid backend architecture (Next.js API Routes + Python FastAPI) Chose: Next.js API Routes for primary CRUD/auth/UI API; Python FastAPI for background processing (AI, email, Celery tasks). Rationale: Minimizes rewrite (40K+ lines of AI code preserved), provides type-safe end-to-end TypeScript for user-facing operations, leverage
…[truncated]
