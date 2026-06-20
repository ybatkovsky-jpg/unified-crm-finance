---
estimated_steps: 1
estimated_files: 4
skills_used: []
---

# T01: Install and configure Tailwind CSS

Install Tailwind CSS v3, PostCSS, and core shadcn/ui dependencies. Configure tailwind.config.ts with content paths for src/ directory and postcss.config.mjs with Tailwind plugin. Update globals.css with Tailwind directives and shadcn/ui CSS variables for theming.

## Inputs

- `apps/web/src/app/layout.tsx`
- `apps/web/package.json`
- `apps/web/src/app/globals.css`

## Expected Output

- `apps/web/package.json`
- `apps/web/tailwind.config.ts`
- `apps/web/postcss.config.mjs`
- `apps/web/src/app/globals.css`

## Verification

test -f apps/web/tailwind.config.ts && test -f apps/web/postcss.config.mjs && grep -q '@tailwind' apps/web/src/app/globals.css

## Observability Impact

Build-time verification: pnpm dev starts without CSS compilation errors; Tailwind classes generate correctly in development.
