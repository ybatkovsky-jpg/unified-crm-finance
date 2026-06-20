---
estimated_steps: 4
estimated_files: 1
skills_used: []
---

# T06: Create protected dashboard page for verification

Create apps/web/src/app/dashboard/page.tsx as a minimal protected route that displays user session data (email, name) if authenticated. This serves as the verification target for auth middleware.

Why: Need a protected route to verify that auth middleware correctly enforces login requirement and session is accessible after login.

Do: 1) Create app/dashboard/page.tsx as Server Component 2) Import auth from lib/auth.ts 3) Await auth() to get session 4) If no session, middleware handles redirect (but defensive check here too) 5) Display user email, name from session 6) Add logout button calling /api/auth/signout

Done when: /dashboard page displays user info when logged in, redirects when not

## Inputs

- `apps/web/src/lib/auth.ts`

## Expected Output

- `apps/web/src/app/dashboard/page.tsx`

## Verification

test -f apps/web/src/app/dashboard/page.tsx && grep -q 'auth()' apps/web/src/app/dashboard/page.tsx

## Observability Impact

Page render logged with user id; session access failures visible
