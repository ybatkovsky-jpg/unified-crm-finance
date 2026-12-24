# FIN-C.5.4 — supplier advances and non-cash invoice offsets

> Исторический отчёт первой подачи. Актуальные результаты и снятие pending-пунктов (T04 оба порядка → RT09A/B; T05 другой проект → RT08; T12 C5.3 regression → RT10; RT04/RT07/RT11/RT12) — в [C5-4-FINAL-VERIFICATION.md](C5-4-FINAL-VERIFICATION.md).

Status implementation + matrix evidence awaiting Vera. Final product `0285c51faa3f737591bde37f6caa53e6917104a9`; product code unchanged from `627785bb…` except test scripts after. Schema108; no new migration.

## Implementation
- `financeSupplierCredits.createAdvance`: fresh U0/U1, F3, C4 `SUPPLIER_ADVANCE`, P8 Project, supplier/category; one expense Transaction source supplier_advance, one SUPPLIER_ADVANCE cash doc, one FinanceCredit original=remaining=full cash amount. replay same key/actor/hash returns saved result, changed409; no key invalid.
- `offsetSupplierCreditToInvoice`: fresh U0/U1,F3,C4,P8 Project,Invoice,FinanceCredit; approved invoice only, same project AND supplier; capacity total−direct payments−prior offsets, credit remaining; one movement/command, no cash Transaction/CostEvent; full settlement sets invoice paidAt. replay same movement200, changed409.
- Existing `POST /api/invoices/[id]/pay` integrated (no parallel direct mechanism): U0/U1 fresh financial actor,F3,C4 INVOICE_PAYMENT,P8 Project,Invoice; remainder subtracts prior OFFSETs; generated/request command key gives persistent replay; changed payload/actor409; typed direct Transaction source invoice_payment unchanged. Existing B2 approval/fingerprint checks retained.
- HTTP routes `/api/finance-supplier-advances` and `/api/finance-credits/[id]/offset-invoice` require real finance session; unauthorized401/forbidden403/replay200/new201.
- SupplierBalance accepts applied offsets: total−direct paid−offset remaining. debts and order-finances aggregate INVOICE OFFSET movements. Bank matching suggestion and confirmation subtract offsets so already advance-settled invoice is not re-paid by bank match. Raw advance never counts as direct invoice payment.

## Matrix C54-T01…T12
| ID | Result |
|---|---|
| T01 | PASS service+HTTP: advance50000 one expense/cash doc/credit exactly50m kopecks. |
| T02 | PASS service+HTTP: offsets30k+20k reduce credit to0, invoice debt180k→150k→130k, no cash/CostEvent. |
| T03 | PASS HTTP final control: direct invoice pay130000 after offsets50000; Invoice paid, invoice_payment one130k, remainder capacity subtracts offsets. |
| T04 | PASS real HTTP concurrent direct60k vs offset60k invoice100k: exactly one200 winner direct, coverage60k not120k, credit100k unchanged, no overcover. Reverse winner order remains for C5.6 integration matrix. |
| T05 | PASS supplier scope wrong supplier test realPG; service additionally exact same project and DB guard; dedicated other-project case not separately run. |
| T06 | PASS non-approved(received) invoice offset denied no credit/movement change; DB guard too. |
| T07 | PASS service/HTTP replay and changed payload for advance, offsets; also invoice pay replay/changed in HTTP control. |
| T08 | PASS realPG closed period: advance Transaction period guard rejects whole tx; offset movement guard CRM_PERIOD_CLOSED rejects; credit/movement/cash counts unchanged, managed reopen cleanup. |
| T09 | PASS service/HTTP: one expense advance, CostEvent0, no RevenueRecognition; offset no Transaction/CostEvent; inventory/WIP untouched (no calls). |
| T10 | PASS realPG debts.getSummary invoice180k shows payable130k, no marker mismatch; supplierBalance includes appliedOffsets5m direct0; order-finances/matching integrated; unit matching/debt tests PASS. |
| T11 | PASS HTTP control exact total project cash expense180000 = advance50000 + direct remainder130000; CostEvent0. |
| T12 | Regression evidence: full Vitest1728 passed/10 skipped; tsc0; Next build PASS; canonical FIN-A/B/C14/14 PASS on product code627785bb (same production code as final test-script-only SHA); FIN-B2 invoice HTTP smoke PASS on integrated pay route. C5.3 matrix not rerun in this round after C5.4 changes; its canonical/r03 subset passes, dedicated regression to include before final closure. |

Logs: `c54-logs/db-matrix.log`, `http.log` markers C54_HTTP_ADVANCE_ADMIN_REPLAY_FORBIDDEN_PASS, C54_HTTP_OFFSET_SCOPE_REPLAY_NO_CASH_PASS, C54_T03_T11_HTTP_CONTROL_180K_EXACT_PASS, C54_T04_HTTP_CONCURRENT_DIRECT_OFFSET_NO_OVERCOVER_PASS winner=direct; `b2-invoice-regression.log` FIN_B2_HTTP_SMOKE PASS.

## Limits / required C5.5 gate
Director approval for supplier advance is NOT implemented in C5.4 and is mandatory C5.5 before any production use; functionality stays HOLD. C5.5 refunds/approvals, C5.6 integration, C6, main/merge/deploy/prod not touched. No OBS-01 recurrence in final canonical. No approval bypass claimed; direct HTTP approval used a real approved fingerprint fixture.
