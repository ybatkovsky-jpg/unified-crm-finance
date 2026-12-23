# FIN-R01 project revenue recognition UI — Lev implementation

Runtime `wip/fin-r01s1-b2` commit **`e80b7c097219853b77b2e09cbcadc6a0314be1ee`** (parent `56a9f6d8`); follow-up test commit **`04bd09488094a85d926099f06503a0d35ac48924`**. Owner directive: Vera does what she can; Lev remaining development. No migration/schema change.

## Added

- `src/lib/api/finance-recognition.ts`: typed client for obligations/allocations/revenue list and Idempotency-Key reversal.
- `src/components/projects/finance-recognition-card.tsx`: client card showing contract obligations, allocations with net recognized amount, revenue ledger originals/reversals with period and reason; finance-authorized users can add obligations (rubles input converted exactly to kopecks), allocate to a draft act/open obligation, reverse original recognition with reason (one reversal button hidden after reversal).
- `src/app/(app)/projects/[id]/page.tsx`: imports card and renders inside `canSeeFinances` card after acceptance acts; finance write flag for admin/director/accountant; acceptance sign onUpdate increments financeRefresh so card reloads new revenue rows after signing.
- Diff 3 files +331/−1.

## Verification

- `npx tsc --noEmit`: exit0 (`tsc.log`).
- Full Vitest first run: 1 failure in known flaky `learning/source-refs.test.ts` timeout 5000ms (remained 1 failed/1684 passed; preserved `vitest-first-flaky-timeout.log`); isolated retry of that file **22/22 passed in ~1.20s** (`vitest-isolated-retry.log`); full rerun exit0 **134 files passed /7 skipped; 1685 tests passed /10 skipped /0 failed** (`vitest-full-retry.log`). Same historical flake recorded in B1 evidence.
- `npx next build`: exit0; generated next-env restored (`next-build.log`).
- Client API unit tests added in follow-up `04bd0948`: 5 tests covering project list routes, exact-string POST bodies for obligations/allocations, reversal `Idempotency-Key` header/body, API error mapping to ApiClientError409 and pre-network validation; targeted `npx vitest run src/__tests__/api/finance-recognition.test.ts src/__tests__/finance/recognition-input.test.ts` exit0 **14/14 passed** (`client-api-tests.log`); `tsc --noEmit` exit0 after mock typing fix (`tsc-after-client-tests.log`).

## Limits

- No real browser interaction/screenshot performed yet; UI tested only tsc/build plus underlying backend/harness from commit56a9f6d8. Browser acceptance remains pending.
- UI is functional minimal controls, not final design review; cost/WIP/R02+ and reports/R09 remain.
- No new DB test needed for pure client/UI change; prior backend real-PG19/19 at56a9f6d8. Main/fix/prod/deploy untouched.

## Follow-up read-permission fix — runtime `e35774c59669be42c9a082d17dd60496c5b65a19`
- Found integration mismatch: project page renders finance recognition card for all hasSection('finance') roles (incl. manager_designer, supply), but five GET list routes rejected anyone without canRecordFinance. GET now requires only logisticsActor('finance'); POST/reverse writes remain canRecordFinance-restricted. tsc exit0. No browser/API auth harness run; logic reviewed from ROLE_MATRIX.

## Follow-up route permission tests — runtime `60b106a3aa6d53a6bc080f9dc0093fc3363d910e`
- 4 tests with hoisted mocks: manager_designer finance reader GET obligations/cost-events200, non-writer POST obligation403 without mutation, accountant POST201. Targeted vitest4/4 PASS, tsc exit0. No live browser.
