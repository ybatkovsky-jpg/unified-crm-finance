---
estimated_steps: 1
estimated_files: 5
skills_used: []
---

# T03: Create apps/worker FastAPI skeleton with Dockerfile

Initialize Python FastAPI worker with health endpoint and multi-stage Dockerfile. The worker will later handle background tasks (AI, email, parsing) but for S01 only needs a /health endpoint.

## Inputs

- `.env.example`

## Expected Output

- `apps/worker/requirements.txt`
- `apps/worker/Dockerfile`
- `apps/worker/.dockerignore`
- `apps/worker/app/main.py`
- `apps/worker/app/__init__.py`

## Verification

test -f apps/worker/requirements.txt && test -f apps/worker/Dockerfile && test -f apps/worker/app/main.py && grep -q 'FastAPI' apps/worker/requirements.txt && grep -q '/health' apps/worker/app/main.py

## Observability Impact

Adds /health endpoint for runtime status checks (signals: UP status, services health)
