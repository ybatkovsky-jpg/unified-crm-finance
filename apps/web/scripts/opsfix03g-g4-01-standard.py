"""G4-01A — integrated standard-order core flow on a disposable local database.

Steps A01–A20 from Vera's approved G4-01A plan. Business writes use only real
authenticated HTTP API calls. SQL is read-only verification/identity lookup.
Accrued profit/margin, inventory valuation and rework are explicitly out of
this core-flow PASS and remain policy-blocked/gated.
"""
from __future__ import annotations

import sys
import traceback
from decimal import Decimal

from g4_fixtures import G4StandardFixture, new_key
from g4_harness_common import Harness
from g4_oracle import (
    assert_stock_identity,
    cash_balances,
    dec,
    payment_schedule_700_300,
    stock_expected,
    supplier_payable,
)


def main() -> None:
    h = Harness()
    try:
        admin = h.login("ADMIN", "admin")
        director = h.login("OPS03E_D", "director")
        manager = h.login("OPS03E_M", "manager_designer")
        supply = h.login("OPS03E_S", "supply")
        accountant = h.login("OPS03E_B", "accountant")
        fixture = G4StandardFixture(h, admin, director, manager, supply, accountant)
        title = "G4-01A стандартный заказ " + h.run_id
        h.report["data"]["fixture"] = {"title": title, "contractAmount": "500000.00"}

        def project_path(suffix=""):
            return f"/api/projects/{fixture.data['projectId']}" + suffix

        def readiness():
            return h.get(manager, project_path("/closure-readiness")).json()["data"]

        def condition_map(payload):
            return {item["key"]: item["met"] for item in payload["conditions"]}

        def blocked_completion(label, required_false):
            data = readiness()
            cmap = condition_map(data)
            for key in required_false:
                assert cmap.get(key) is False, (label, key, cmap)
            before = h.snapshot()
            response = h.request(admin, "POST", project_path("/complete"), None)
            h.expect_error(response, 409, "closure " + label)
            after = h.snapshot()
            assert before == after, ("failed project completion changed state", label)
            h.report["data"].setdefault("blockedCompletions", []).append({
                "label": label, "status": 409, "conditions": cmap, "snapshotUnchanged": True,
                "snapshotDigest": h.digest(after),
            })
            return cmap

        # A01 — client/contact/deal
        contact, deal = fixture.create_client_and_deal(title)
        h.phase("A01", "Клиент, контакт и сделка", True, {"contactId": contact["id"], "dealId": deal["id"]})

        # A02 — canonical project/contract creation, negative contract condition, then signing
        fixture.convert_order()
        early = blocked_completion("before contract signing", ["contract_signed"])
        fixture.sign_contract()
        signed = h.one_dict('SELECT status,"signedAt",amount FROM "Contract" WHERE id=%s', (fixture.data["contractId"],))
        h.phase("A02", "Договор, проект, подписание", True, signed)

        # A03 — schedule is 70/30 in integer kopecks, prepayment via supported payment route
        payments = fixture.payments()
        expected_schedule = payment_schedule_700_300("500000.00")
        by_type = {row["paymentType"]: dec(row["plannedAmount"]) for row in payments}
        assert by_type == expected_schedule, (by_type, expected_schedule)
        fixture.record_client_payment("prepayment", description="G4-01A prepayment client 70%")
        h.phase("A03", "График платежей и аванс", True, {"schedule": payment_schedule_700_300("500000.00")})

        # A04 — supplier and locked BOM 180,000.00
        fixture.create_supplier()
        bom = fixture.create_bom()
        bom_total = sum(dec(item["quantity"]) * dec(item["price"]) for item in fixture.bom_items)
        assert bom_total == Decimal("180000.00"), bom_total
        h.phase("A04", "BOM из четырёх позиций", True, {"bomId": bom["id"], "total": str(bom_total), "items": len(fixture.bom_items)})

        # A05 — purchase request, local outbound log, invoice match and director approval
        pr_id, invoice_id = fixture.send_request_and_approve_invoice()
        h.phase("A05", "Закупка, счёт, согласование", True, {"purchaseRequestId": pr_id, "invoiceId": invoice_id})

        # A06 — actual receipt via approved invoice delivery (no external mail)
        warehouse_rows = fixture.receive_materials()
        h.phase("A06", "Фактическое поступление материалов", True,
                {"warehouseItems": [{"id": r["id"], "quantity": r["quantity"]} for r in warehouse_rows]})

        # A07/A08 — quantitative allocation, addressed reserves, readiness and activation
        production, production_readiness = fixture.create_production_and_activate()
        h.phase("A07", "Распределение и резервирование", True,
                {"productionFullyCovered": production_readiness.get("productionFullyCovered")})
        h.phase("A08", "Активация производства", True, {"productionId": production["id"], "status": "active"})

        # A09 — write-off consumes the addressed reservations
        issue_rows = fixture.issue_materials()
        h.phase("A09", "Списание материалов", True, {"issueCount": len(issue_rows), "productionId": fixture.data["productionId"]})

        # A10/A11 — six mandatory factory stages then production completed/100%
        done = fixture.complete_production()
        h.phase("A10", "Шесть обязательных производственных этапов", True, {"requiredCompleted": 6})
        h.phase("A11", "Завершение производства", True,
                {"status": done["status"], "progress": done["progress"], "actualEndDate": done.get("actualEndDate")})

        # A12/A13 — fact-driven client delivery and installation
        fixture.client_delivery()
        h.phase("A12", "Фактическая доставка", True, {"deliveryId": fixture.data["clientDeliveryId"], "cost": "10000.00"})
        fixture.complete_installation()
        h.phase("A13", "Фактический монтаж", True, {"installationId": fixture.data["installationId"], "cost": "25000.00"})

        # A14 — signed acceptance act and completed project stages (natural prerequisites)
        fixture.sign_acceptance_act()
        fixture.complete_project_stages()
        h.phase("A14", "Подписание акта", True, {"acceptanceActId": fixture.data["acceptanceActId"]})
        cmap_after_act = blocked_completion(
            "after act before final payment/supplier/bonus",
            ["client_paid", "supplier_invoices_paid", "designer_bonus_paid"],
        )
        assert all(cmap_after_act[k] for k in ("contract_signed", "stages_completed", "work_completed", "act_signed")), cmap_after_act

        # A15 — final client payment 150,000.00; supplier and bonus still unsettled
        fixture.record_final_client_payment()
        cmap_after_final = blocked_completion(
            "after final client payment before supplier/bonus",
            ["supplier_invoices_paid", "designer_bonus_paid"],
        )
        assert cmap_after_final["client_paid"] is True, cmap_after_final
        h.phase("A15", "Окончательный расчёт клиента", True, {"finalAmount": "150000.00"})

        # A16 — supplier invoice payment and mandatory designer bonus + actual cost records
        supplier_key = new_key("G4SUP")
        fixture.approve_and_pay_supplier(supplier_key)
        cmap_after_supplier = blocked_completion(
            "after supplier payment before designer bonus", ["designer_bonus_paid"]
        )
        assert cmap_after_supplier["supplier_invoices_paid"] is True, cmap_after_supplier
        fixture.pay_designer_bonus_and_costs()
        h.phase("A16", "Оплата поставщика и бонуса", True,
                {"supplierPaymentKey": supplier_key, "designerBonusId": fixture.data["designerBonusId"]})

        # A17 — all seven closure conditions
        ready = readiness()
        cmap = condition_map(ready)
        assert ready["ready"] is True and len(cmap) == 7 and all(cmap.values()), (ready, cmap)
        h.phase("A17", "Проверка семи условий закрытия", True, {"conditions": cmap})

        # A18 — atomic closure and deal won
        before_complete = h.snapshot()
        completed = h.post(admin, project_path("/complete"), expected=200).json()["data"]
        assert completed["project"]["status"] == "completed", completed
        project_row = h.one_dict(
            'SELECT status,"completedAt","warrantyEndDate" FROM "Project" WHERE id=%s', (fixture.data["projectId"],)
        )
        assert project_row and project_row["status"] == "completed" and project_row["completedAt"], project_row
        deal_row = h.one_dict(
            'SELECT d."stageId",d."closedAt",s.code,s."isWonStage" FROM "Deal" d JOIN "DealStage" s ON s.id=d."stageId" WHERE d.id=%s',
            (fixture.data["dealId"],),
        )
        assert deal_row and deal_row["isWonStage"] and deal_row["closedAt"], deal_row
        assert h.scalar('SELECT count(*) FROM "ProjectStatusHistory" WHERE "projectId"=%s AND "toStatus"=%s',
                        (fixture.data["projectId"], "completed")) == 1
        h.phase("A18", "Атомарное закрытие проекта и перевод сделки в won", True,
                {"project": project_row, "deal": deal_row})

        # A19 — independent exact-kopeck cash/contract-debt/supplier-debt + stock quantity oracle
        pid = fixture.data["projectId"]
        transactions = h.dicts(
            'SELECT id,type,status,amount,"invoiceId","projectId" FROM "Transaction" '
            'WHERE ("projectId"=%s OR "invoiceId"=%s) AND "deletedAt" IS NULL AND status=%s ORDER BY id',
            (pid, fixture.data["invoiceId"], "confirmed"),
        )
        incomes = [row["amount"] for row in transactions if row["type"] == "income"]
        expenses = [row["amount"] for row in transactions if row["type"] == "expense"]
        assert len(incomes) == 2 and sum((dec(x) for x in incomes), Decimal()) == Decimal("500000"), incomes
        assert len(expenses) == 4 and sum((dec(x) for x in expenses), Decimal()) == Decimal("240000"), expenses
        cash = cash_balances(contract_amount="500000.00", income_amounts=incomes, expense_amounts=expenses)
        assert cash == {
            "contractAmount": Decimal("500000.00"), "received": Decimal("500000.00"),
            "spent": Decimal("240000.00"), "receivable": Decimal("0.00"), "overpayment": Decimal("0.00"),
            "cashResult": Decimal("260000.00"),
        }, cash
        finance = h.get(accountant, project_path("/finances")).json()["data"]
        finance_values = {key: dec(finance.get(key)) for key in ("contractAmount", "received", "spent", "receivable", "overpayment", "cashResult")}
        assert finance_values == cash, (finance_values, cash)
        assert dec(finance.get("payable")) == Decimal("0.00"), finance.get("payable")
        invoice_total = h.scalar('SELECT "totalAmount" FROM "Invoice" WHERE id=%s', (fixture.data["invoiceId"],))
        invoice_paid = [row["amount"] for row in transactions if row["type"] == "expense" and row["invoiceId"] == fixture.data["invoiceId"]]
        assert len(invoice_paid) == 1 and supplier_payable(invoice_total, invoice_paid) == Decimal("0.00")
        # Independent stock oracle: opening 0 (new card at delivery), replay every raw movement.
        stock_results = {}
        for item in fixture.bom_items:
            stock_id = fixture.warehouse_by_article[item["article"]]["id"]
            actual = h.one_dict(
                'SELECT quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE id=%s', (stock_id,)
            )
            moves = [(row["type"], row["quantity"]) for row in h.dicts(
                'SELECT type,quantity FROM "WarehouseTransaction" WHERE "warehouseItemId"=%s ORDER BY id', (stock_id,)
            )]
            remaining = [row[0] for row in h.rows(
                'SELECT remaining FROM "WarehouseReservation" WHERE "warehouseItemId"=%s ORDER BY id', (stock_id,)
            )]
            expected = stock_expected(opening_qty=0, movement_rows=moves, active_reservations=remaining)
            assert_stock_identity(expected)
            assert all(dec(actual[key]) == expected[key] for key in ("quantity", "reservedQty", "availableQty")), (stock_id, actual, expected)
            assert expected["quantity"] == Decimal("0") and expected["reservedQty"] == Decimal("0")
            stock_results[item["article"]] = {"expected": {k: str(v) for k, v in expected.items()}, "actual": actual, "movementTypes": [kind for kind, _ in moves]}
        h.report["data"]["oracle"] = {
            "cash": {k: str(v) for k, v in cash.items()},
            "stock": stock_results,
            "blockedMeasures": ["accrued profit/margin (OWNER-01/02)", "inventory valuation (OWNER-03)", "business timezone boundaries (OWNER-07)"],
        }
        h.phase("A19", "Итоговая сверка денежных и складских данных", True,
                {"cashResult": "260000.00", "stockItemsReconciled": len(stock_results)})

        # A20 — history, idempotent replay, no duplicates; only allowed no-policy checks asserted.
        prod_id = fixture.data["productionId"]
        assert h.scalar('SELECT count(*) FROM "Production" WHERE id=%s', (prod_id,)) == 1
        assert h.scalar('SELECT count(*) FROM "ProductionStage" WHERE "productionId"=%s', (prod_id,)) == 8
        assert h.scalar('SELECT count(*) FROM "ProductionOperationIdempotency" WHERE "productionId"=%s', (prod_id,)) == 1
        outbox = h.dicts('SELECT status FROM "ProductionWorkflowOutbox" WHERE "productionId"=%s', (prod_id,))
        assert len(outbox) == 1 and outbox[0]["status"] == "processed", outbox
        create_history = h.scalar('SELECT count(*) FROM "ProductionHistory" WHERE "productionId"=%s AND action=%s', (prod_id, "create"))
        assert create_history == 9, create_history
        audit_for_project = h.scalar(
            'SELECT count(*) FROM "AuditLog" WHERE "entityId" IN (%s,%s,%s,%s,%s)',
            (fixture.data["invoiceId"], fixture.data["designerBonusId"], fixture.data["approvalId"],
             fixture.data["installationId"], fixture.data["contractId"]),
        )
        assert audit_for_project >= 1, audit_for_project
        # Replay an idempotent production create: same id, no new stages/history/outbox.
        replay_body = {
            "title": "G4-01A производство " + h.run_id, "type": "PLATE",
            "materialMode": "our_materials", "idempotencyKey": fixture.data["productionKey"],
        }
        before_replay = h.snapshot()
        replay = h.request(manager, "POST", f"/api/projects/{pid}/productions", replay_body, expected=None)
        assert replay.status_code in (200, 201), (replay.status_code, replay.text[:300])
        assert replay.json()["data"]["id"] == prod_id
        assert h.snapshot() == before_replay, "production idempotent replay changed state"
        # Replay settled invoice payment: current contract rejects; no extra transaction.
        before_pay_replay = h.snapshot()
        pay_replay = h.request(accountant, "POST", f"/api/invoices/{fixture.data['invoiceId']}/pay", {
            "amount": 180000, "date": fixture.data["signedAt"], "categoryId": fixture.data["expenseCategoryId"],
            "description": "G4-01A replay same invoice payment", "idempotencyKey": supplier_key,
        }, expected=None)
        assert pay_replay.status_code == 409, (pay_replay.status_code, pay_replay.text[:300])
        assert h.snapshot() == before_pay_replay, "settled invoice pay replay changed state"
        # Replay completion: already completed is 409, no further history/status write.
        before_complete_replay = h.snapshot()
        complete_replay = h.request(admin, "POST", project_path("/complete"), None)
        assert complete_replay.status_code == 409, (complete_replay.status_code, complete_replay.text[:300])
        assert h.snapshot() == before_complete_replay, "project completion replay changed state"
        h.phase("A20", "История, аудит, повторные запросы и отсутствие дублей", True,
                {"productionCreateHistory": create_history, "outbox": outbox,"auditRows": audit_for_project,
                 "replaysRejectedWithoutChange": 2,"productionReplaySameId": True})

        h.report["status"] = "PASS"
        h.report["result"] = "G4-01A_CORE_FLOW_PASS"
        h.report["blockedByPolicy"] = ["G4-01B profit/margin", "inventory valuation/FIFO", "business timezone boundaries"]
        h.report["blockedByScope"] = ["claims/rework", "quantity-level partial receipt", "overpayment/refund"]
        h.save()
        print("G4-01A_CORE_FLOW_PASS", h.sha, str(h.out), flush=True)
        print("G4_01A_MARKERS_PASS A01 A02 A03 A04 A05 A06 A07 A08 A09 A10 A11 A12 A13 A14 A15 A16 A17 A18 A19 A20", flush=True)
    except Exception as error:
        h.report["status"] = "FAIL"
        h.report["error"] = repr(error)
        h.report["traceback"] = traceback.format_exc()
        h.save()
        print("G4_01A_FAIL", repr(error), flush=True)
        traceback.print_exc()
        raise
    finally:
        h.close()


if __name__ == "__main__":
    main()
