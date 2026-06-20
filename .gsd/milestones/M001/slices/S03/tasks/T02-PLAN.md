---
estimated_steps: 4
estimated_files: 1
skills_used: []
---

# T02: Create NextAuth configuration with Credentials provider

Create apps/web/src/lib/auth.ts with NextAuth v5 configuration using Credentials provider. The provider validates email/password against Prisma User model using bcryptjs for password verification.

Why: This is the core auth module that NextAuth uses throughout the App Router for session management and API route protection.

Do: 1) Create src/lib/auth.ts 2) Export NextAuth config with Credentials provider 3) Implement authorize function that queries Prisma User by email and compares passwordHash using bcrypt.compare() 4) Configure JWT callback to include user.id, user.email, user.name in token 5) Configure session callback to expose user data from JWT 6) Export auth instance for App Router usage

Done when: auth.ts exists, exports auth const, and has Credentials provider with Prisma User lookup

## Inputs

- `apps/web/src/lib/db.ts`
- `apps/web/prisma/schema.prisma`

## Expected Output

- `apps/web/src/lib/auth.ts`

## Verification

test -f apps/web/src/lib/auth.ts && grep -q 'Credentials' apps/web/src/lib/auth.ts

## Observability Impact

Auth failures logged; JWT tokens include minimal user data for session tracking
