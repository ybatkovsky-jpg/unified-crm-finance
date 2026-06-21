---
estimated_steps: 1
estimated_files: 3
skills_used: []
---

# T01: Create async SQLAlchemy engine and Pydantic config for PostgreSQL and RabbitMQ

This task establishes the foundational infrastructure for real database and message queue connectivity. It creates Pydantic settings for environment configuration (DATABASE_URL, RABBITMQ_URL with validation), adds asyncpg driver to requirements.txt for async PostgreSQL queries, and implements an SQLAlchemy async engine with session factory. Why: S01 mocked connections; S05 needs real connectivity verification. The async engine is required because FastAPI is async-native and sync drivers would block the event loop. Do: 1) Add `asyncpg>=0.29.0` and `aio-pika>=9.0` to apps/worker/requirements.txt (aio-pika added here for convenience with T02) 2) Create apps/worker/app/config.py with Pydantic Settings class, validate DATABASE_URL format (must start with postgresql+asyncpg://), validate RABBITMQ_URL format (must start with amqp://) 3) Create apps/worker/app/db.py with create_async_engine() using NullPool (no pooling needed for infrequent health checks), async_sessionmaker for session creation 4) Add get_session() dependency function for FastAPI route injection. Done when: requirements.txt includes asyncpg>=0.29.0 and aio-pika>=9.0, config.py has Settings class with url validation, db.py has engine and session factory ready for health checks.

## Inputs

- `apps/worker/requirements.txt`
- `docker-compose.yml`

## Expected Output

- `apps/worker/requirements.txt`
- `apps/worker/app/config.py`
- `apps/worker/app/db.py`

## Verification

grep -q "asyncpg" apps/worker/requirements.txt && test -f apps/worker/app/config.py && test -f apps/worker/app/db.py && grep -q "create_async_engine\|async_sessionmaker" apps/worker/app/db.py

## Observability Impact

Config validation errors surface at startup with clear messages (invalid URL format, missing protocol). DB connection failures in health checks return 'disconnected' status with error details.
