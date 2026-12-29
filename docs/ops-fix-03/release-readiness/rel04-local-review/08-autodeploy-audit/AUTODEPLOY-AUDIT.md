# Auto-deploy static audit — REL-04-LOCAL

- Static check of .github/workflows/deploy.yml (copy attached): triggers on push to branch main with paths apps/worker/** and workflow_dispatch; builds/pushes ghcr worker image; triggers COOLIFY_WEBHOOK_URL; requires main ref.
- .github/workflows/crm-container.yml (attached under 05-smoke-uat) is CI smoke/DB test evidence; it does not deploy web to production.
- No web auto-deploy mechanism was found in the repository workflows.
- OPEN (owner/operator): confirm GitHub Actions workflow settings (deploy workflow disabled/paused for cutover), Coolify auto-deploy/webhook disabled, secret COOLIFY_WEBHOOK_URL restricted/rotated, and prove that a test push/workflow does not deploy. These external settings cannot be verified from the local filesystem.
- GHCR production image publishing remains HOLD until separate GO; staging uses separate tags/digests.
