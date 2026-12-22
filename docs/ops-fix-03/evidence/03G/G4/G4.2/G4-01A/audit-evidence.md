# G4-01A audit/history evidence

Run `r20261223-g4a-04`, candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d`. The executed assertions below passed inside `audit-ledger` A20; report `checks[A20].ok=true`.

Executed exact assertions:
- Invoice approval AuditLog exactly one for invoice: action `approve_reconciliation`, actor director (template synthetic `ops03e_d`), relation entityId invoice, changes to approved.
- DesignerBonus AuditLog exactly two: `update` and `mark_paid`, both actor accountant (`ops03e_b`); mark_paid metadata `overrideUnmet=false`, `reason=null`, confirmedIncome=500000 and contractAmount=500000; entity linked to bonus ID.
- ApprovalRequest: type payment, entityId invoice, status approved, amount 180000, requestedBy accountant, decidedBy director, decidedAt non-null.
- Completion: ProjectStatusHistory exactly one row from previous status to completed with changedById admin (`f19c23d7...`); DealHistory one transition to won stage with changedBy admin; project status completed with completedAt/warranty.
- ProductionHistory: nine creation rows actor manager (`0956320d...`), six completed stage-update rows actor admin with completedAt; one creation operation/outbox processed; ProductionOperationIdempotency one for the creation key.
- Warehouse issue idempotency: four rows actor supply (`2ad7ad7a...`), operation `warehouse:transaction`, each linked by transactionId to real `out` transactions for the production. Reservation owner/source/createdBy verified as ADMIN and production; no installation exception AuditLog exists.
- EmailLog for the project: exactly one outbound log to the synthetic `@example.invalid` supplier address; no other project mail log.

A20 detail recorded in report:

```json
{
  "productionCreateHistory": 9,
  "productionStageCompletedAudit": 6,
  "businessKeyDuplicateCounts": {
    "Project_by_deal": 0,
    "Contract_by_deal": 0,
    "PurchaseRequest_per_project": 0,
    "Invoice_number": 0,
    "Production_per_project": 0,
    "ProductionStage_code": 0,
    "BOMItem_article": 0,
    "WarehouseItem_article": 0,
    "Reservation_production_bom": 0,
    "ProjectPayment_type": 0
  },
  "replayContracts": {
    "productionSameKeyIdentical": {
      "status": 201,
      "sameId": true,
      "snapshotUnchanged": true
    },
    "productionSameKeyChanged": {
      "status": 409,
      "message": "Ключ идемпотентности уже использован с другим содержимым запроса.",
      "snapshotUnchanged": true
    },
    "invoiceSameKeyIdenticalUnpaid": {
      "status": 409,
      "message": "Этот запрос оплаты уже проведён.",
      "snapshotUnchanged": true
    },
    "invoiceSameKeyChangedUnpaid": {
      "status": 409,
      "message": "Этот запрос оплаты уже проведён.",
      "snapshotUnchanged": true
    },
    "invoiceNewKeyAfterFull": {
      "status": 409,
      "message": "Счёт уже оплачен.",
      "snapshotUnchanged": true
    },
    "invoiceSameKeyIdenticalAfterFull": {
      "status": 409,
      "message": "Счёт уже оплачен.",
      "snapshotUnchanged": true
    },
    "completionReplay": {
      "status": 409,
      "message": "Заказ уже закрыт.",
      "snapshotUnchanged": true
    }
  },
  "onlySyntheticEmailRecipient": "g4-supplier-r20261223-g4a-04@example.invalid"
}
```

Limitation: the disposable DB was dropped after PASS, so this summary and the hashed raw `report.json` are the preserved run evidence. The harness assertions themselves ran against PostgreSQL before cleanup; no runtime code was modified.
