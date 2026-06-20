---
estimated_steps: 1
estimated_files: 6
skills_used: []
---

# T01: Create npm workspace root structure

Create the root package.json with npm workspaces configuration, .env.example with all required environment variables, and basic directory structure (apps/web, apps/worker, packages/types). This is the foundation that enables apps/*/ package.json files to resolve dependencies correctly.

## Inputs

- None specified.

## Expected Output

- `package.json`
- `.env.example`
- `.dockerignore`
- `apps/web/.gitkeep`
- `apps/worker/.gitkeep`
- `packages/types/.gitkeep`

## Verification

test -f package.json && test -f .env.example && test -d apps/web && test -d apps/worker && test -d packages/types && npm install 2>&1 | grep -q 'added'

## Observability Impact

N/A for skeleton task
