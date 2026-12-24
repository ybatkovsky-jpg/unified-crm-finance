# FIN-C.5.3 R07–R08 final local fixes

Product `38671dd26d464e0cf0cd4427c900faffedc5a29c`; schema108 unchanged.

- **C53-R07 concurrent delete:** `projectPayments.delete` now U fresh? existing delete method uses F3 then `lockProjectPayment(tx,id)` BEFORE OFFSET aggregate/check. Offset service locks same F3/project/stage, so race serialized. RT07 marker `C53_RT07_CONCURRENT_DELETE_OFFSET_ATOMIC_PASS winner=delete`: either delete succeeds and offset rejects no movement, or offset succeeds and delete controlled ConflictError; exactly one fulfilled, no FK error/partial state.
- **C53-R08 excess idempotency:** after applied/excess split, `excess>0 && !idempotencyKey` throws ValidationError before category/command/Transaction/document/credit/stage rows. Pure excess on already paid/covered stage also requires key. Normal full equal-plan without excess remains allowed; partial still requires key. RT08 markers no-key excess and no-key pure overpay denied zero rows; keyed overpay1100 stage1000 succeeds one credit.

## Final verification product38671dd2
- Fresh108 DB matrix T01–T13 plus RT01–RT09/RT07/RT08 PASS (`c53rr-logs/db-matrix.log`; expected closed-period error logged internally with rollback).
- Real HTTP PASS on final product: record admin201/replay no duplicate/changed409, storekeeper403/anon401 no rows, foreign403 no change, offset201 partial/no cash, replay200 same movement, changed409.
- Canonical FIN-A/B/C 14/14 PASS. Vitest1728 passed/10 skipped. tsc0. Next build PASS.
- No OBS recurrence. Main/merge/deploy/prod and C5.5+ remain HOLD; Vera authorized move to C5.4 after these checks.
