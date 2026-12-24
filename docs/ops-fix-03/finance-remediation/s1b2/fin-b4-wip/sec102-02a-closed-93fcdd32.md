# SEC-102-02A — CLOSED

Product runtime: `93fcdd32ce3e515ce7af2a01f83463e22e4c2b96` (tests/harness tip `8fb9b9bf29edc4e7d6c90d65ec3dfe86ad999cac`).
Evidence: `d8e8fe7a8d77837790a4e61a946ed59e5980152f` and earlier SEC102A logs in this directory. Vera authorized Lev to close SEC-102-02A after PRIV-01..10 passed; no product code changes were made for this evidence-only closure.

Isolated one-shot DB with migrations through 103; role `crm_b4_test_login` LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS, member `crm_finance_runtime`, not `crm_wip_guard`; separate Next instance on port 3181 with limited DATABASE_URL. Admin connection only for fixtures/seed. Vera explicitly accepted broad DML grants (except protected `WorkshopWipLot`) for this isolated stand only; Least privilege for the whole CRM is SEC-102-02B pre-production gate.

## SEC02 acceptance
- T01 actual login connection: current_user=session_user=crm_b4_test_login — PASS.
- T02/T03 standard consumption and return over real limited HTTP — PASS (`B46_REAL_HTTP_RETURN_REPLAY_CHANGED_CONSUMPTION_PASS`, `FIN_B3_CANCEL_HTTP PASS`).
- T04 multi-lot FIFO + replay over real limited HTTP: two lots 100000+50000, total 150000 — PASS (`SEC102A_MULTILOT_FIFO_REAL_HTTP_LIMITED_ROLE_PASS`, log `sec102a2-limited-fifo-http.log`).
- T05 direct INSERT/UPDATE/DELETE/TRUNCATE WorkshopWipLot — denied (`permission denied for table WorkshopWipLot`).
- T06 set_config internal token + UPDATE lot — denied permission denied; lot unchanged.
- T07 SET ROLE crm_wip_guard — denied.
- T08 table owner crm_wip_guard; pg_has_role(login, guard, MEMBER)=false; no ownership.
- T09 data unchanged after rejected operations; deferred InventoryValuation mismatch rejected at COMMIT `FIN_INVENTORY_VALUATION_SUM_MISMATCH`.

## PRIV-01..10 — PASS
Executed by actual crm_b4_test_login on disposable populated migration103 DB (admin only to seed via existing verification scripts):
- PRIV-01 DesignerBonusQualification UPDATE/DELETE → `FIN_BONUS_QUALIFICATION_IMMUTABLE`; TRUNCATE permission denied.
- PRIV-02 PerformerLiabilityLedger UPDATE/DELETE → `FIN_PERFORMER_LEDGER_APPEND_ONLY`; TRUNCATE permission denied.
- PRIV-03 InventoryValuationLedger UPDATE → `FIN_INVENTORY_VALUATION_LEDGER_IMMUTABLE`.
- PRIV-04 InventoryValuation inconsistent quantity update passed UPDATE then rejected at COMMIT → `FIN_INVENTORY_VALUATION_SUM_MISMATCH`.
- PRIV-05 PurchaseItemReceipt UPDATE/DELETE → `FIN_PURCHASE_ITEM_RECEIPT_IMMUTABLE`; TRUNCATE permission denied.
- PRIV-06 WorkshopWipMovement UPDATE → `FIN_WORKSHOP_WIP_MOVEMENT_IMMUTABLE`.
- PRIV-07 WorkshopWipOperation UPDATE → `FIN_WORKSHOP_WIP_OPERATION_IMMUTABLE`.
- PRIV-08 WIP-linked WarehouseTransaction UPDATE/DELETE → `FIN_WAREHOUSE_TRANSACTION_IMMUTABLE`; TRUNCATE permission denied. Unlinked ordinary row was editable by design and is not protected.
- PRIV-09 POSTED FinancialCommand UPDATE → `FIN_B1_COMMAND_IMMUTABLE: POSTED command cannot be updated`.
- PRIV-10 invalid INSERT into all nine registers under limited role rejected by NOT NULL or existing validation triggers (`FIN_WORKSHOP_WIP_WAREHOUSE_TRANSACTION_MISMATCH`, `FIN_WORKSHOP_OPERATION_PRODUCTION_MISMATCH`), each transaction rolled back.

No product code or migration was changed for PRIV evidence. SEC-102-02A CLOSED. Next: WCR-19/20/23/32/35 and FINAL-T01..16. FIN-B.4 remains HOLD until Vera's final acceptance.
