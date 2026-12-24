# G4-01A replay and idempotency evidence

Run `r20261223-g4a-04`, candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d`. Source: `report.json` `data.replayContracts` plus `data.invoicePaymentContract`.

| Scenario | Expected contract | Observed | Snapshot/state check |
|---|---|---|---|
| productionSameKeyIdentical | 201, same production id is a successful idempotent replay | 201 — same production id | unchanged |
| productionSameKeyChanged | 409 conflict: same key with changed payload | 409 — `Ключ идемпотентности уже использован с другим содержимым запроса.` | unchanged |
| invoiceSameKeyIdenticalUnpaid | 409 existing payment key while invoice still unpaid | 409 — `Этот запрос оплаты уже проведён.` | unchanged |
| invoiceSameKeyChangedUnpaid | 409 existing payment key wins before payload amount comparison | 409 — `Этот запрос оплаты уже проведён.` | unchanged |
| invoiceNewKeyAfterFull | 409 invoice already paid | 409 — `Счёт уже оплачен.` | unchanged |
| invoiceSameKeyIdenticalAfterFull | 409 invoice already paid (paidAt check precedes key lookup) | 409 — `Счёт уже оплачен.` | unchanged |
| completionReplay | 409 project already closed | 409 — `Заказ уже закрыт.` | unchanged |

The first partial payment used the original stored body object unchanged on replay; the second payment used key K2. The first payment 100,000.00 left paidAt null; remainder 80,000.00 set paidAt. No duplicate expense rows appeared in any replay. Detailed request bodies, transaction IDs and messages are in `report.json` `data.invoicePaymentContract`.

Source contract reference at candidate `db13ea41` (unchanged from `a136` runtime): `apps/web/src/app/api/invoices/[id]/pay/route.ts:79-153`; `apps/web/src/lib/db/production-integrity.ts:43-50,80-84`; `apps/web/src/lib/db/projects.ts:560`.

