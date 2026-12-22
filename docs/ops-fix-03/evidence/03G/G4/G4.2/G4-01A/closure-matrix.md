# G4-01A closure-condition matrix

Run `r20261223-g4a-04`, candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d`. Source: `report.json` `data.closureConditionEvidence` and `data.blockedCompletions`.

At every negative checkpoint the harness called real `POST /api/projects/{id}/complete` as admin, asserted HTTP 409, asserted every currently unmet condition label was present in the response message, and asserted a full read-only snapshot before/after was equal. All seven keys were observed false at least once and all seven were true at final readiness; then completion returned 200.

| Condition | # false/409 checks | First natural false checkpoint | Failure evidence | Final met |
|---|---:|---|---|---|
| `contract_signed` | 1 | after convert before contract signing | 409; `Договор подписан` present in response; snapshot unchanged | **true** |
| `stages_completed` | 8 | after convert before contract signing | 409; `Этапы заказа завершены` present in response; snapshot unchanged | **true** |
| `work_completed` | 1 | after production activation before completion | 409; `Производство, поставки и монтаж завершены` present in response; snapshot unchanged | **true** |
| `act_signed` | 4 | after convert before contract signing | 409; `Акт приёмки подписан` present in response; snapshot unchanged | **true** |
| `client_paid` | 3 | after convert before contract signing | 409; `Все деньги клиента получены` present in response; snapshot unchanged | **true** |
| `supplier_invoices_paid` | 4 | after production activation before completion | 409; `Все счета поставщикам оплачены` present in response; snapshot unchanged | **true** |
| `designer_bonus_paid` | 6 | after convert before contract signing | 409; `Бонус дизайнеру выплачен` present in response; snapshot unchanged | **true** |

## Natural condition timeline

| Checkpoint | contract | stages | work | act | client_paid | supplier_paid | bonus_paid |
|---|---|---|---|---|---|---|---|
| after contract signing | true | false | true | false | false | true | false |
| after prepayment | true | false | true | false | false | true | false |
| after final client payment | true | false | true | false | true | false | false |
| after acceptance act before settlements | true | false | true | true | true | false | false |
| after full supplier invoice payment before bonus | true | false | true | true | true | true | false |
| all seven statuses except project stages completed | true | false | true | true | true | true | true |
| all seven closure conditions met | true | true | true | true | true | true | true |

## Final failed-completion samples

| Checkpoint | Unmet conditions reported in 409 message | Snapshot unchanged |
|---|---|---|
| after convert before contract signing | contract_signed, stages_completed, act_signed, client_paid, designer_bonus_paid | true |
| after production activation before completion | stages_completed, work_completed, act_signed, client_paid, supplier_invoices_paid, designer_bonus_paid | true |
| after client delivery before final client payment | stages_completed, act_signed, client_paid, supplier_invoices_paid, designer_bonus_paid | true |
| after installation before act and settlements | stages_completed, act_signed, supplier_invoices_paid, designer_bonus_paid | true |
| after first partial supplier payment before full supplier payment | stages_completed, supplier_invoices_paid, designer_bonus_paid | true |
| after full supplier payment before designer bonus | stages_completed, designer_bonus_paid | true |
| after designer bonus before project stages and manual cost records | stages_completed | true |
| after settlements before project stages completed | stages_completed | true |

Note: before an invoice exists or before production/delivery records exist, some conditions are vacuously true (for example supplier bills when none exist). This matrix relies on the first natural point where each condition actually becomes false, especially `work_completed` after production activation and `supplier_invoices_paid` after invoice approval/unpaid.
