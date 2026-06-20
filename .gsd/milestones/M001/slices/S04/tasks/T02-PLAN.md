---
estimated_steps: 1
estimated_files: 4
skills_used: []
---

# T02: Initialize shadcn/ui and add core components

Run shadcn/ui CLI to initialize components.json configuration. Install core dependencies: class-variance-authority, clsx, tailwind-merge, lucide-react. Create src/lib/utils.ts with cn() utility function. Add Button and Card components via shadcn CLI as foundational UI primitives.

## Inputs

- `apps/web/tailwind.config.ts`
- `apps/web/package.json`

## Expected Output

- `apps/web/components.json`
- `apps/web/src/lib/utils.ts`
- `apps/web/src/components/ui/button.tsx`
- `apps/web/src/components/ui/card.tsx`

## Verification

test -f apps/web/components.json && test -f apps/web/src/lib/utils.ts && test -f apps/web/src/components/ui/button.tsx && test -f apps/web/src/components/ui/card.tsx

## Observability Impact

Component import verification: Button and Card components can be imported and render without errors.
