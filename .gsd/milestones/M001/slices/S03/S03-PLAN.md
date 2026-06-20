# S03: NextAuth и JWT login

**Goal:** Implement NextAuth v5 authentication with Credentials provider and JWT strategy for login/logout/session management
**Demo:** Страница login рендерится, login flow работает

## Must-Haves

- Login page at /login renders with email/password form
- Submitting valid credentials sets httpOnly session cookie and redirects to /dashboard
- Submitting invalid credentials shows error message without redirect
- Auth middleware protects /dashboard/* routes; unauthenticated users redirected to /login
- /api/auth/session endpoint returns current session data or null when logged out

## Proof Level

- This slice proves: integration

## Integration Closure

- Upstream surfaces: S01 Docker infrastructure (web service on port 3000), S02 Prisma User model (email, passwordHash fields)
- New wiring: NextAuth configuration exports auth instance for App Router; Credentials provider validates against Prisma User; middleware.ts protects /dashboard/*; /login page implements credentials form
- What remains before milestone usable: S04 (UI layout with sidebar/header that displays auth state)

## Verification

- Session creation/expiration logged via NextAuth events
- Login failures visible in server logs with email redaction
- Auth middleware redirects logged with destination path

## Tasks

- [ ] **T01: Install NextAuth v5 dependencies and bcryptjs** `est:5m`
  Install next-auth@beta (NextAuth v5 for App Router compatibility) and bcryptjs for secure password hashing. These are core dependencies for the auth system.
  - Files: `apps/web/package.json`, `apps/web/package-lock.json`
  - Verify: grep -q 'next-auth' apps/web/package.json && grep -q 'bcryptjs' apps/web/package.json

- [ ] **T02: Create NextAuth configuration with Credentials provider** `est:30m`
  Create apps/web/src/lib/auth.ts with NextAuth v5 configuration using Credentials provider. The provider validates email/password against Prisma User model using bcryptjs for password verification.
  - Files: `apps/web/src/lib/auth.ts`
  - Verify: test -f apps/web/src/lib/auth.ts && grep -q 'Credentials' apps/web/src/lib/auth.ts

- [ ] **T03: Create NextAuth API route handler for App Router** `est:10m`
  Create apps/web/src/app/api/auth/[...nextauth]/route.ts that exports the NextAuth handler for App Router. This enables /api/auth/signin, /api/auth/signout, /api/auth/session endpoints.
  - Files: `apps/web/src/app/api/auth/[...nextauth]/route.ts`
  - Verify: test -f apps/web/src/app/api/auth/[...nextauth]/route.ts

- [ ] **T04: Create login page with credentials form** `est:45m`
  Create apps/web/src/app/login/page.tsx with a login form (email/password) that submits to NextAuth Credentials provider. Use Server Component wrapper with Client Component form for interactivity.
  - Files: `apps/web/src/app/login/page.tsx`, `apps/web/src/components/LoginForm.tsx`
  - Verify: test -f apps/web/src/app/login/page.tsx && test -f apps/web/src/components/LoginForm.tsx

- [ ] **T05: Create auth middleware to protect dashboard routes** `est:20m`
  Create apps/web/src/middleware.ts (or src/lib/next-auth/middleware.ts) that uses NextAuth auth() to validate JWT from cookies and redirects unauthenticated users to /login. Protects /dashboard/* routes.
  - Files: `apps/web/src/middleware.ts`
  - Verify: test -f apps/web/src/middleware.ts && grep -q 'dashboard' apps/web/src/middleware.ts

- [ ] **T06: Create protected dashboard page for verification** `est:15m`
  Create apps/web/src/app/dashboard/page.tsx as a minimal protected route that displays user session data (email, name) if authenticated. This serves as the verification target for auth middleware.
  - Files: `apps/web/src/app/dashboard/page.tsx`
  - Verify: test -f apps/web/src/app/dashboard/page.tsx && grep -q 'auth()' apps/web/src/app/dashboard/page.tsx

## Files Likely Touched

- apps/web/package.json
- apps/web/package-lock.json
- apps/web/src/lib/auth.ts
- apps/web/src/app/api/auth/[...nextauth]/route.ts
- apps/web/src/app/login/page.tsx
- apps/web/src/components/LoginForm.tsx
- apps/web/src/middleware.ts
- apps/web/src/app/dashboard/page.tsx
