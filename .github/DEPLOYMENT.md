# Worker deployment guide — controlled release only

Engineering validation is not authorization to deploy. E08 does not execute GHCR login,
push an image, invoke Coolify or alter production. The legacy root deploy.py is retired
and intentionally fails without network or database operations.

## Approved workflow contract

- Push to main affecting apps/worker/** or explicitly approved workflow_dispatch on main only.
- The repository GITHUB_TOKEN is provided by GitHub Actions; contents:read and packages:write.
- No GH_PAT secret is required for publishing. Verify existing package provenance, repository
  association and Actions write access before a live run. Coolify pull credentials are separate.
- Image: ghcr.io/<owner>/<repository>/worker, latest on default branch and main-SHA tag.
- COOLIFY_WEBHOOK_URL is a repository secret. Never copy it or credentials into logs or payloads.
- Only a successful image push may precede the webhook; missing URL, network error and non-2xx
  fail the job. A successful webhook response is not proof of a healthy release.

## Release gates (not executed by engineering CI)

1. Owner approves exact SHA, deployment window, UAT, backup/restore and rollback plan.
2. Verify package access/provenance, pull credentials and production configuration.
3. Rotate any credentials previously committed to Git; remove/restrict historical exposure
   through a separately approved security procedure. No history rewrite performed here.
4. Review migrations and read-only preflight results; never use db push --accept-data-loss.
5. On explicit authorization only, deploy the approved main SHA; verify deployed image digest,
   worker /health (200 UP, 503 DOWN), web /api/health, service logs and agreed smoke checks.
6. Roll back to the verified previous artifact if health or acceptance criteria fail.
   Database rollback/recovery requires its own approved procedure.
7. Record actual evidence and go/no-go decision. Do not equate static CI with live success.

Worker uses port 8000, DATABASE_URL (asyncpg), RABBITMQ_URL, production environment and
appropriately provisioned secrets. /ping is liveness; /health checks dependency connectivity,
not delivery/consumer end-to-end readiness. Do not disclose connection strings or tokens.

## Offline validation

CRM container checks the deployment YAML and shell contract without executing it.
Worker tests exercise health behaviour without production dependencies.
No deployment or real registry access is authorized by these tests.
