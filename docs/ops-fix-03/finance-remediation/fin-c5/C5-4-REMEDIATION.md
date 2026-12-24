# FIN-C.5.4 remediation R01–R06 — implementation progress

> Исторический снимок промежуточного состояния. Все перечисленные pending-пункты закрыты проверками из [C5-4-FINAL-VERIFICATION.md](C5-4-FINAL-VERIFICATION.md).

Product `6146e48b5e8757f193cba8d5f8cc9f6e9eb95e5a`; production code from `37bdb398…`, schema108.

- R01: partial direct invoice pay without input idempotencyKey denied before rows. Real HTTP RT01 →400, no invoice_payment. Full payment still allowed without key when no excess (existing B2 behavior). 
- R02: inside financial tx object access uses fresh.roleCodes/fresh.id; transaction/sync actor fresh. Outer quick session gate remains but cannot grant write: fresh recheck mandatory. Dedicated revoked-role HTTP test pending.
- R03: offset calls same assertInvoicePaymentApproval fingerprint. RT03 realPG changed supplier after approval → offset denied, credit/movement unchanged. HTTP approval fixture created before offsets.
- R04: replay result marked replay true; saved transaction and paymentId lookup returned; notify guarded by !replay. Dedicated notify spy pending.
- R05: syncInvoiceCashflow includes OFFSET sums and accepts source payment|offset; partial plan amount reduced to remaining, full plan paid, audit offset_reduction not realize; called inside offset tx. Dedicated plan partial/full assertions pending.
- R06: offset active project checked deletedAt null for all roles and replay manager scope; advance replay same. Direct Prisma soft-delete fixture was rejected by existing DB guard so RT07 dedicated valid domain deletion test not completed; code check only.
- kopeck Number.isSafeInteger added.

Evidence final-ish6146e48b: service realPG PASS T01,T02,T05,T06,T07,T08,T09,T10,RT03; HTTP PASS RT01 + advance auth/replay/changed + offsets30/20 no cash + control180k direct130 after offsets + concurrent T04 direct wins. Vitest1728 passed/10 skipped; canonical14/14 PASS; tsc0; build PASS (built after product fixes).

Still pending before final re-review: R02/R04/R05 dedicated tests, RT07 deleted-project valid path, RT08 inter-project, RT09 forced both concurrency orders, RT10 full C5.3 matrix, B2 HTTP after latest cashflow changes, archive/send Vera. No approval director implementation (C5.5 gate).
