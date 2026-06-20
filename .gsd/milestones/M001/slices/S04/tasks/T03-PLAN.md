---
estimated_steps: 1
estimated_files: 2
skills_used: []
---

# T03: Create theme provider for dark/light mode

Create src/components/theme-provider.tsx as a client component wrapping next-themes Provider. Install next-themes dependency. Update root layout.tsx to wrap children in ThemeProvider and add suppressHydrationWarning on html tag for SSR compatibility.

## Inputs

- `apps/web/src/app/layout.tsx`

## Expected Output

- `apps/web/src/components/theme-provider.tsx`
- `apps/web/src/app/layout.tsx`

## Verification

test -f apps/web/src/components/theme-provider.tsx && grep -q 'ThemeProvider' apps/web/src/app/layout.tsx

## Observability Impact

Theme toggle verification: Theme can be switched and persists across page navigation.
