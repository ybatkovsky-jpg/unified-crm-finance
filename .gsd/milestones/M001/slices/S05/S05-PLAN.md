# S05: FastAPI worker и RabbitMQ

**Goal:** Implement FastAPI worker with real PostgreSQL connectivity (via async SQLAlchemy) and RabbitMQ consumer skeleton (via aio-pika), replacing mocked health checks from S01 with actual connection verification.
**Demo:** health отвечает 200, RabbitMQ consumer подключён

## Must-Haves

- /health endpoint returns {status: 'UP', services: {db: 'connected', rabbitmq: 'connected'}} when all services are healthy; /health returns {status: 'DOWN', services: {db: 'disconnected'}} or {rabbitmq: 'disconnected'} with appropriate failure when services are down; Worker container logs show 'RabbitMQ connected' on successful startup; aio-pika consumer subscribes to 'notifications' queue (visible in RabbitMQ management UI at http://localhost:15672); Publishing a test message to 'notifications' queue logs the message in worker container (without processing it); docker compose build worker succeeds without errors; docker compose up worker starts container and health check passes

## Proof Level

- This slice proves: integration

## Integration Closure

Upstream surfaces consumed: S01 docker-compose.yml (postgres, rabbitmq services), S01 apps/worker/app/main.py (FastAPI app structure), S01 apps/worker/requirements.txt (dependency baseline). New wiring introduced: SQLAlchemy async engine with asyncpg driver, aio-pika consumer with connect_robust(), FastAPI lifespan context manager for RabbitMQ connection lifecycle, Pydantic Settings for env var validation.

## Verification

- Runtime signals: Health endpoint returns granular {status, services: {db, rabbitmq}} JSON; lifespan logs 'RabbitMQ connected'/'Closing RabbitMQ connection'; consumer logs 'Received message: {body}' for notifications queue messages; connection failures logged with error context. Inspection surfaces: GET /health JSON response, docker logs crm-worker, RabbitMQ management UI (http://localhost:15672/#/queues) shows consumer count on notifications queue. Failure visibility: Health endpoint returns 'disconnected' with failing service name; worker logs show connection errors with exception type; aio-pika auto-reconnect logs reconnection attempts. Redaction constraints: No secrets in health response; DATABASE_URL and RABBITMQ_URL contain credentials but are env-only, not logged.

## Tasks

- [ ] **T01: Create async SQLAlchemy engine and Pydantic config for PostgreSQL and RabbitMQ** `est:30m`
  This task establishes the foundational infrastructure for real database and message queue connectivity. It creates Pydantic settings for environment configuration (DATABASE_URL, RABBITMQ_URL with validation), adds asyncpg driver to requirements.txt for async PostgreSQL queries, and implements an SQLAlchemy async engine with session factory. Why: S01 mocked connections; S05 needs real connectivity verification. The async engine is required because FastAPI is async-native and sync drivers would block the event loop. Do: 1) Add `asyncpg>=0.29.0` and `aio-pika>=9.0` to apps/worker/requirements.txt (aio-pika added here for convenience with T02) 2) Create apps/worker/app/config.py with Pydantic Settings class, validate DATABASE_URL format (must start with postgresql+asyncpg://), validate RABBITMQ_URL format (must start with amqp://) 3) Create apps/worker/app/db.py with create_async_engine() using NullPool (no pooling needed for infrequent health checks), async_sessionmaker for session creation 4) Add get_session() dependency function for FastAPI route injection. Done when: requirements.txt includes asyncpg>=0.29.0 and aio-pika>=9.0, config.py has Settings class with url validation, db.py has engine and session factory ready for health checks.
  - Files: `apps/worker/requirements.txt`, `apps/worker/app/config.py`, `apps/worker/app/db.py`
  - Verify: grep -q "asyncpg" apps/worker/requirements.txt && test -f apps/worker/app/config.py && test -f apps/worker/app/db.py && grep -q "create_async_engine\|async_sessionmaker" apps/worker/app/db.py

- [ ] **T02: Implement health checks and RabbitMQ consumer with FastAPI lifespan integration** `est:45m`
  This task replaces S01's mocked health endpoints with real connectivity verification and creates the RabbitMQ consumer skeleton. It implements async health check functions for PostgreSQL (SELECT 1 via SQLAlchemy) and RabbitMQ (aio-pika connection test), creates an aio-pika consumer class that subscribes to 'notifications' queue, and integrates everything into main.py using FastAPI's lifespan context manager for graceful startup/shutdown. Why: M001 validates infrastructure readiness; the health endpoint proves worker can connect to shared services. Consumer skeleton proves RabbitMQ wiring for future background processing. Do: 1) Create apps/worker/app/health.py with check_postgres() (uses SQLAlchemy engine text('SELECT 1')) and check_rabbitmq() (uses aio-pika connect_robust with timeout) returning 'connected'/'disconnected' status 2) Create apps/worker/app/consumer.py with RabbitMQConsumer class: connect(), consume() (logs received messages without processing), close() methods; subscribe to 'notifications' queue with durable=True 3) Update apps/worker/app/main.py: add @contextlib.asynccontextmanager lifespan() that connects RabbitMQ on startup, logs 'RabbitMQ connected', and closes connection on shutdown; update /health endpoint to call real health functions and return actual status; import and wire config, db, health, consumer modules. Done when: health endpoint returns {status: 'UP'/'DOWN', services: {db: 'connected'/'disconnected', rabbitmq: 'connected'/'disconnected'}}, worker container logs show 'RabbitMQ connected' on startup, consumer subscribes to 'notifications' queue.
  - Files: `apps/worker/app/health.py`, `apps/worker/app/consumer.py`, `apps/worker/app/main.py`
  - Verify: grep -q "check_postgres\|check_rabbitmq" apps/worker/app/health.py && test -f apps/worker/app/consumer.py && grep -q "lifespan\|connect_robust\|notifications" apps/worker/app/main.py && grep -q "RabbitMQ connected" apps/worker/app/main.py

## Files Likely Touched

- apps/worker/requirements.txt
- apps/worker/app/config.py
- apps/worker/app/db.py
- apps/worker/app/health.py
- apps/worker/app/consumer.py
- apps/worker/app/main.py
