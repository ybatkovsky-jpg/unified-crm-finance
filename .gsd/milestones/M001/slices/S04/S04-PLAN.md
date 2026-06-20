# S04: Базовый UI с shadcn ui

**Goal:** Install and configure Tailwind CSS v3 and shadcn/ui, create a reusable dashboard layout with sidebar and header, and implement dark/light theme switching
**Demo:** Layout с sidebar header рендерится после логина

## Must-Haves

- Complete the planned slice outcomes.

## Verification

- Run the task and slice verification checks for this slice.

## Tasks

- [ ] **T01: Install and configure Tailwind CSS** `est:30m`
  Install Tailwind CSS v3, PostCSS, and core shadcn/ui dependencies. Configure tailwind.config.ts with content paths for src/ directory and postcss.config.mjs with Tailwind plugin. Update globals.css with Tailwind directives and shadcn/ui CSS variables for theming.
  - Files: `apps/web/package.json`, `apps/web/tailwind.config.ts`, `apps/web/postcss.config.mjs`, `apps/web/src/app/globals.css`
  - Verify: test -f apps/web/tailwind.config.ts && test -f apps/web/postcss.config.mjs && grep -q '@tailwind' apps/web/src/app/globals.css

- [ ] **T02: Initialize shadcn/ui and add core components** `est:30m`
  Run shadcn/ui CLI to initialize components.json configuration. Install core dependencies: class-variance-authority, clsx, tailwind-merge, lucide-react. Create src/lib/utils.ts with cn() utility function. Add Button and Card components via shadcn CLI as foundational UI primitives.
  - Files: `apps/web/components.json`, `apps/web/src/lib/utils.ts`, `apps/web/src/components/ui/button.tsx`, `apps/web/src/components/ui/card.tsx`
  - Verify: test -f apps/web/components.json && test -f apps/web/src/lib/utils.ts && test -f apps/web/src/components/ui/button.tsx && test -f apps/web/src/components/ui/card.tsx

- [ ] **T03: Create theme provider for dark/light mode** `est:20m`
  Create src/components/theme-provider.tsx as a client component wrapping next-themes Provider. Install next-themes dependency. Update root layout.tsx to wrap children in ThemeProvider and add suppressHydrationWarning on html tag for SSR compatibility.
  - Files: `apps/web/src/components/theme-provider.tsx`, `apps/web/src/app/layout.tsx`
  - Verify: test -f apps/web/src/components/theme-provider.tsx && grep -q 'ThemeProvider' apps/web/src/app/layout.tsx

- [ ] **T04: Create sidebar and header components** `est:45m`
  Create src/components/sidebar.tsx with navigation menu (Dashboard, Settings, etc.) using lucide-react icons. Create src/components/header.tsx with user info display, logout button, and theme toggle. Use shadcn/ui Button component for consistency. Sidebar should be responsive: visible on desktop, collapsible on mobile.
  - Files: `apps/web/src/components/sidebar.tsx`, `apps/web/src/components/header.tsx`
  - Verify: test -f apps/web/src/components/sidebar.tsx && test -f apps/web/src/components/header.tsx

- [ ] **T05: Create shared dashboard layout component** `est:30m`
  Create src/components/dashboard-layout.tsx as a server component wrapper that composes sidebar, header, and main content area. Update dashboard/page.tsx to remove inline layout code and use the shared DashboardLayout wrapper. Preserve auth protection and user session display.
  - Files: `apps/web/src/components/dashboard-layout.tsx`, `apps/web/src/app/dashboard/page.tsx`
  - Verify: test -f apps/web/src/components/dashboard-layout.tsx && grep -q 'DashboardLayout' apps/web/src/app/dashboard/page.tsx

- [ ] **T06: Add mobile navigation with Sheet component** `est:30m`
  Install and add shadcn/ui Sheet component for mobile drawer navigation. Update sidebar component to use Sheet on mobile (<768px) with hamburger menu trigger. Ensure mobile drawer opens/closes correctly and maintains navigation functionality.
  - Files: `apps/web/src/components/ui/sheet.tsx`, `apps/web/src/components/sidebar.tsx`
  - Verify: test -f apps/web/src/components/ui/sheet.tsx && grep -q 'Sheet' apps/web/src/components/sidebar.tsx

## Files Likely Touched

- apps/web/package.json
- apps/web/tailwind.config.ts
- apps/web/postcss.config.mjs
- apps/web/src/app/globals.css
- apps/web/components.json
- apps/web/src/lib/utils.ts
- apps/web/src/components/ui/button.tsx
- apps/web/src/components/ui/card.tsx
- apps/web/src/components/theme-provider.tsx
- apps/web/src/app/layout.tsx
- apps/web/src/components/sidebar.tsx
- apps/web/src/components/header.tsx
- apps/web/src/components/dashboard-layout.tsx
- apps/web/src/app/dashboard/page.tsx
- apps/web/src/components/ui/sheet.tsx
