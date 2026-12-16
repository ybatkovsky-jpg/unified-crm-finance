# CRM Automated UAT — controlled acceptance plan

Baseline engineering acceptance: 459e24be0fe5efc68780204c329c35e95ff7a37f; docs-only 5366b6396da38b945e17b86cca1d5ea26432904c. E01–E08 remain accepted in their bounded engineering scope. UAT is a separate phase, not release authorization.

## Scope and sequence
| ID | Scope | Acceptance evidence | State |
|---|---|---|---|
| UAT-01 | Route inventory, page load, navigation, responsive layout, form validation, filters, details and buttons | Per-case screenshot/results; no unexpected errors | First desktop list-page batch implemented; detail/mobile/other actions pending |
| UAT-02 | Three end-to-end orders: normal kitchen, complex multi-supplier order, exception/rework | UI actions, entity IDs, timestamps, state transitions and independently expected amounts | Pending |
| UAT-03 | All eight existing roles; own/foreign records, direct route and object/API denial | Separate browser sessions, expected access matrix, persisted state | First section matrix and manager scope implemented; deeper role writes pending |
| UAT-04 | Cancel, retry, duplicate submission, shortages, payment exceptions, rejected changes, loss/reopen | Negative cases and invariant preservation | Pending |
| UAT-05 | Independent financial oracle: exact receipts/costs/margin/debt, budget, bank, close periods | Expected vs actual in kopecks, discrepancy report | Pending |
| UAT-06 | Isolated concurrent workload at 5/10/20/50 sessions, mixed read/write | p50/p95/p99, throughput, errors, contention and invariant reconciliation; thresholds agreed before release | Pending |
| UAT-07 | Desktop/mobile, visual and usability review, interaction steps, accessibility | Screenshots, reproducible findings; staff confirms real workflow fit | Pending |
| UAT-08 | Minimal defect fixes, retest and cumulative CI on exact code SHA | P0/P1 closure or explicit owner disposition, no weakened tests | Pending |
| UAT-09 | Evidence report and go/no-go recommendation | Owner/staff signoff and separate operational gate evidence | Pending |

## Initial execution
New CRM automated UAT workflow runs on feature/crm-engineering only, with disposable PostgreSQL, local-only browser origin, synthetic fixtures, no real mail/bank/telephony, no production secrets, no GHCR/Coolify/deploy. Build local image, migrate and seed --pilot. Existing cumulative CI remains unchanged. First batch: real login forms for all eight roles plus separate foreign manager; 37 admin routes (including settings redirect); 7 non-admin roles × 9 section routes; manager contact/deal creation via UI and foreign object access rejection. API used for user fixture provisioning and independent assertions only; no mocks. Evidence results.json, screenshots and exact CI SHA. Findings, including test-script defects, are classified before fixes. 403 observations on restricted subresources are not automatically app defects; inspect against authorization policy. Route success alone is not functional acceptance. Later UI actions must not be credited to HTTP-only fixtures.

## Gate rules
No production access or main changes. Existing mandatory SSH credential rotation and history remediation remain release blockers. No deployment, actual live UAT, real customer data, staff training, production load or field metrics are claimed. Automated simulated UAT is evidence, not owner/staff sign-off. Do not equate passed initial tests with 100% UAT. Stop for confirmed security/data-loss defects; preserve tests and exact evidence.

## UAT-01/03 initial batch triage (2026-12-16)
- Baseline 88077008: 98/113 passed, 15 failed, 23 observations. The first run's contact test used an invalid surname, making its dependent object-scope check inconclusive.
- c2c3911: CI 49723009103 = 112/114 passed; 37 admin routes, 63 section cases, 9 logins, UI contact and deal creation passed. CRM container 49723009066 and E02 browser 49723009055 passed. Remaining two object-scope assertions were 403 vs expected 404 (artifact 16964083476); no returned foreign record established. Both GET routes previously loaded an unscoped object and denied it afterwards, disclosing existence. The patch scopes each query by actor and preserves 404 tests, additionally comparing foreign and absent response bodies; writes are unchanged in this patch and need separate negative tests. 23 observations are 403 on analytics or finance subresources; authorization policy and UX classification still pending. UAT-01/03 not accepted yet; next SHA requires cumulative CI.

### Cumulative regression and role dashboard follow-up
- f8b5ade: CRM container 49723821062 passed 765/765 unit/integration tests in 60 files, then stopped at the legacy smoke expecting 403 for foreign contact GET. E02 browser 49723820926 passed. Update smoke expectation to exact 404 on detail GET for foreign and missing contact/deal; retain all write permissions and 403 checks. Add independent foreign PUT/PATCH/DELETE checks and verify owner record remains intact. These are isolated API assertions through authenticated browser contexts, not UI edits.
- Artifact 16964083476: all 23 observations are HTTP 403 (procurement-metrics 10, team-performance 5, funnel 4, finance/summary 2, margin 2; counts are tracked from raw artifact). No authority expansion. Analytics must distinguish inaccessible/failed data from numeric zero and hide links to denied report cards. Procurement landing must keep operational links when metrics are forbidden. Add installer and storekeeper browser checks; 120 planned cases. Other observations and deeper access checks remain open until new evidence. UAT-01/03 remain unaccepted.

### UAT-02a: first real browser sales slice (implementation, not acceptance)
- Use synthetic kitchen 446,200 RUB and the contact created by the initial manager session. Gate execution on all 120 UAT-01/03 cases passing within the same browser run. If that gate fails, record UAT-02a as blocked; do not make order writes. This is a separate four-case extension, yielding 124 planned cases when eligible.
- Browser actions: choose existing customer in the deal form, create linked deal, create draft commercial offer, set sent and accepted status (no actual email), create project and contract together. API only reads independently to verify ownership, amount, version, number, links, stage and draft contract; no API-only writes in this slice. Capture screenshots and synthetic IDs. This is only sales-to-order creation; signature, real payment, production, procurement, warehouse, installation, acceptance, financial oracle and two additional orders remain pending. The 70/30 plan is not independently verified by this slice.
