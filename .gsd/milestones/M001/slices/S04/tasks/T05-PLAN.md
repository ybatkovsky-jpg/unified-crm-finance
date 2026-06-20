---
estimated_steps: 1
estimated_files: 2
skills_used: []
---

# T05: Create shared dashboard layout component

Create src/components/dashboard-layout.tsx as a server component wrapper that composes sidebar, header, and main content area. Update dashboard/page.tsx to remove inline layout code and use the shared DashboardLayout wrapper. Preserve auth protection and user session display.

## Inputs

- `apps/web/src/app/dashboard/page.tsx`
- `apps/web/src/components/sidebar.tsx`
- `apps/web/src/components/header.tsx`
- `apps/web/src/lib/auth.ts`

## Expected Output

- `apps/web/src/components/dashboard-layout.tsx`
- `apps/web/src/app/dashboard/page.tsx`

## Verification

test -f apps/web/src/components/dashboard-layout.tsx && grep -q 'DashboardLayout' apps/web/src/app/dashboard/page.tsx

## Observability Impact

Layout rendering verification: Dashboard page renders with sidebar and header, maintains auth protection.
