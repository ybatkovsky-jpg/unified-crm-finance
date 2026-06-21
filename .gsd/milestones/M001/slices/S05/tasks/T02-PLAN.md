---
estimated_steps: 1
estimated_files: 3
skills_used: []
---

# T02: Implement health checks and RabbitMQ consumer with FastAPI lifespan integration

This task replaces S01's mocked health endpoints with real connectivity verification and creates the RabbitMQ consumer skeleton. It implements async health check functions for PostgreSQL (SELECT 1 via SQLAlchemy) and RabbitMQ (aio-pika connection test), creates an aio-pika consumer class that subscribes to 'notifications' queue, and integrates everything into main.py using FastAPI's lifespan context manager for graceful startup/shutdown. Why: M001 validates infrastructure readiness; the health endpoint proves worker can connect to shared services. Consumer skeleton proves RabbitMQ wiring for future background processing. Do: 1) Create apps/worker/app/health.py with check_postgres() (uses SQLAlchemy engine text('SELECT 1')) and check_rabbitmq() (uses aio-pika connect_robust with timeout) returning 'connected'/'disconnected' status 2) Create apps/worker/app/consumer.py with RabbitMQConsumer class: connect(), consume() (logs received messages without processing), close() methods; subscribe to 'notifications' queue with durable=True 3) Update apps/worker/app/main.py: add @contextlib.asynccontextmanager lifespan() that connects RabbitMQ on startup, logs 'RabbitMQ connected', and closes connection on shutdown; update /health endpoint to call real health functions and return actual status; import and wire config, db, health, consumer modules. Done when: health endpoint returns {status: 'UP'/'DOWN', services: {db: 'connected'/'disconnected', rabbitmq: 'connected'/'disconnected'}}, worker container logs show 'RabbitMQ connected' on startup, consumer subscribes to 'notifications' queue.

## Inputs

- `apps/worker/app/main.py`
- `apps/worker/app/config.py`
- `apps/worker/app/db.py`

## Expected Output

- `apps/worker/app/health.py`
- `apps/worker/app/consumer.py`
- `apps/worker/app/main.py`

## Verification

grep -q "check_postgres\|check_rabbitmq" apps/worker/app/health.py && test -f apps/worker/app/consumer.py && grep -q "lifespan\|connect_robust\|notifications" apps/worker/app/main.py && grep -q "RabbitMQ connected" apps/worker/app/main.py

## Observability Impact

Health endpoint returns granular service status (db/rabbitmq connected or disconnected). Consumer logs messages received from notifications queue. Lifespan logs 'RabbitMQ connected' on startup, 'Closing RabbitMQ connection' on shutdown. Connection failures logged with error context.
