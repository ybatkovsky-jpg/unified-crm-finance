---
estimated_steps: 4
estimated_files: 1
skills_used: []
---

# T05: Create auth middleware to protect dashboard routes

Create apps/web/src/middleware.ts (or src/lib/next-auth/middleware.ts) that uses NextAuth auth() to validate JWT from cookies and redirects unauthenticated users to /login. Protects /dashboard/* routes.

Why: Middleware runs before page render, enabling automatic auth checks without per-page boilerplate.

Do: 1) Create middleware.ts in app root or src/ root 2) Import auth from lib/auth.ts 3) Export middleware function that checks request for valid session 4) If no session and path starts with /dashboard, redirect to /login 5) Allow /login, /api/auth/* to pass through 6) Configure matcher for /dashboard/* routes

Done when: middleware.ts exists, redirects unauthenticated /dashboard visitors to /login

## Inputs

- `apps/web/src/lib/auth.ts`

## Expected Output

- `apps/web/src/middleware.ts`

## Verification

test -f apps/web/src/middleware.ts && grep -q 'dashboard' apps/web/src/middleware.ts

## Observability Impact

Auth redirects logged with source path and destination; JWT validation failures visible
