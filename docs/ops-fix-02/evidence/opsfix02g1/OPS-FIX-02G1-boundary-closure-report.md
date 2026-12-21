# OPS-FIX-02G.1 — Numeric Boundary Closure

Runtime commit `5911bb01bff3283e1210eaf9ce6a32528e794df9`, branch `fix/warehouse-integrity`, parent c2fbe3f (OPS-FIX-02G). No merge/rebase/deploy, main untouched by this work.

## Changes to close WH-REV-02

- `warehouse.ts quantityMicros`: removed magnitude-growing `noise`. Acceptance now requires: finite nonnegative number (zero only where allowed), rounded integer micros safe, and exact round-trip `micros / 1e6 === input`. `1000000000.0000005` rejected. No positive tolerance.
- `microsToQuantity`: safe integer + reversible boundary check `Math.round(value*1e6)===micros`; `Number.MAX_SAFE_INTEGER` micros rejected because reverse is not exact. Largest verified exact boundary `9007199254.74099` ↔ `9007199254740990` micros accepted on zero-balance card; DB item quantity and in movement quantity equal exactly.
- `safeAddMicros`: every intermediate sum (BOM used+input, addressed reservations reduce, own usable reduce, manual FIFO total, stock `in` additions, available after own reservation consumption/release) is checked safe integer nonnegative; overflow→Conflict409 rather than silent float. Final stock values still require safe integers, nonnegative and quantity−reserved=available.
- Normalized quantity `microsToQuantity(inputM)` written consistently to new manual `WarehouseReservation.quantity/remaining`, release/out movements, stock transaction.quantity and stock balances; raw input is no longer written to journal after separate rounding. Existing address reservation logic preserved.
- **Analogous purchase-demand.ts fixed:** strict exact round-trip in `toMicros` (removed same growing `representableNoise`); added `fromMicros` output boundary and `storedSignedMicros` for exact recovery of potentially negative historical remaining. Existing demand tests11 pass, including OLD-01 policy/overallocation behavior. Report `opsfix02g1-uat06` confirms complete legacy OPS-FIX-01 business flow still passes10/10.
- Added regressive tests in `warehouse-integrity-hardening.test.ts`: reject `1000000000.0000005`, accept `1000000000.000001`; reject `9007199254.740991`, accept `9007199254.74099` exact; reject `microsToQuantity(Number.MAX_SAFE_INTEGER)`; `safeAddMicros(9007199254740990,2)` throws. Total new test file9 tests.

## Verification on final code 5911bb0

- `npx tsc --noEmit` exit0; `npm test`: **1235 passed /10 skipped**, 113 passed files+7 skipped; production build exit0 (first run hit transient Node UV assertion before compilation, immediate clean retry succeeded; final build used).
- Isolated `unified_crm_uat07_final`, server3153 final build: UAT-07 API harness `uat07_02g1_api.py` → **11/11 PASS** (`uat07-02g1-results.json`, console).
- G.1 live boundary/review checks `opsfix02g1_review_checks.py` → **7/7 PASS** (`opsfix02g1-review-checks.json`, console, valid-boundary DB confirmation): rejects `1000000000.0000005`, unsafe max `9007199254.740991`, boolean true, `1e15`; missing key rejected; valid large six-decimal accepted exactly on zero-balance card DB quantity and movement both9007199254.74099; concurrent normalized same article [409,201], count1, sanitized409. Overflow adding it to existing stock10→409 `Переполнение суммы складского количества` with unchanged state (covered safe sum).
- Real headless Chrome restarted fresh to clear old log buffer; final UI **14/14 PASS** on final build: widths360/768/1440, search/empty, card/history, forms in/reserve/out/release, insufficient400 unchanged, accountant form hidden. Events: benign `/favicon.ico` 404 and intentional `/api/warehouse/<id>/transactions`400. No ERR_CONNECTION_REFUSED on fresh log. Updated results/screenshot console `uat07-ui-results.json`, `uat07-02g1-ui-console.txt`.
- **Independent UAT-06 regression repeated on fresh clone `unified_crm_uat06_02g1` original TEMPLATE + all migrations, separate server3154 same final build.** Original `opsfix01f1_e2e.py` copied with only BASE/DB/output paths changed (`opsfix02g1_uat06.py`); **10/10 PASS** (`opsfix02g1-uat06-results.json`, fixtures, console). Confirms BOM/RBAC, PR/idempotency/email, invoice/approval/payment, finance oracle, final integrity after new strict numeric checks and mandatory warehouse keys. No final synthetic data reused from prior run (new stamp).
- CI: run `50799164425` on5911bb0 launched; result separately.
- Still no merge/rebase/deploy; main externally at0d9393e, not touched. No new functionality beyond reviewed closure.

## OPS-FIX-02G.1 final CI SUCCESS

- Final HEAD `5911bb01bff3283e1210eaf9ce6a32528e794df9`; CI CRM container run **50799164425 — SUCCESS**: build image, in-container type/tests, full smoke-pilot, backup recovery all passed. Log `opsfix02g1-ci-watch.log`.
- Final evidence on this HEAD: API11/11, G.1/review checks7/7, UI14/14, independent UAT06 fresh-clone10/10, full Vitest1235 passed/10 skipped, tsc/build exit0.
- Ready for Vera independent verdict on WH-REV-02 closure and OPS-FIX-02 final closure. No merge/rebase/deploy.
