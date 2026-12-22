# OPS-FIX-03F — final engineering acceptance and closure

**OPS-FIX-03F: PASS — ACCEPTED / CLOSED. F validation CLOSED; E4 regression CLOSED; E3 regression CLOSED. Engineering acceptance GO. Merge/production deploy HOLD pending owner and remaining plan/G.**

- Accepted exact candidate: **`a136bdfc82630187ba3d9889c99db4657cfd2233`** (`wip/ops-fix-03f`).
- Accepted evidence: **`acceptance/opsfix-03f-evidence` commit `051d8994652f02b25f56818d581dd300cc92101f`** (parent `da3f9d66d92f787e7c62b16dd0462155e07d7945`), directory **`docs/ops-fix-03/evidence/03F/`**.
- Final exact-SHA container CI: **run `50987440133` — SUCCESS**. Jobs: smoke success (image build, TypeScript/tests, pilot, backup recovery); `legacy-upgrade` and `dependency-evidence` skipped by design; legacy smoke markers preserved.
- Vera verified published evidence independently on GitHub: final F live log counts and sequence, all E4 markers, E3 report SHA and all53 statuses, CI job statuses; runtime/migrations unchanged `514929e3 → a136bdfc` — only `apps/web/scripts/opsfix03f-live.py`, +66 lines,0 deletions.

## Final regression — one immutable SHA, three independent fresh cycles

Every cycle used clean local cloned DB from accepted D8 template, new guarded seed, fresh empty loopback mailbox, independent server, and exact rebuild as applicable. Services stopped. No production DB/mail.

| Cycle | Result |
|---|---|
| F live final | exit0; **9/9 PASS markers**; **81/81 F_DENIAL = 80×HTTP400 + 1×HTTP403**; every rejection nonempty and before/after snapshots identical |
| E4 live regression | exit0; **24/24 required accepted markers**; expected injected audit CHECK failure/500 rollback probe present |
| E3 Chrome regression | exit0; report SHA exact a136bdfc; **53/53 PASS**; **45 PNG**; all11 marker groups |
| tsc | 0 errors |
| full Vitest | **1666 passed / 10 skipped**,132 files passed/7 skipped |
| Next build | **2/2 PASS** (independently exact E4 and E3 cycles) |

F live final markers: `F_DATE_CREATE_PATCH_REPLAY_PASS`, `F_CREATE_PARTNER_REFERENCE_PASS`, `F_FIELDS_PRODUCTION_ATOMIC_PASS`, `F_DATE_MAIL_PARITY_PASS`, `F_FIELDS_STAGE_ATOMIC_PASS`, `F_E_AUTH_ATOMIC_PASS`, `F_QUANTITY_BOUNDARIES_PASS`, `F_DELETED_PARTNER_REPLAY_PASS`, `F_LIVE_PASS`.

Deleted-partner replay was added to the harness from Vera's exact patch, applied locally by executor. Flow: create with active partner201 → exact replay same key201/same ID/no changes → DELETE `/api/counterparties/{id}`200 and deletedAt set → exact replay after deletion201/same ID, Production/Idempotency/Outbox counts unchanged, only counterparty deletion flag changed → new idempotencyKey with deleted partner400 "Партнёр недоступен.", snapshot unchanged.

## Accepted F implementation summary

- F1 audit: `689eba0f` static findings F01–F05 and plan. F1.2/F2 field inventory committed.
- Strict shared calendar date parser and parity across production create/PATCH, lifecycle, mail confirm-date and production-list UI: `0789df0d`, `690dc15f`, `0f1ffd67`, `7788ba93`, `f6fa065b`; boundary tests `1c9ff40d`, plus API/mail tests `b87cdcf5`, `b02797c7`. Date-only contract rejects offsets/timestamps/invalid leap/month/day/reversed persisted range, supports valid leap date UTC, null/empty clear and omitted PATCH retain; actual stage instant semantics unchanged.
- F3 validation hardening: `c2cc6965`, scoped empty guard/project-stage replay compatibility `52066bbf` / `611?`; final validated production-only guard `615b3a01` (with duplicate/equivalent branch history as recorded). Empty/mixed unknown payload rejected; attrs/status/partner/progress/stage fields validated; explicit null/empty status and malformed completion rejected; valid fractional progress12.5 preserved; completedAt server-owned consistent; rejections atomic. Existing project-stage empty completed replay preserved.
- Create partner validation after authorized replay lookup, new creations only: `d43d2ba7` and focused `514929e3`; allows legitimate replay after deletion, rejects deleted/unknown/blank/mismatched new partner.
- Shared quantity mechanism verified: numeric only, positive, at most6 decimal places, integer micro-unit safe range, bounded by BOM demand/allocated demand/own reserve/available stock; no rewrite needed. Live harness added 24 negative quantity checks across allocation/reserve/warehouse and two create partner-denial checks: `d071fcc0`.
- Deleted-partner replay integration harness accepted on exact final candidate `a136bdfc`.

## Real regression found during executor local testing and resolved

At intermediate `2fe894c3`, global empty guard in shared `objectBody` broke existing `project-stage-lifecycle.test.ts` case expecting empty PATCH of a completed project stage to preserve `completedAt`. Executor returned exact failure; Vera scoped rejection to production mutations (`52066bbf`/`615b3a01`), full Vitest then1666 passed. Earlier ec02bb07 `next build` post-output Windows libuv exit assertion was a transient environment flake; same-SHA retry exit0 and all final exact builds exit0. Historical failure logs preserved locally; not product failures in final accepted candidate.

## Evidence contents

README; final-live (UTF8 decoded console, raw cp1251, seed, loopback/server logs); e4-regression (console UTF8+raw cp1251, seed, logs incl expected injected audit error); e3-chrome-regression (`report.json`,45 PNG, console, seed, loopback/server logs); final-preflight (tsc, full Vitest, exact build logs); `ci-50987440133.txt`. Secret-pattern scan of normalized evidence text logs found no secrets.

## Vera's independent verification limitations (explicit)

She did not rerun tests herself or individually visually inspect all45 PNGs; tsc/full Vitest/two builds were cross-checked from evidence README rather than every raw log; CI job statuses verified directly, exact run-to-SHA binding recorded in evidence and not separately via workflow metadata. Nonblocking CI maintenance warning: Node.js20 deprecation for `actions/checkout@v4`.

## Plan status

OPS-FIX stages A–F accepted/closed = **6/7**. Next stage **OPS-FIX-03G** (full integration regression/repeated UAT) remains; UAT-08 and future gates remain HOLD until instructed. E nonblocking backlog remains `alertdialog` semantics and searchable warehouse production selector. Do not merge to main/deploy yet: owner authorized final consolidation only after entire plan and final green integrated regression.
