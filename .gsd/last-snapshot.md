# GSD context snapshot (2026-06-20T22:36:36.016Z)

## Active context
Active: M001 / S04 / T06 - Create shared dashboard layout and integrate with dashboard page

## Top project memories
- [MEM009] (architecture) Prisma schema.prisma is single source of truth; SQLAlchemy uses automap_base() reflection, not declarative models. Python worker re-reflects schema on restart after Prisma migrations.
- [MEM001] (architecture) Организация монорепозитория Chose: Feature-sliced структура внутри apps/web. Rationale: Модули пересекаются по данным — нужна гибкость между автономией и совместным использованием кода.
- [MEM002] (architecture) Docker Compose стратегия Chose: Всё в Docker с volume mounting. Rationale: Environment parity как в проде HMR работает через volumes одна команда запуска для всех окружений.
- [MEM003] (architecture) Deploy стратегия Chose: Coolify для autodeploy на VPS. Rationale: Автодеплой из Git UI для мониторинга SSL из коробки сэкономит время при разработке от 0 до продакшена.
- [MEM004] (architecture) Tech stack Chose: Next.js 16 React 19 Python 3.12 FastAPI PostgreSQL 16 Prisma 6 RabbitMQ. Rationale: По спецификации docs tech stack md промышленные стеки с хорошей экосистемой.
- [MEM005] (architecture) Error handling стратегия Chose: Прагматичный подход для M001 критичные сценарии без over engineering. Rationale: M001 инфраструктурный milestone критично чтобы сервисы не крашились и ошибки были видны в логах.

## Recent gsd_exec runs
- [83957d42-fa3b-45c4-b3b5-0b389e597274] bash exit:1 — Verify build passes after shadcn setup
- [1349ca0e-1
…[truncated]
