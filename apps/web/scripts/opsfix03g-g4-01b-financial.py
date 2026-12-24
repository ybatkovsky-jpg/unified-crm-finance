"""G4-01B.1 — FIN-01…08 financial diagnostics execution driver.

Diagnostic only: no financial acceptance, no target-profit assertion, no runtime
fix. Uses accepted G4 common/fixtures unchanged. Business changes use HTTP API;
PostgreSQL is read-only. Run once per scenario database (material/delivery/
install/bonus); FIN-08 repeats reads on each final state and independently
recomputes the current formula.
"""
from __future__ import annotations

import argparse
import json
import traceback
from decimal import Decimal

from g4_financial_diagnostics import FinancialHarness, collect_state, finance_snapshot, increment_evidence, settle_database, warehouse_unchanged
from g4_financial_oracle import OracleMismatch, OracleSchemaError, classify_hypothesis, dec, money_str
from g4_fixtures import G4StandardFixture, new_key, now_iso
from g4_harness_common import HarnessError


class IsolationError(AssertionError):
    """Isolated diagnostic fixture unexpectedly contains cross-scenario finance data."""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("scenario", choices=["material", "delivery", "install", "bonus"])
    args = parser.parse_args()
    h = FinancialHarness(args.scenario)
    try:
        admin = h.login("ADMIN", "admin")
        director = h.login("OPS03E_D", "director")
        manager = h.login("OPS03E_M", "manager_designer")
        supply = h.login("OPS03E_S", "supply")
        accountant = h.login("OPS03E_B", "accountant")
        fixture = G4StandardFixture(h, admin, director, manager, supply, accountant)
        title = f"G4-01B.1 {args.scenario} diagnostics " + h.run_id
        h.report["runtimeBaseline"] = "a136bdfc82630187ba3d9889c99db4657cfd2233"
        h.report["financialAcceptance"] = "HOLD — diagnostics only; financial acceptance not given"
        h.report["classification"] = "OBSERVED"

        def pid():
            return fixture.data["projectId"]

        def ensure_category():
            if not fixture.data.get("expenseCategoryId"):
                row = h.one_dict('SELECT id,name FROM "Category" WHERE type=%s ORDER BY "order", id LIMIT 1', ("expense",))
                assert row, "expense category missing"
                fixture.data["expenseCategoryId"] = row["id"]
            return fixture.data["expenseCategoryId"]

        def manual_payout(label, amount, description, operation_ref):
            body = {
                "categoryId": ensure_category(),
                "date": now_iso(),
                "amount": amount, "type": "expense", "projectId": pid(),
                "description": description, "status": "confirmed", "paymentMethod": "bank",
            }
            response = fixture._p("POST", accountant, "/api/transactions", body, expected=201)
            tx = response.json()["data"]
            assert tx.get("source") == "manual" and tx.get("externalId") is None, tx
            h.report["data"].setdefault("manualPayouts", []).append({
                "label": label, "transactionId": tx["id"], "amount": str(tx["amount"]),
                "source": tx.get("source"), "externalId": tx.get("externalId"),
                "operationRef": operation_ref, "description": description,
            })
            return tx

        def summary(state):
            r = state["apiFinances"]["result"]
            return {
                "label": state["label"],
                "api": {"income": r.get("income"), "expense": r.get("expense"), "profit": r.get("profit"), "margin": r.get("margin"),
                        "expenseBreakdown": r.get("expenseBreakdown")},
                "oracleExactMatch": state["apiVsOracle"]["exactMatch"],
                "confirmedCash": state["confirmedCash"],
                "supplierLiabilities": state["supplierLiabilities"],
                "recordedSources": state["recordedSources"],
                "warehouseOutFingerprint": state["warehouseOutFingerprint"],
                "warehouseOutCount": state["warehouseOutCount"],
            }

        def measure(label, check_name=None):
            state = collect_state(h, accountant, pid(), label)
            h.report["data"].setdefault("measurements", {})[label] = summary(state)
            if check_name:
                h.phase(check_name, "measured current projectResult and independent raw facts", True, summary(state))
            else:
                h.save()
            return state

        def hypothesis_result(name, condition, message, evidence):
            classification = classify_hypothesis(bool(condition))
            h.report["data"].setdefault("hypothesisClassifications", {})[name] = classification
            if not condition:
                h.report["data"].setdefault("hypothesisRefutations", []).append({
                    "name": name, "classification": classification, "message": message, "evidence": evidence,
                })
            h.save()
            return classification

        def assert_isolated_no_supplier(state):
            # Delivery/install/bonus fixtures are intentionally purchase-free isolated projects.
            if state["supplierLiabilities"] != [] or state["raw"]["invoices"] != []:
                raise IsolationError((
                    "isolated non-purchase scenario unexpectedly has supplier invoices/liability", state["label"]
                ))

        def common_client():
            contact, deal = fixture.create_client_and_deal(title)
            fixture.convert_and_sign()
            payments = fixture.payments()
            fixture.record_client_payment("prepayment", description="G4-01B diagnostics prepayment")
            return contact, deal, payments

        if args.scenario == "material":
            common_client()
            fixture.create_supplier()
            fixture.create_bom()
            fixture.send_request_and_approve_invoice()
            fixture.receive_materials()
            fixture.create_production()
            fixture.allocate_all()
            fixture.reserve_all()
            fixture.activate_production()
            fixture.issue_materials()
            # Independent raw material fact: 180,000 issued at stored BOM unit prices.
            invoices_before = fixture.data["invoiceId"]
            invoice_row = h.one_dict('SELECT "totalAmount",status,"paidAt" FROM "Invoice" WHERE id=%s', (invoices_before,))
            assert dec(invoice_row["totalAmount"]) == Decimal("180000") and invoice_row["paidAt"] is None
            out_rows = h.dicts('SELECT id,quantity,"unitCost","bomItemId" FROM "WarehouseTransaction" WHERE "projectId"=%s AND type=%s ORDER BY id', (pid(), "out"))
            assert len(out_rows) == 4, out_rows
            issue_total = sum((dec(r["quantity"]) * dec(r["unitCost"]) for r in out_rows), Decimal())
            assert issue_total == Decimal("180000"), (issue_total, out_rows)
            fin01 = measure("FIN-01-unpaid-materials", "FIN-01")
            assert fin01["confirmedCash"]["expenseSum"] == "0.00", fin01["confirmedCash"]
            assert fin01["supplierLiabilities"][0]["outstanding"] == "180000.00", fin01["supplierLiabilities"]
            b1 = fin01["apiFinances"]["result"]["expenseBreakdown"]
            expected_formula = {"ledger": "0.00", "invoiceFallback": "0.00", "delivery": "0.00", "installation": "0.00", "designerBonus": "0.00", "warehouseMaterials": "0.00"}
            ok01 = all(money_str(b1[k]) == expected_formula[k] for k in expected_formula)
            h.report["data"]["hypothesisOutcomes"] = {"FIN-01": {"predictedBreakdown": expected_formula, "observedBreakdown": b1, "confirmed": ok01}}
            hypothesis_result("FIN-01", ok01, "FIN-01 did not match source prediction (recorded, not forced)", b1)

            fixture.approve_invoice_payment()
            key1 = new_key("G4B100K")
            pay1_body, pay1_resp = fixture.pay_invoice(amount=100000, key=key1, description="G4-01B FIN-02 partial supplier payment 100000.00")
            assert pay1_resp.json()["data"]["updatedInvoice"]["paidAt"] is None
            fin02 = measure("FIN-02-partial-materials", "FIN-02")
            assert warehouse_unchanged(fin01, fin02), "FIN-02 warehouse out rows changed between material states"
            assert fin02["confirmedCash"]["expenseSum"] == "100000.00", fin02["confirmedCash"]
            assert fin02["supplierLiabilities"][0]["outstanding"] == "80000.00", fin02["supplierLiabilities"]
            b2 = fin02["apiFinances"]["result"]["expenseBreakdown"]
            expected_formula2 = {"ledger": "100000.00", "invoiceFallback": "0.00", "delivery": "0.00", "installation": "0.00", "designerBonus": "0.00", "warehouseMaterials": "0.00"}
            ok02 = all(money_str(b2[k]) == expected_formula2[k] for k in expected_formula2)
            h.report["data"]["hypothesisOutcomes"]["FIN-02"] = {"predictedBreakdown": expected_formula2, "observedBreakdown": b2, "confirmed": ok02}
            hypothesis_result("FIN-02", ok02, "FIN-02 did not match source prediction (recorded, not forced)", b2)

            key2 = new_key("G4B80K")
            pay2_body, pay2_resp = fixture.pay_invoice(amount=80000, key=key2, description="G4-01B FIN-03 final supplier payment 80000.00")
            assert pay2_resp.json()["data"]["updatedInvoice"]["paidAt"] is not None
            fin03 = measure("FIN-03-paid-materials", "FIN-03")
            assert warehouse_unchanged(fin01, fin03) and warehouse_unchanged(fin02, fin03), "FIN-03 warehouse out rows changed between material states"
            assert fin03["supplierLiabilities"][0]["outstanding"] == "0.00", fin03["supplierLiabilities"]
            b3 = fin03["apiFinances"]["result"]["expenseBreakdown"]
            expected_formula3 = {"ledger": "180000.00", "invoiceFallback": "0.00", "delivery": "0.00", "installation": "0.00", "designerBonus": "0.00", "warehouseMaterials": "0.00"}
            ok03 = all(money_str(b3[k]) == expected_formula3[k] for k in expected_formula3)
            h.report["data"]["hypothesisOutcomes"]["FIN-03"] = {"predictedBreakdown": expected_formula3, "observedBreakdown": b3, "confirmed": ok03}
            hypothesis_result("FIN-03", ok03, "FIN-03 did not match source prediction (recorded, not forced)", b3)
            h.report["data"]["materialEvidence"] = {
                "writtenOffMaterialRawCost": money_str(issue_total), "outRowCount": len(out_rows),
                "outRowIds": [r["id"] for r in out_rows],
                "warehouseOutStableAcrossFIN01to03": warehouse_unchanged(fin01, fin02) and warehouse_unchanged(fin01, fin03),
                "invoicePaymentTransactionIds": [pay1_resp.json()["data"]["transaction"]["id"], pay2_resp.json()["data"]["transaction"]["id"]],
                "invoicePaymentBodies": [pay1_body, pay2_body],
                "invoiceOutstanding": {"FIN-01": "180000.00", "FIN-02": "80000.00", "FIN-03": "0.00"},
            }
            markers = ["G4_FIN_01_MEASURED", "G4_FIN_02_MEASURED", "G4_FIN_03_MEASURED"]

        elif args.scenario == "delivery":
            common_client()
            fixture.record_final_client_payment()
            fixture.create_supplier()
            before = measure("FIN-04-before-delivery")
            assert_isolated_no_supplier(before)
            fixture.client_delivery()
            after = measure("FIN-04-delivery-before-payout", "FIN-04")
            assert_isolated_no_supplier(after)
            d0 = after["apiFinances"]["result"]["expenseBreakdown"]
            ok04 = money_str(d0["delivery"]) == "10000.00" and money_str(d0["ledger"]) == "0.00"
            h.report["data"]["hypothesisOutcomes"] = {"FIN-04": {"predictedDelivery": "10000.00", "observedBreakdown": d0, "confirmed": ok04}}
            hypothesis_result("FIN-04", ok04, "FIN-04 prediction not matched", d0)
            h.report["data"].setdefault("increments", {})["FIN-04-before-to-completed"] = increment_evidence(before, after)
            tx = manual_payout("FIN-05-delivery-payout", 10000, "G4-01B FIN-05 delivery payout 10000.00; source Delivery " + fixture.data["clientDeliveryId"], fixture.data["clientDeliveryId"])
            paid = measure("FIN-05-delivery-after-payout", "FIN-05")
            assert_isolated_no_supplier(paid)
            d1 = paid["apiFinances"]["result"]["expenseBreakdown"]
            ok05 = money_str(d1["delivery"]) == "10000.00" and money_str(d1["ledger"]) == "10000.00"
            h.report["data"]["hypothesisOutcomes"]["FIN-05"] = {"predictedLedger": "10000.00", "predictedFallbackDelivery": "10000.00", "observedBreakdown": d1, "confirmed": ok05}
            hypothesis_result("FIN-05", ok05, "FIN-05 prediction not matched", d1)
            assert dec(paid["apiFinances"]["result"]["expenseBreakdown"]["ledger"]) == dec(tx["amount"])
            recognized_delivery = dec(d1["delivery"]) + dec(d1["ledger"])
            h.report["data"]["increments"]["FIN-05-before-to-after-payout"] = increment_evidence(after, paid)
            h.report["data"]["objectDiscrepancy"] = {
                "object": "delivery", "objectId": fixture.data["clientDeliveryId"], "cost": "10000.00",
                "payoutTransactionId": tx["id"], "recordedSources": paid["recordedSources"],
                "observedDeliveryComponent": d1["delivery"], "observedLedger": d1["ledger"],
                "recognizedForSingleCost": money_str(recognized_delivery),
                "differenceVsCash": money_str(dec(paid["apiFinances"]["result"]["expense"]) - dec(paid["confirmedCash"]["expenseSum"])),
            }
            markers = ["G4_FIN_04_MEASURED", "G4_FIN_05_MEASURED"]

        elif args.scenario == "install":
            common_client()
            fixture.record_final_client_payment()
            before = measure("FIN-06-before-installation")
            assert_isolated_no_supplier(before)
            fixture.complete_installation()
            after = measure("FIN-06-installation-before-payout")
            assert_isolated_no_supplier(after)
            assert after["installationAudits"] == [], after["installationAudits"]
            h.report["data"]["auditChecks"] = {"ordinaryInstallationNoDirectorExceptionAuditRows": 0}
            i0 = after["apiFinances"]["result"]["expenseBreakdown"]
            ok06a = money_str(i0["installation"]) == "25000.00" and money_str(i0["ledger"]) == "0.00"
            h.report["data"]["hypothesisOutcomes"] = {"FIN-06-before-payout": {"predictedInstallation": "25000.00", "observedBreakdown": i0, "confirmed": ok06a}}
            hypothesis_result("FIN-06-before-payout", ok06a, "FIN-06 before payout prediction not matched", i0)
            h.report["data"].setdefault("increments", {})["FIN-06-before-to-completed"] = increment_evidence(before, after)
            tx = manual_payout("FIN-06-installation-payout", 25000, "G4-01B FIN-06 installation payout 25000.00; source Installation " + fixture.data["installationId"], fixture.data["installationId"])
            paid = measure("FIN-06-installation-after-payout")
            assert_isolated_no_supplier(paid)
            assert paid["installationAudits"] == [], paid["installationAudits"]
            i1 = paid["apiFinances"]["result"]["expenseBreakdown"]
            ok06b = money_str(i1["installation"]) == "25000.00" and money_str(i1["ledger"]) == "25000.00"
            h.report["data"]["hypothesisOutcomes"]["FIN-06-after-payout"] = {"predictedLedger": "25000.00", "predictedFallbackInstallation": "25000.00", "observedBreakdown": i1, "confirmed": ok06b}
            hypothesis_result("FIN-06-after-payout", ok06b, "FIN-06 after payout prediction not matched", i1)
            assert dec(i1["ledger"]) == dec(tx["amount"])
            recognized_install = dec(i1["installation"]) + dec(i1["ledger"])
            h.report["data"]["increments"]["FIN-06-before-to-after-payout"] = increment_evidence(after, paid)
            h.report["data"]["objectDiscrepancy"] = {
                "object": "installation", "objectId": fixture.data["installationId"], "cost": "25000.00",
                "payoutTransactionId": tx["id"], "recordedSources": paid["recordedSources"],
                "observedInstallationComponent": i1["installation"], "observedLedger": i1["ledger"],
                "recognizedForSingleCost": money_str(recognized_install),
                "differenceVsCash": money_str(dec(paid["apiFinances"]["result"]["expense"]) - dec(paid["confirmedCash"]["expenseSum"])),
            }
            h.phase("FIN-06", "installation before and after payout measured", True, {"before": summary(after), "after": summary(paid)})
            markers = ["G4_FIN_06_MEASURED"]

        elif args.scenario == "bonus":
            common_client()
            fixture.record_final_client_payment()
            # Set fixture bonus amount to 25,000 before capturing the pending state.
            fixture._p("PUT", accountant, f"/api/projects/{pid()}/designer-bonus", {"percent": 0.05, "amount": 25000, "notes": "G4-01B FIN-07 synthetic bonus"}, expected=200)
            before = measure("FIN-07-bonus-before-paid")
            assert_isolated_no_supplier(before)
            # pay_designer_bonus repeats idempotent upsert and marks paid using ordinary route.
            fixture.pay_designer_bonus()
            after = measure("FIN-07-bonus-paid-before-payout")
            assert_isolated_no_supplier(after)
            mark_paid_audits = [a for a in after["bonusAudits"] if a["action"] == "mark_paid"]
            assert len(mark_paid_audits) == 1, after["bonusAudits"]
            assert (mark_paid_audits[0].get("metadata") or {}).get("overrideUnmet") is False, mark_paid_audits
            h.report["data"]["auditChecks"] = {"bonusMarkPaidWithoutOverrideAuditRows": 1, "overrideUnmet": False}
            b0 = after["apiFinances"]["result"]["expenseBreakdown"]
            ok07a = money_str(b0["designerBonus"]) == "25000.00" and money_str(b0["ledger"]) == "0.00"
            h.report["data"]["hypothesisOutcomes"] = {"FIN-07-before-payout": {"predictedDesignerBonus": "25000.00", "observedBreakdown": b0, "confirmed": ok07a}}
            hypothesis_result("FIN-07-before-payout", ok07a, "FIN-07 before payout prediction not matched", b0)
            h.report["data"].setdefault("increments", {})["FIN-07-before-to-paid"] = increment_evidence(before, after)
            tx = manual_payout("FIN-07-bonus-payout", 25000, "G4-01B FIN-07 designer bonus payout 25000.00; source DesignerBonus " + fixture.data["designerBonusId"], fixture.data["designerBonusId"])
            paid = measure("FIN-07-bonus-paid-after-payout")
            assert_isolated_no_supplier(paid)
            b1 = paid["apiFinances"]["result"]["expenseBreakdown"]
            ok07b = money_str(b1["designerBonus"]) == "25000.00" and money_str(b1["ledger"]) == "25000.00"
            h.report["data"]["hypothesisOutcomes"]["FIN-07-after-payout"] = {"predictedLedger": "25000.00", "predictedFallbackBonus": "25000.00", "observedBreakdown": b1, "confirmed": ok07b}
            hypothesis_result("FIN-07-after-payout", ok07b, "FIN-07 after payout prediction not matched", b1)
            assert dec(b1["ledger"]) == dec(tx["amount"])
            recognized_bonus = dec(b1["designerBonus"]) + dec(b1["ledger"])
            h.report["data"]["increments"]["FIN-07-before-to-after-payout"] = increment_evidence(after, paid)
            h.report["data"]["objectDiscrepancy"] = {
                "object": "designer_bonus", "objectId": fixture.data["designerBonusId"], "cost": "25000.00",
                "payoutTransactionId": tx["id"], "recordedSources": paid["recordedSources"],
                "observedDesignerBonusComponent": b1["designerBonus"], "observedLedger": b1["ledger"],
                "recognizedForSingleCost": money_str(recognized_bonus),
                "differenceVsCash": money_str(dec(paid["apiFinances"]["result"]["expense"]) - dec(paid["confirmedCash"]["expenseSum"])),
            }
            h.phase("FIN-07", "bonus before and after payout measured", True, {"before": summary(after), "after": summary(paid)})
            markers = ["G4_FIN_07_MEASURED"]

        else:
            raise AssertionError(args.scenario)

        # FIN-08 — repeated read stability + mandatory independent recomputation on final state.
        # Snapshot ALL public tables before/after each GET: includes AuditLog and finance/operation rows.
        snap_before = settle_database(h)
        read1 = collect_state(h, accountant, pid(), "FIN-08-read-1")
        snap_after1 = finance_snapshot(h)
        read2 = collect_state(h, accountant, pid(), "FIN-08-read-2")
        snap_after2 = finance_snapshot(h)

        def snap_public(snap):
            return {k: v for k, v in snap.items() if k != "_snapshot"}

        stable = (
            read1["apiFinances"] == read2["apiFinances"]
            and read1["raw"] == read2["raw"]
            and snap_before["digest"] == snap_after1["digest"] == snap_after2["digest"]
        )
        if not stable:
            h.report["status"] = "FIN_08_NONDETERMINISTIC"
            h.report["data"]["fin08"] = {
                "stable": False,
                "databaseSnapshotBeforeRead": snap_public(snap_before),
                "databaseSnapshotAfterRead1": snap_public(snap_after1),
                "databaseSnapshotAfterRead2": snap_public(snap_after2),
                "read1Api": read1["apiFinances"], "read2Api": read2["apiFinances"],
            }
            h.save()
            raise HarnessError("FIN-08 repeated reads without new business operations differed")
        assert read1["apiVsOracle"]["exactMatch"] and read2["apiVsOracle"]["exactMatch"]
        for state in h.report["states"].values():
            if "cashReconciliation" in state:
                s = state["cashReconciliation"]
                if not s.get("exactMatch"):
                    h.report["data"].setdefault("cashReconciliationMismatches", []).append({
                        "state": state["label"], "differences": s.get("differences"),
                    })
        h.report["data"]["fin08"] = {
            "stableRepeatedRead": True,
            "independentRecomputeExactMatch": True,
            "comparedFields": ["income", "expense", "profit", "margin", "transactionCount", "expenseBreakdown.ledger", "expenseBreakdown.invoiceFallback", "expenseBreakdown.delivery", "expenseBreakdown.installation", "expenseBreakdown.designerBonus", "expenseBreakdown.warehouseMaterials", "warehouseIssues details"],
            "api": read2["apiFinances"]["result"],
            "oracleRecompute": read2["oracleRecompute"],
            "apiVsOracle": read2["apiVsOracle"],
            "rawStateUnchangedBetweenReads": True,
            "databaseSnapshotBeforeRead": snap_public(snap_before),
            "databaseSnapshotAfterRead1": snap_public(snap_after1),
            "databaseSnapshotAfterRead2": snap_public(snap_after2),
            "databaseSnapshotUnchanged": True,
            "baselineWaitedForPriorAsyncEffects": True,
            "baselineStableIntervals": snap_before.get("settledAfterStableIntervals"),
            "snapshotContainsAuditLog": snap_before["containsAuditLog"],
            "snapshotContainsTransaction": snap_before["containsTransaction"],
            "cashReconciliationForFinalState": read2["cashReconciliation"],
        }
        # Hypothesis outcomes are classifications, never execution gates.
        classifications = h.report["data"].get("hypothesisClassifications", {})
        for name, outcome in h.report["data"].get("hypothesisOutcomes", {}).items():
            outcome["classification"] = classifications.get(name, classify_hypothesis(bool(outcome.get("confirmed"))))
        h.report["data"]["hypothesisSummary"] = {
            "confirmed": [k for k, v in classifications.items() if v == "HYPOTHESIS_CONFIRMED"],
            "refuted": [k for k, v in classifications.items() if v == "HYPOTHESIS_REFUTED"],
        }
        h.report["data"]["finalStateLabel"] = read2["label"]
        h.report["status"] = "DIAGNOSTICS_COMPLETE"
        h.report["result"] = "G4_01B_DIAGNOSTICS_COMPLETE"
        h.save()
        for marker in markers:
            print(marker, flush=True)
        print("G4_FIN_08_DETERMINISM_PASS", flush=True)
        print("G4_01B_DIAGNOSTICS_COMPLETE", flush=True)
        print("diagnostics_scenario=" + args.scenario + " sha=" + h.sha + " out=" + str(h.out), flush=True)
    except Exception as error:
        if h.report.get("status") == "RUNNING":
            if isinstance(error, OracleSchemaError):
                h.report["status"] = "API_SCHEMA_FAILED"
            elif isinstance(error, OracleMismatch):
                h.report["status"] = "UNEXPLAINED_FORMULA_MISMATCH"
            elif isinstance(error, IsolationError):
                h.report["status"] = "ISOLATION_FAILED"
            elif isinstance(error, AssertionError):
                h.report["status"] = "FIXTURE_INVARIANT_FAILED"
            else:
                h.report["status"] = "HARNESS_FAIL"
        h.report["error"] = repr(error)
        h.report["traceback"] = traceback.format_exc()
        h.save()
        print("G4_01B_DIAGNOSTICS_FAIL", h.report.get("status"), repr(error), flush=True)
        traceback.print_exc()
        raise
    finally:
        h.close()


if __name__ == "__main__":
    main()
