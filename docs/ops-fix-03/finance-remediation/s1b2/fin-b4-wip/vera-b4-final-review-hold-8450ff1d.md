# Vera FIN-B.4 FINAL REVIEW — HOLD on 8450ff1d

Runtime 8450ff1dcea37afb16f81c1778c5388ac4a47082; evidence 279f5e1ee13d491049827f9f9844eb99892b46d1.

Status: B4.2 IMPLEMENTED; B4.3/4.4/4.5 FIX REQUIRED; B4.6 INCOMPLETE. Main financial model implemented.

1. B4-FINAL-01 lock order: commands created after Production/BOM/Project locks; postInventoryWipReturn grabs F3/C4 after domain locks/stock mutation. Required auth → F3 → all financial commands → Production → BOM → Project → WarehouseItem → InventoryValuation → WorkshopLot → CostEvent/CostRecognition.
2. B4-FINAL-02 warehouse return race: read WarehouseItem before FOR UPDATE; must lock then re-read current stock and update relative/atomically, compatible with concurrent purchase receipt.
3. B4-FINAL-03 consumption vs act signing race: allocation/act status read before Project lock; decide WIP/COGS only after relevant locks; test both race orders.
4. B4-FINAL-04 object authorization: route checks user/role/issue scope but not specific production/project access; must enforce live object authorization incl replay.
5. B4-FINAL-05 fake scrap/writeoff approval: approvedBy trusted from body; MVP allow SCRAP/WRITE_OFF only authorized staff with server-assigned approvedBy; reject foreign client ID; ordinary CONSUMPTION needs no extra approval.
6. B4-FINAL-06 unstable idempotency: current-date fallback changes hash on next day; no atomic preliminary claim; consumption replay missing costRecognitionId/location. Stable operation date, concurrent replay, fresh auth, identical initial/replay response.
7. B4-FINAL-07 FIFO incomplete service/API: accept single sourceIssueMovementId only; implement FIFO default (and explicit lot option), one operation, one movement per lot, replay returns all movements.
8. B4-FINAL-08 final regression incomplete: run full WCR-01..37 and required FINAL-T01.. tests on final SHA.
