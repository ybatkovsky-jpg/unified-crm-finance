---
estimated_steps: 1
estimated_files: 9
skills_used: []
---

# T02: Create apps/web Next.js skeleton with Dockerfile

Initialize Next.js 16 app with minimal configuration and multi-stage Dockerfile. The Dockerfile enables both dev (with volume mounts for HMR) and prod (standalone output) builds.

## Inputs

- `package.json`
- `.env.example`

## Expected Output

- `apps/web/package.json`
- `apps/web/next.config.ts`
- `apps/web/tsconfig.json`
- `apps/web/Dockerfile`
- `apps/web/.dockerignore`
- `apps/web/src/app/page.tsx`
- `apps/web/src/app/api/health/route.ts`
- `apps/web/src/app/layout.tsx`
- `apps/web/src/app/globals.css`

## Verification

test -f apps/web/package.json && test -f apps/web/Dockerfile && test -f apps/web/src/app/page.tsx && test -f apps/web/src/app/api/health/route.ts && cd apps/web && npm install 2>&1 | grep -q 'added'

## Observability Impact

Adds /api/health endpoint for runtime status checks (signals: UP status, services health)
