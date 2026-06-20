---
estimated_steps: 1
estimated_files: 1
skills_used: []
---

# T04: Create docker-compose.yml and verify all services start

Wire all services (postgres, rabbitmq, minio, web, worker) in docker-compose.yml with networks, volumes, and health checks. This is the integration that makes the full environment runnable with one command.

## Inputs

- `.env.example`
- `apps/web/Dockerfile`
- `apps/worker/Dockerfile`

## Expected Output

- `docker-compose.yml`

## Verification

docker compose up -d --build && sleep 30 && docker compose ps | grep -q 'healthy' && curl -f http://localhost:3000/api/health && curl -f http://localhost:8000/health

## Observability Impact

Orchestrates all services with health checks; signals: healthy status in docker compose ps, health endpoints return 200
