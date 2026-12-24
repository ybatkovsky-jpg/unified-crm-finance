# G4-01A stock checkpoints

Run `r20261223-g4a-04`, candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d`. All comparisons use Decimal strings; no float comparison. Source: `report.json` `data.stockPoints`.

BOM quantities Q are 30 / 10 / 20 / 200. Each cell is `quantity/reserved/available`.

| Checkpoint | LDSP | MDF | HARD | EDGE | Per-item movement counts |
|---|---|---|---|---|---|
| before_receipt | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | {} |
| after_receipt | 30.0/0.0/30.0 | 10.0/0.0/10.0 | 20.0/0.0/20.0 | 200.0/0.0/200.0 | {"in": 1} |
| after_production_create_before_allocation | 30.0/0.0/30.0 | 10.0/0.0/10.0 | 20.0/0.0/20.0 | 200.0/0.0/200.0 | {"in": 1} |
| after_allocation_before_reserve | 30.0/0.0/30.0 | 10.0/0.0/10.0 | 20.0/0.0/20.0 | 200.0/0.0/200.0 | {"in": 1} |
| after_reserve | 30.0/30.0/0.0 | 10.0/10.0/0.0 | 20.0/20.0/0.0 | 200.0/200.0/0.0 | {"in": 1, "reserve": 1} |
| after_issue | 0.0/0.0/0.0 | 0.0/0.0/0.0 | 0.0/0.0/0.0 | 0.0/0.0/0.0 | {"in": 1, "out": 1, "reserve": 1, "release": 1} |
| after_client_delivery | 0.0/0.0/0.0 | 0.0/0.0/0.0 | 0.0/0.0/0.0 | 0.0/0.0/0.0 | {"in": 1, "out": 1, "reserve": 1, "release": 1} |
| final_after_completion | 0.0/0.0/0.0 | 0.0/0.0/0.0 | 0.0/0.0/0.0 | 0.0/0.0/0.0 | {"in": 1, "out": 1, "reserve": 1, "release": 1} |

Additional stock assertions in executed harness:
- before receipt: no WarehouseItem card and no movement/reservation for any of the four BOM lines.
- after receipt: exactly one `in` transaction per item with quantity Q; no reserve/out/release.
- after allocation before reserve: still one `in` only; state unchanged Q/0/Q.
- after reserve: exactly one `reserve` with Q and one `in` with Q per item; one WarehouseReservation per line, productionId=created production, source=production, createdBy=ADMIN, remaining=Q; actual Q/Q/0.
- after issue: exactly one each `in`, `reserve`, `release`, `out` per item (16 warehouse operation rows total); reserve/release/out belong to the same production; reservation remaining=0; actual 0/0/0.
- after client delivery: exact same movement IDs/counts as after issue; no second `in`; actual 0/0/0.
- final after completion: same unchanged movement set and zero/zero/zero.

Full movement IDs and reservation metadata are in `report.json` under `data.stockPoints`. Reservation owner/actor/production identity is asserted by the executed harness (`stock_observe`).
