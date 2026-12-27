# FIN-D.2A — operational integrity remediation

Status: implementation candidate; exact-SHA CI passed, independent acceptance pending.

Product branch `wip/fin-sec01-broker`, commit `b031ab4123bced1dfd1a5a2d2c46329a00979b7c`, includes foundation `861dda8a` and preceding finance authorization fix `0adee308`.

## Changes and scope

- Additive migration 134 preserves migration 133 and existing audit records. It captures the current project contact for legacy claims, with no evidence of the original contact at creation for historical rows. New claims capture the contact at creation.
- PostgreSQL validates permitted transitions, terminal immutability, approval/closure metadata, warranty window, act linkage, and version/event coupling. Every new case version is paired with an immutable event in the same transaction. Old events retain null `claimVersion`.
- Draft line replacement preserves IDs and marks omitted lines cancelled. Reject/cancel clears pending financial obligations for the operational-only workflow. Closing with unsettled obligations is blocked.
- HTTP mutations validate current session and actor inside the transaction. Project access and responsible-user eligibility are checked, accountant access is read-only, and paginated lists are scoped.
- Financial settlements, posting, compensation, stock effects, and claims UI remain subsequent work under the approved FIN-D.2 plan. Production runtime provisioning and prior finance security gates remain open.

## Verification

| Check | Result |
|---|---|
| Fresh PostgreSQL migrations through 134 | PASS |
| Filled upgrade 133 → 134, legacy IDs/history and new versioned event | PASS |
| PostgreSQL operational workflow, scope, direct tampering, concurrency, line editing and contact immutability | PASS |
| Actual Next HTTP, cookies, session guard, pagination, draft lines, RBAC, approval, blocked close and logout | PASS |
| Exact active PostgreSQL ACL manifest | PASS, 10 roles, 77 table grants, 122 column grants, 1 sequence grant, 197 function ACL, 5 default ACL, 26 definer functions |
| TypeScript | PASS |
| Vitest | 1772 passed, 10 skipped (151 files passed, 7 skipped) |
| Local Next production build | **Corrected (D2A-R07):** final exact-SHA `next build` PASS uses Next.js 16.5.1 **(Turbopack)**, not webpack; see `fin-d2a-review/final-b031/b031-build.log` and remediation-2 `fin-d2a-review/remediation2-eb3c1571/d2ar2-build.log`. Earlier wording "webpack build" was inaccurate. |
| GitHub CRM container | [Run 52101303440](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52101303440), exact-SHA smoke PASS (image build, typecheck/tests, pilot and backup recovery); optional legacy-upgrade and dependency-evidence jobs skipped |

Reproducible checks are in `apps/web/scripts/fin-d2a-claims-db-verify.ts`, `fin-d2a-claims-upgrade-db-verify.ts`, and `fin-d2a-claims-http-verify.ts`. The PostgreSQL and HTTP checks ran on isolated local instances. Independent acceptance remains pending. Main merge and production remain held until the authorized gates are satisfied.
