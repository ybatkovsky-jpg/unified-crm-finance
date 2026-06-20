---
estimated_steps: 1
estimated_files: 2
skills_used: []
---

# T04: Create sidebar and header components

Create src/components/sidebar.tsx with navigation menu (Dashboard, Settings, etc.) using lucide-react icons. Create src/components/header.tsx with user info display, logout button, and theme toggle. Use shadcn/ui Button component for consistency. Sidebar should be responsive: visible on desktop, collapsible on mobile.

## Inputs

- `apps/web/src/components/ui/button.tsx`
- `apps/web/src/components/theme-provider.tsx`
- `apps/web/src/lib/utils.ts`

## Expected Output

- `apps/web/src/components/sidebar.tsx`
- `apps/web/src/components/header.tsx`

## Verification

test -f apps/web/src/components/sidebar.tsx && test -f apps/web/src/components/header.tsx

## Observability Impact

Component rendering verification: Sidebar and header render in layout without console errors.
