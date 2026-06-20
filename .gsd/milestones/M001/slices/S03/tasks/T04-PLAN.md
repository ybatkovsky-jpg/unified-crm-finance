---
estimated_steps: 4
estimated_files: 2
skills_used: []
---

# T04: Create login page with credentials form

Create apps/web/src/app/login/page.tsx with a login form (email/password) that submits to NextAuth Credentials provider. Use Server Component wrapper with Client Component form for interactivity.

Why: This is the user-facing entry point for authentication; must integrate with NextAuth credentials flow.

Do: 1) Create app/login/page.tsx as Server Component 2) Add Client Component LoginForm with email/password inputs 3) Form submits to /api/auth/callback/credentials with POST 4) Display error messages from failed login attempts 5) On success, redirect to /dashboard via NextAuth callback

Done when: /login page renders with form, submits credentials, handles success/error

## Inputs

- `apps/web/src/lib/auth.ts`

## Expected Output

- `apps/web/src/app/login/page.tsx`
- `apps/web/src/components/LoginForm.tsx`

## Verification

test -f apps/web/src/app/login/page.tsx && test -f apps/web/src/components/LoginForm.tsx

## Observability Impact

Form submission logged; redirect destinations tracked; failed login attempts visible in logs
