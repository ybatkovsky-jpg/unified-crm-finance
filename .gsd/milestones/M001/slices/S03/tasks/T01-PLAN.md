---
estimated_steps: 4
estimated_files: 2
skills_used: []
---

# T01: Install NextAuth v5 dependencies and bcryptjs

Install next-auth@beta (NextAuth v5 for App Router compatibility) and bcryptjs for secure password hashing. These are core dependencies for the auth system.

Why: NextAuth v5 is required for Next.js 16 App Router (v4 is incompatible). bcryptjs provides edge-compatible password hashing for credentials validation.

Do: 1) Run npm install next-auth@beta bcryptjs and npm install --save-dev @types/bcryptjs 2) Verify packages are in package.json dependencies

Done when: next-auth@beta and bcryptjs appear in apps/web/package.json

## Inputs

- `apps/web/package.json`

## Expected Output

- `apps/web/package.json`
- `apps/web/package-lock.json`

## Verification

grep -q 'next-auth' apps/web/package.json && grep -q 'bcryptjs' apps/web/package.json

## Observability Impact

Package installation only — no runtime impact
