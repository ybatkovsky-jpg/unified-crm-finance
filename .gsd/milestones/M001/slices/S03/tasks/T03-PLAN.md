---
estimated_steps: 4
estimated_files: 1
skills_used: []
---

# T03: Create NextAuth API route handler for App Router

Create apps/web/src/app/api/auth/[...nextauth]/route.ts that exports the NextAuth handler for App Router. This enables /api/auth/signin, /api/auth/signout, /api/auth/session endpoints.

Why: NextAuth v5 requires a dynamic route handler at [...nextauth] for POST requests (login, logout, session).

Do: 1) Create app/api/auth/[...nextauth]/route.ts 2) Import handler from auth.ts or NextAuth default 3) Export { GET, POST } as the handler for both methods

Done when: [...nextauth]/route.ts exists and exports GET and POST handlers

## Inputs

- `apps/web/src/lib/auth.ts`

## Expected Output

- `apps/web/src/app/api/auth/[...nextauth]/route.ts`

## Verification

test -f apps/web/src/app/api/auth/[...nextauth]/route.ts

## Observability Impact

API requests to auth endpoints logged; session endpoint returns current auth state
