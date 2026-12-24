# FIN-R01 — real authenticated HTTP smoke on built Next server (no browser)

Exact runtime tested `wip/fin-r01s1-b2` HEAD `3710b5f9` (wait: after round23 commit201cf457 only tests changed; runtime build at3710 includes all app code through result UI; endpoint/behavior same current HEAD201cf457). Fresh disposable PostgreSQL DB `unified_crm_fin_smoke`: all84 migrations, `prisma/seed.ts` admin seeded, fixture via repositories (contract100000 RUB, two acts, obligation10,000,000 kopecks, allocations4,000,000+6,000,000).

Built app `npx next start -p 3123` local. Real HTTP via Python urllib cookie jar:
1. POST /api/auth/login admin@local ->200 admin.
2. GET obligations ->200 one; GET allocations ->200 two.
3. POST /finance/cost-events Idempotency-Key smoke-cost-key-00000001 MATERIALS3,600,000 ->201 WIP.
4. PATCH /api/acceptance-acts/{act1}/sign ->200 signed (same transaction revenue + WIP release).
5. GET revenue-recognitions ->200 original4,000,000; cost-events -> original WIP3,600,000 + release WIP−3,600,000 + COGS+3,600,000.
6. GET /finance/result ->200 recognizedRevenue4,000,000, cost3,600,000, gross400,000, WIP0, margin1000bp (10%).
7. POST /finance/revenue-recognitions/{id}/reverse Idempotency-Key smoke-reversal-key-00000001 reason ->201 REVERSAL−4,000,000.
8. GET result -> recognizedRevenue0, cost0, gross0, WIP restored3,600,000, margin null; cost-events ->5 recognition rows incl release reversals.

Result **11 PASS /0 FAIL** (`authenticated-http-smoke.log`). This closes authenticated server/API smoke gap created by earlier route-only/DB-only checks. Server stopped; disposable DB and NOLOGIN role dropped. Actual browser click/screenshot UI remains NOT RUN. Main/fix/prod/deploy untouched.
