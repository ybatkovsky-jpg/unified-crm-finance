"""G4-01A — integrated standard-order core flow on a disposable local database.

Corrected G4.1A.1 harness: final payment precedes installation; every closure
condition is observed false (409 reason + unchanged snapshot) and later true;
stock is checked per item after each material operation. Business writes use
real authenticated HTTP API calls. SQL is read-only verification.
Accrued profit/margin, inventory valuation and rework stay out of PASS.
"""
from __future__ import annotations

import traceback
from collections import Counter
from decimal import Decimal

from g4_fixtures import G4StandardFixture, new_key, now_iso
from g4_harness_common import Harness
from g4_oracle import (
    assert_stock_identity,
    cash_balances,
    dec,
    payment_schedule_700_300,
    stock_expected,
    supplier_payable,
)

ZERO = Decimal("0")
MANDATORY_STAGE_CODES = [
    "ZAKAZ_MATERIALOV", "POSTUPLENIE", "RASKROY", "POLIROVKA", "KONTROL_KACHESTVA", "UPAKOVKA",
]


def main() -> None:
    h = Harness()
    try:
        admin = h.login("ADMIN", "admin")
        director = h.login("OPS03E_D", "director")
        manager = h.login("OPS03E_M", "manager_designer")
        supply = h.login("OPS03E_S", "supply")
        accountant = h.login("OPS03E_B", "accountant")
        uid = {name: user["id"] for name, user in h.users.items()}
        fixture = G4StandardFixture(h, admin, director, manager, supply, accountant)
        title = "G4-01A стандартный заказ " + h.run_id
        h.report["data"]["fixture"] = {"title": title, "contractAmount": "500000.00"}
        h.report["data"]["executionOrderNote"] = "COR-01: final client payment precedes installation; installation uses no director exception."
        timeline = []
        condition_false_checks: dict[str, list[dict]] = {}

        def project_path(suffix=""):
            return f"/api/projects/{fixture.data['projectId']}" + suffix

        def readiness():
            return h.get(manager, project_path("/closure-readiness")).json()["data"]

        def condition_map(payload):
            return {item["key"]: item["met"] for item in payload["conditions"]}

        def record_conditions(label):
            data = readiness()
            timeline.append({"step": label, "conditions": condition_map(data)})
            return data

        def blocked_completion(label, required_false):
            data = readiness()
            conditions = {item["key"]: item for item in data["conditions"]}
            cmap = {key: item["met"] for key, item in conditions.items()}
            for key in required_false:
                assert cmap.get(key) is False, (label, key, cmap)
            before = h.snapshot()
            response = h.request(admin, "POST", project_path("/complete"), None)
            payload = h.expect_error(response, 409, "closure " + label)
            message = str(payload.get("message") or payload.get("error") or "")
            unmet = [item for item in data["conditions"] if not item["met"]]
            for item in unmet:
                assert item["label"] in message, (label, "missing reason", item["key"], item["label"], message)
            after = h.snapshot()
            assert before == after, ("failed project completion changed state", label)
            entry = {
                "label": label, "status": 409, "conditions": cmap, "message": message,
                "snapshotUnchanged": True, "snapshotDigest": h.digest(after),
            }
            h.report["data"].setdefault("blockedCompletions", []).append(entry)
            for item in unmet:
                condition_false_checks.setdefault(item["key"], []).append({
                    "checkpoint": label, "status": 409, "reason": item["label"],
                    "reasonPresentInResponse": True, "snapshotUnchanged": True,
                })
            return cmap

        def project_transactions():
            return h.dicts(
                'SELECT id,type,status,amount,source,"invoiceId","externalId","description" '
                'FROM "Transaction" WHERE "projectId"=%s AND "deletedAt" IS NULL ORDER BY id',
                (fixture.data["projectId"],),
            )

        def confirmed_expense_ids():
            return [row["id"] for row in project_transactions() if row["type"] == "expense" and row["status"] == "confirmed"]

        def record_no_automatic_expense(operation, before_ids):
            after_ids = confirmed_expense_ids()
            assert after_ids == before_ids, (operation, "unexpected automatic expense", before_ids, after_ids)
            h.report["data"].setdefault("operationSideEffects", {})[operation] = {
                "confirmedExpenseIdsBefore": before_ids, "confirmedExpenseIdsAfter": after_ids,
                "automaticExpenseCreated": False,
            }
            return after_ids

        def stock_observe(point, expected_counts):
            """Per-BOM-item quantities and exact movement counts, using Decimal only."""
            pid = fixture.data.get("productionId")
            results = {}
            for item in fixture.bom_items:
                qty = dec(item["quantity"])
                row = h.one_dict(
                    'SELECT id,name,article,quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE article=%s',
                    (item["article"],),
                )
                moves = h.dicts(
                    'SELECT id,type,quantity,"productionId" FROM "WarehouseTransaction" WHERE "bomItemId"=%s ORDER BY id',
                    (item["id"],),
                )
                reservations = h.dicts(
                    'SELECT id,"productionId",source,"createdBy",quantity,remaining FROM "WarehouseReservation" '
                    'WHERE "bomItemId"=%s ORDER BY id',
                    (item["id"],),
                )
                expected = stock_expected(
                    opening_qty=0,
                    movement_rows=[(m["type"], m["quantity"]) for m in moves],
                    active_reservations=[r["remaining"] for r in reservations],
                )
                actual = {
                    "quantity": dec(row["quantity"]) if row else ZERO,
                    "reservedQty": dec(row["reservedQty"]) if row else ZERO,
                    "availableQty": dec(row["availableQty"]) if row else ZERO,
                }
                assert actual == {k: expected[k] for k in actual}, (point, item["article"], actual, expected)
                assert_stock_identity(expected)
                counts = dict(Counter(m["type"] for m in moves))
                assert counts == expected_counts, (point, item["article"], counts, expected_counts)
                for kind in expected_counts:
                    vals = [dec(m["quantity"]) for m in moves if m["type"] == kind]
                    assert vals == [qty], (point, item["article"], kind, vals, qty)
                for m in moves:
                    if m["type"] in ("out", "reserve", "release"):
                        assert m["productionId"] == pid, (point, item["article"], m)
                if expected_counts:
                    assert row is not None, (point, item["article"], "warehouse card missing")
                else:
                    assert row is None and not moves and not reservations, (point, item["article"])
                if "reserve" in expected_counts:
                    assert len(reservations) == 1, reservations
                    reservation = reservations[0]
                    assert reservation["productionId"] == pid, reservation
                    assert reservation["source"] == "production", reservation
                    assert reservation["createdBy"] == uid["ADMIN"], reservation
                    assert dec(reservation["quantity"]) == qty, reservation
                    expected_remaining = ZERO if "out" in expected_counts else qty
                    assert dec(reservation["remaining"]) == expected_remaining, (point, reservation)
                else:
                    assert not reservations, (point, "unexpected reservation", reservations)
                results[item["article"]] = {
                    "expected": {k: str(v) for k, v in expected.items()},
                    "actual": {k: str(v) for k, v in actual.items()},
                    "movementTypes": counts,
                    "movementIds": [m["id"] for m in moves],
                    "reservation": reservations[0] if reservations else None,
                }
            h.report["data"].setdefault("stockPoints", {})[point] = results
            return results

        # A01 — client/contact/deal
        contact, deal = fixture.create_client_and_deal(title)
        h.phase("A01", "Клиент, контакт и сделка", True, {"contactId": contact["id"], "dealId": deal["id"]})

        # A02 — canonical project/contract creation, negative contract_signed, then signing
        fixture.convert_order()
        early = blocked_completion("after convert before contract signing", ["contract_signed"])
        assert early["contract_signed"] is False
        fixture.sign_contract()
        signed = h.one_dict('SELECT status,"signedAt",amount FROM "Contract" WHERE id=%s', (fixture.data["contractId"],))
        assert signed["status"] == "signed" and signed["signedAt"]
        record_conditions("after contract signing")
        h.phase("A02", "Договор, проект, подписание", True, signed)

        # A03 — schedule 70/30 in integer kopecks; prepayment via supported payment route
        payments = fixture.payments()
        by_type = {row["paymentType"]: dec(row["plannedAmount"]) for row in payments}
        assert by_type == payment_schedule_700_300("500000.00"), by_type
        fixture.record_client_payment("prepayment", description="G4-01A prepayment client 70%")
        record_conditions("after prepayment")
        h.phase("A03", "График платежей и аванс", True, {"prepayment": "350000.00", "final": "150000.00"})

        # A04 — supplier and locked BOM 180,000.00
        fixture.create_supplier()
        bom = fixture.create_bom()
        bom_total = sum((dec(item["quantity"]) * dec(item["price"]) for item in fixture.bom_items), Decimal())
        assert bom_total == Decimal("180000.00"), bom_total
        h.phase("A04", "BOM из четырёх позиций", True, {"bomId": bom["id"], "total": str(bom_total), "items": 4})

        # A05 — purchase request, local outbound log, invoice match and director approval
        pr_id, invoice_id = fixture.send_request_and_approve_invoice()
        logs = h.dicts('SELECT id,"to",direction,"sentAt","purchaseRequestId" FROM "EmailLog" WHERE "purchaseRequestId"=%s', (pr_id,))
        assert len(logs) == 1 and logs[0]["direction"] == "outbound" and logs[0]["to"] == fixture.data["supplierEmail"], logs
        assert logs[0]["sentAt"] is not None
        h.phase("A05", "Закупка, счёт, согласование", True,
                {"purchaseRequestId": pr_id, "invoiceId": invoice_id, "localOutboundEmailOnly": logs[0]["to"]})

        # A06 — actual receipt via approved invoice supplier delivery; per-item stock state
        stock_observe("before_receipt", {})
        warehouse_rows = fixture.receive_materials()
        after_receipt = stock_observe("after_receipt", {"in": 1})
        h.phase("A06", "Фактическое поступление материалов", True,
                {"warehouseItems": 4, "quantities": {item["article"]: str(dec(item["quantity"])) for item in fixture.bom_items},
                 "state": "Q/0/Q per item"})

        # A07/A08 — allocate all, refuse activation before full coverage, reserve, activate
        production = fixture.create_production()
        assert stock_observe("after_production_create_before_allocation", {"in": 1}) == after_receipt
        fixture.allocate_all()
        stock_observe("after_allocation_before_reserve", {"in": 1})
        read_zero = fixture.production_readiness()
        assert read_zero.get("productionFullyCovered") is False, read_zero
        before_refusal = h.snapshot()
        refusal = h.request(admin, "PATCH", f"/api/productions/{fixture.data['productionId']}",
                            {"status": "active", "materialsReceived": True})
        payload = h.expect_error(refusal, 409, "activate production before reservation coverage")
        assert h.snapshot() == before_refusal, "failed activation changed state"
        h.report["data"].setdefault("activationRefusals", []).append({
            "label": "fully allocated, zero reserved", "status": 409,
            "message": payload.get("message"), "snapshotUnchanged": True,
        })
        for index in range(3):
            fixture.reserve_one(index)
        assert fixture.production_readiness().get("productionFullyCovered") is False
        before_refusal = h.snapshot()
        refusal = h.request(admin, "PATCH", f"/api/productions/{fixture.data['productionId']}",
                            {"status": "active", "materialsReceived": True})
        payload = h.expect_error(refusal, 409, "activate production with only three of four lines reserved")
        assert h.snapshot() == before_refusal, "partial-coverage failed activation changed state"
        h.report["data"]["activationRefusals"].append({
            "label": "three of four lines reserved", "status": 409,
            "message": payload.get("message"), "snapshotUnchanged": True,
        })
        fixture.reserve_one(3)
        after_reserve = stock_observe("after_reserve", {"in": 1, "reserve": 1})
        ready = fixture.production_readiness()
        assert ready.get("productionFullyCovered") is True, ready
        active = fixture.activate_production()
        assert active["status"] == "active" and active.get("materialsReceivedAt"), active
        h.phase("A07", "Распределение и резервирование", True, {"productionFullyCovered": True, "state": "Q/Q/0 per item"})
        h.phase("A08", "Активация производства", True, {"productionId": production["id"], "status": "active"})
        blocked_completion(
            "after production activation before completion",
            ["work_completed", "stages_completed", "act_signed", "client_paid", "supplier_invoices_paid", "designer_bonus_paid"],
        )

        # A09 — write-off consumes the addressed reservations
        issue_rows = fixture.issue_materials()
        after_issue = stock_observe("after_issue", {"in": 1, "reserve": 1, "release": 1, "out": 1})
        h.phase("A09", "Списание материалов", True, {"state": "0/0/0 per item", "issueCount": len(issue_rows)})

        # Negative: production cannot be completed before mandatory stages.
        before_refusal = h.snapshot()
        refusal = h.request(admin, "PATCH", f"/api/productions/{fixture.data['productionId']}", {"status": "completed"})
        payload = h.expect_error(refusal, 409, "complete production before mandatory stages")
        assert h.snapshot() == before_refusal, "premature completion changed state"
        h.report["data"]["prematureProductionCompletion"] = {
            "status": 409, "message": payload.get("message"), "snapshotUnchanged": True,
        }

        # A10/A11 — six mandatory stages with factual dates, then production completion
        assert fixture.complete_mandatory_stages() == 6
        stage_rows = h.dicts(
            'SELECT code,status,"startDate","completedAt" FROM "ProductionStage" WHERE "productionId"=%s AND code = ANY(%s) ORDER BY "order"',
            (fixture.data["productionId"], MANDATORY_STAGE_CODES),
        )
        assert len(stage_rows) == 6 and [r["code"] for r in stage_rows] == MANDATORY_STAGE_CODES, stage_rows
        for row in stage_rows:
            assert row["status"] == "completed" and row["startDate"] and row["completedAt"], row
            assert row["completedAt"] >= row["startDate"], row
        done = fixture.complete_production()
        assert done["status"] == "completed" and done["progress"] == 100 and done.get("actualEndDate"), done
        h.phase("A10", "Шесть обязательных производственных этапов", True, {"stages": stage_rows})
        h.phase("A11", "Завершение производства", True,
                {"status": done["status"], "progress": done["progress"], "actualEndDate": done.get("actualEndDate")})

        # REL04-T04-B (test-only adaptation): draft act, obligation and allocation via standard APIs; then WIP consumption.
        draft_finance = fixture.create_draft_acceptance_structure()
        h.phase("A11b", "Черновик акта, обязательство и распределение без признания выручки/затрат", True, draft_finance)
        wip_consumption = fixture.post_wip_consumption()
        h.phase("A11c", "Списание материалов в НЗП через штатный outflow", True, wip_consumption)

        # A12 — factual client delivery (no invoice => no second stock receipt), no auto expense
        before_delivery_ids = confirmed_expense_ids()
        fixture.client_delivery()
        record_no_automatic_expense("delivery_delivered", before_delivery_ids)
        after_delivery = stock_observe("after_client_delivery", {"in": 1, "reserve": 1, "release": 1, "out": 1})
        assert after_delivery == after_issue, "client delivery changed stock state"
        assert h.scalar('SELECT count(*) FROM "Transaction" WHERE "projectId"=%s AND source=%s',
                        (fixture.data["projectId"], "delivery_cost")) == 0
        h.phase("A12", "Фактическая доставка", True, {"deliveryId": fixture.data["clientDeliveryId"], "cost": "10000.00", "stockUnchanged": True})

        # COR-01: final payment MUST precede installation; client_paid still false before A15.
        cmap_before_final = blocked_completion(
            "after client delivery before final client payment",
            ["client_paid", "act_signed", "stages_completed", "supplier_invoices_paid", "designer_bonus_paid"],
        )
        assert cmap_before_final["work_completed"] is True and cmap_before_final["client_paid"] is False
        bonus_configured = fixture.configure_designer_bonus()
        h.phase("A12b", "Бонус дизайнера 5% = 25000.00 настроен до полной оплаты/начисления", True, bonus_configured)
        fixture.record_final_client_payment()
        after_final = record_conditions("after final client payment")
        cmap = condition_map(after_final)
        assert cmap["client_paid"] is True, cmap
        h.phase("A15", "Окончательный расчёт клиента (до монтажа)", True, {"finalAmount": "150000.00"})

        # A13 — installation now starts with full confirmed client payment; no exception path.
        before_inst_ids = confirmed_expense_ids()
        fixture.complete_installation()
        record_no_automatic_expense("installation_completed", before_inst_ids)
        inst_row = h.one_dict('SELECT status,"actualStartDate","actualEndDate","cost" FROM "Installation" WHERE id=%s',
                              (fixture.data["installationId"],))
        assert inst_row["status"] == "completed" and inst_row["actualStartDate"] and inst_row["actualEndDate"], inst_row
        assert dec(inst_row["cost"]) == Decimal("25000.00")
        assert h.scalar('SELECT count(*) FROM "AuditLog" WHERE "entityType"=%s AND "entityId"=%s AND action=%s',
                        ("installation", fixture.data["installationId"], "start_before_final_payment")) == 0
        assert h.scalar('SELECT count(*) FROM "Transaction" WHERE "projectId"=%s AND source=%s',
                        (fixture.data["projectId"], "installation_cost")) == 0
        h.phase("A13", "Фактический монтаж после полной оплаты, без исключения", True,
                {"installationId": fixture.data["installationId"], "status": "completed", "noException": True})
        cmap_after_install = blocked_completion(
            "after installation before act and settlements",
            ["act_signed", "stages_completed", "supplier_invoices_paid", "designer_bonus_paid"],
        )
        assert cmap_after_install["work_completed"] is True and cmap_after_install["client_paid"] is True

        # A14 — acceptance act
        fixture.sign_acceptance_act()
        record_conditions("after acceptance act before settlements")
        h.phase("A14", "Подписание акта", True, {"acceptanceActId": fixture.data["acceptanceActId"]})

        # A16 — approval, invoice payment contract/idempotency, bonus, then manual factual costs
        fixture.approve_invoice_payment()
        approval_row = h.one_dict(
            'SELECT type,"entityId",status,amount,"requestedBy","decidedBy","decidedAt" FROM "ApprovalRequest" WHERE id=%s',
            (fixture.data["approvalId"],),
        )
        assert approval_row["type"] == "payment" and approval_row["entityId"] == invoice_id and approval_row["status"] == "approved", approval_row
        assert approval_row["requestedBy"] == uid["OPS03E_B"] and approval_row["decidedBy"] == uid["OPS03E_D"] and approval_row["decidedAt"], approval_row
        assert dec(approval_row["amount"]) == Decimal("180000.00")

        before_payment_ids = confirmed_expense_ids()
        first_key = new_key("G4SUP1")
        first_body, first_resp = fixture.pay_invoice(
            amount=100000, key=first_key, description="G4-01A supplier invoice partial payment 100000.00; first half",
        )
        first_payload = first_resp.json()["data"]
        first_tx = first_payload["transaction"]
        assert first_tx["source"] == "invoice_payment" and first_tx["invoiceId"] == invoice_id and dec(first_tx["amount"]) == Decimal("100000.00")
        inv_after_first = h.one_dict('SELECT status,"paidAt" FROM "Invoice" WHERE id=%s', (invoice_id,))
        assert inv_after_first["status"] == "approved" and inv_after_first["paidAt"] is None, inv_after_first
        ids_after_first = confirmed_expense_ids()
        assert set(ids_after_first) - set(before_payment_ids) == {first_tx["id"]}
        h.report["data"]["invoicePaymentContract"] = {
            "firstPayment": {"body": first_body, "transactionId": first_tx["id"], "source": first_tx["source"], "invoiceId": first_tx["invoiceId"]},
        }

        # REL04-T04-B current contract: same key + identical body returns 200 idempotent replay of the same transaction.
        before_replay = h.snapshot()
        replay_identical = h.request(accountant, "POST", f"/api/invoices/{invoice_id}/pay", first_body)
        assert replay_identical.status_code == 200, (replay_identical.status_code, replay_identical.text[:300])
        identical_payload = replay_identical.json()["data"]
        assert identical_payload.get("replay") is True and identical_payload["transaction"]["id"] == first_tx["id"], identical_payload
        assert h.snapshot() == before_replay, "identical invoice-payment replay changed state"
        # Same key + changed payload: same-key lookup wins and conflicts without another expense.
        changed_body = dict(first_body); changed_body["amount"] = 90000; changed_body["description"] = "G4-01A changed payload with same payment key"
        before_changed = h.snapshot()
        replay_changed = h.request(accountant, "POST", f"/api/invoices/{invoice_id}/pay", changed_body)
        changed_payload = h.expect_error(replay_changed, 409, "invoice pay same-key changed payload")
        assert "Идентификатор запроса уже использован с другими данными" in changed_payload.get("message", ""), changed_payload
        assert h.snapshot() == before_changed, "changed invoice-payment replay changed state"
        assert confirmed_expense_ids() == ids_after_first
        h.report["data"]["invoicePaymentContract"].update({
            "sameKeyIdenticalWhileUnpaid": {"status": 200, "replay": True, "sameTransaction": True, "snapshotUnchanged": True},
            "sameKeyChangedWhileUnpaid": {"status": 409, "message": changed_payload.get("message"), "snapshotUnchanged": True},
        })
        cmap_partial = blocked_completion(
            "after first partial supplier payment before full supplier payment",
            ["supplier_invoices_paid", "designer_bonus_paid", "stages_completed"],
        )
        assert cmap_partial["client_paid"] is True and cmap_partial["act_signed"] is True

        second_key = new_key("G4SUP2")
        second_body, second_resp = fixture.pay_invoice(
            amount=80000, key=second_key, description="G4-01A supplier invoice final remainder 80000.00",
        )
        second_tx = second_resp.json()["data"]["transaction"]
        assert second_tx["source"] == "invoice_payment" and second_tx["invoiceId"] == invoice_id and dec(second_tx["amount"]) == Decimal("80000.00")
        inv_paid = h.one_dict('SELECT status,"paidAt","totalAmount" FROM "Invoice" WHERE id=%s', (invoice_id,))
        assert inv_paid["status"] == "approved" and inv_paid["paidAt"] is not None, inv_paid
        ids_after_full = confirmed_expense_ids()
        assert set(ids_after_full) - set(ids_after_first) == {second_tx["id"]}
        h.report["data"]["invoicePaymentContract"].update({
            "secondPayment": {"body": second_body, "transactionId": second_tx["id"], "paidAt": inv_paid["paidAt"]},
        })
        record_conditions("after full supplier invoice payment before bonus")

        # New key after full payment and identical post-settlement replay: current contract rejects both without a new expense.
        before_newkey = h.snapshot()
        newkey_body = dict(first_body); newkey_body["idempotencyKey"] = new_key("G4SUP3"); newkey_body["amount"] = 180000
        newkey_resp = h.request(accountant, "POST", f"/api/invoices/{invoice_id}/pay", newkey_body)
        newkey_payload = h.expect_error(newkey_resp, 409, "invoice pay new key after full payment")
        assert "Счёт уже оплачен" in newkey_payload.get("message", ""), newkey_payload
        assert h.snapshot() == before_newkey, "new-key post-paid invoice attempt changed state"
        before_postpaid_replay = h.snapshot()
        postpaid_replay = h.request(accountant, "POST", f"/api/invoices/{invoice_id}/pay", second_body)
        assert postpaid_replay.status_code == 200, (postpaid_replay.status_code, postpaid_replay.text[:300])
        postpaid_payload = postpaid_replay.json()["data"]
        assert postpaid_payload.get("replay") is True and postpaid_payload["transaction"]["id"] == second_tx["id"], postpaid_payload
        assert h.snapshot() == before_postpaid_replay, "post-paid identical replay changed state"
        assert confirmed_expense_ids() == ids_after_full
        h.report["data"]["invoicePaymentContract"].update({
            "newKeyAfterFull": {"status": 409, "message": newkey_payload.get("message"), "snapshotUnchanged": True},
            "sameKeyIdenticalAfterFull": {"status": 200, "replay": True, "sameTransaction": True, "snapshotUnchanged": True},
            "confirmedInvoiceExpenseRows": [first_tx["id"], second_tx["id"]],
        })

        cmap_after_supplier = blocked_completion(
            "after full supplier payment before designer bonus", ["designer_bonus_paid", "stages_completed"]
        )
        assert cmap_after_supplier["supplier_invoices_paid"] is True

        # REL04-T04-B current contract: mark-paid settles the previously earned OPEN liability and creates exactly
        # one performer_payout cash expense; it must not change revenue/COGS/WIP or re-post the cost.
        project_id_for_bonus = fixture.data["projectId"]
        def ledger_snapshot():
            led = h.one_dict(
                'SELECT (SELECT coalesce(sum("amountKopecks"),0) FROM "RevenueRecognition" WHERE "projectId"=%s) AS revenue, '
                ' (SELECT coalesce(sum("amountKopecks"),0) FROM "CostRecognition" WHERE "projectId"=%s AND location=%s) AS cogs, '
                ' (SELECT count(*) FROM "CostEvent" WHERE "projectId"=%s) AS events',
                (project_id_for_bonus, project_id_for_bonus, "COGS", project_id_for_bonus))
            payouts = h.dicts('SELECT id,amount,type,source FROM "Transaction" WHERE "projectId"=%s AND source=%s AND "deletedAt" IS NULL ORDER BY id', (project_id_for_bonus, "performer_payout"))
            liab = h.one_dict('SELECT l.status, l."outstandingKopecks" AS outstanding FROM "PerformerLiability" l JOIN "CostEvent" e ON e.id=l."costEventId" WHERE e."projectId"=%s AND e."sourceType"=%s', (project_id_for_bonus, "DESIGNER_BONUS_EARNED"))
            return {"revenueKopecks": str(int(led["revenue"])), "cogsKopecks": str(int(led["cogs"])), "costEventCount": int(led["events"]), "payoutIds": [r["id"] for r in payouts], "payoutAmounts": [str(r["amount"]) for r in payouts], "liabilityStatus": liab["status"] if liab else None, "liabilityOutstandingKopecks": str(int(liab["outstanding"])) if liab else None}
        before_bonus_payout = ledger_snapshot()
        assert before_bonus_payout["liabilityStatus"] == "OPEN" and before_bonus_payout["liabilityOutstandingKopecks"] == "2500000", before_bonus_payout
        fixture.pay_designer_bonus()
        bonus_row = h.one_dict('SELECT id,amount,status,"paidAt" FROM "DesignerBonus" WHERE id=%s', (fixture.data["designerBonusId"],))
        assert bonus_row["status"] == "paid" and bonus_row["paidAt"] and dec(bonus_row["amount"]) == Decimal("25000.00"), bonus_row
        after_bonus_payout = ledger_snapshot()
        new_payout_ids = [x for x in after_bonus_payout["payoutIds"] if x not in before_bonus_payout["payoutIds"]]
        assert len(new_payout_ids) == 1, (before_bonus_payout, after_bonus_payout)
        assert after_bonus_payout["payoutAmounts"] == ["25000.00"], after_bonus_payout
        assert after_bonus_payout["liabilityStatus"] == "SETTLED" and after_bonus_payout["liabilityOutstandingKopecks"] == "0", after_bonus_payout
        assert after_bonus_payout["revenueKopecks"] == before_bonus_payout["revenueKopecks"] and after_bonus_payout["cogsKopecks"] == before_bonus_payout["cogsKopecks"] and after_bonus_payout["costEventCount"] == before_bonus_payout["costEventCount"], (before_bonus_payout, after_bonus_payout)
        # Repeat payout (sequential, twice): idempotent, same paidAt, no new cash/cost rows.
        before_bonus_replay = h.snapshot()
        first_repeat_paid_at = None
        for attempt in range(2):
            repeat_bonus = h.request(accountant, "PATCH", f"/api/designer-bonuses/{fixture.data['designerBonusId']}/mark-paid", {}, expected=200)
            repeated = repeat_bonus.json()["data"]
            assert repeated["status"] == "paid" and repeated["paidAt"], repeated
            if first_repeat_paid_at is None:
                first_repeat_paid_at = repeated["paidAt"]
            else:
                assert repeated["paidAt"] == first_repeat_paid_at, repeated
        assert h.snapshot() == before_bonus_replay, "repeat bonus payout changed state"
        assert ledger_snapshot() == after_bonus_payout, "repeat bonus payout changed ledgers or cash"
        h.report["data"]["bonusPayout"] = {
            "earnedBeforePayout": before_bonus_payout,
            "afterPayout": after_bonus_payout,
            "newPayoutTransactionId": new_payout_ids[0],
            "noRecost": True,
            "repeatMarkPaidIdempotent": True,
            "bonusStatus": "paid",
            "bonusPaidAt": str(bonus_row["paidAt"]),
        }
        cmap_bonus = blocked_completion("after designer bonus before project stages and manual cost records", ["stages_completed"])
        assert cmap_bonus["designer_bonus_paid"] is True
        record_conditions("all seven statuses except project stages completed")

        # No normal delivery/installation/bonus operation above created expense rows. Registered manual cash
        # settlements are supported and tracked with their operation reference; projectResult observation is separate.
        manual_costs = fixture.record_manual_cost_transactions()
        assert len(manual_costs) == 2 and all(row.get("source") == "manual" for row in manual_costs), manual_costs
        ids_after_manual = confirmed_expense_ids()
        assert set(ids_after_manual) - set(ids_after_full) == ({row["id"] for row in manual_costs} | set(new_payout_ids)), (ids_after_manual, ids_after_full, manual_costs, new_payout_ids)
        h.report["data"]["operationSideEffects"]["manual_actual_payments"] = {
            "note": "Delivery/installation completion did not create automatic cash expenses; their manual confirmed payout rows are recorded. Designer bonus payout is created automatically by mark-paid via performer_payout; no manual bonus row is added.",
            "rows": manual_costs, "confirmedExpenseIds": ids_after_manual,
        }
        h.phase("A16", "Оплата поставщика и бонуса", True,
                {"invoicePayments": ["100000.00", "80000.00"], "designerBonus": "25000.00",
                 "manualCostRows": [row["id"] for row in manual_costs]})

        # stages_completed is the last condition; check it false (others true), then complete project stages.
        before_stages = blocked_completion("after settlements before project stages completed", ["stages_completed"])
        assert all(v for k, v in before_stages.items() if k != "stages_completed"), before_stages
        stage_count = fixture.complete_project_stages()
        assert stage_count >= 1
        ready = readiness()
        cmap = condition_map(ready)
        assert ready["ready"] is True and len(cmap) == 7 and all(cmap.values()), (ready, cmap)
        record_conditions("all seven closure conditions met")
        for key in cmap:
            assert condition_false_checks.get(key), ("closure condition never observed false with 409", key)
        h.report["data"]["closureConditionEvidence"] = {
            "allSevenFalseObserved": True,
            "conditionFalseChecks": condition_false_checks,
            "conditionTimeline": timeline,
        }
        h.phase("A17", "Проверка семи условий закрытия", True, {"conditions": cmap})

        # A18 — atomic closure and deal won
        before_complete_status = h.one_dict('SELECT status FROM "Project" WHERE id=%s', (fixture.data["projectId"],))
        completed = h.post(admin, project_path("/complete"), expected=200).json()["data"]
        assert completed["project"]["status"] == "completed", completed
        project_row = h.one_dict('SELECT status,"completedAt","warrantyEndDate" FROM "Project" WHERE id=%s', (fixture.data["projectId"],))
        assert project_row and project_row["status"] == "completed" and project_row["completedAt"], project_row
        deal_row = h.one_dict(
            'SELECT d."stageId",d."closedAt",s.code,s."isWonStage" FROM "Deal" d JOIN "DealStage" s ON s.id=d."stageId" WHERE d.id=%s',
            (fixture.data["dealId"],),
        )
        assert deal_row and deal_row["isWonStage"] and deal_row["closedAt"], deal_row
        h.phase("A18", "Атомарное закрытие проекта и перевод сделки в won", True, {"project": project_row, "deal": deal_row})

        # A19 — independent exact-kopeck cash/contract-debt/supplier-debt + final stock oracle
        pid = fixture.data["projectId"]
        transactions = h.dicts(
            'SELECT id,type,status,amount,"invoiceId","projectId" FROM "Transaction" '
            'WHERE ("projectId"=%s OR "invoiceId"=%s) AND "deletedAt" IS NULL AND status=%s ORDER BY id',
            (pid, invoice_id, "confirmed"),
        )
        incomes = [row["amount"] for row in transactions if row["type"] == "income"]
        expenses = [row["amount"] for row in transactions if row["type"] == "expense"]
        assert len(incomes) == 2 and sum((dec(x) for x in incomes), Decimal()) == Decimal("500000"), incomes
        assert len(expenses) == 5 and sum((dec(x) for x in expenses), Decimal()) == Decimal("240000"), expenses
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
        invoice_total = h.scalar('SELECT "totalAmount" FROM "Invoice" WHERE id=%s', (invoice_id,))
        invoice_paid = [row["amount"] for row in transactions if row["type"] == "expense" and row["invoiceId"] == invoice_id]
        assert len(invoice_paid) == 2 and supplier_payable(invoice_total, invoice_paid) == Decimal("0.00")
        final_stock = stock_observe("final_after_completion", {"in": 1, "reserve": 1, "release": 1, "out": 1})
        assert all(Decimal(v["actual"]["quantity"]) == ZERO and Decimal(v["actual"]["reservedQty"]) == ZERO and Decimal(v["actual"]["availableQty"]) == ZERO for v in final_stock.values())
        h.report["data"]["oracle"] = {
            "cash": {k: str(v) for k, v in cash.items()},
            "invoicePaymentTransactionIds": [first_tx["id"], second_tx["id"]],
            "manualCostTransactionIds": [row["id"] for row in manual_costs],
            "stock": final_stock,
            "blockedMeasures": ["accrued profit/margin (OWNER-01/02)", "inventory valuation (OWNER-03)", "business timezone boundaries (OWNER-07)"],
        }
        # Separate non-gating observation requested by COR-02; not an approved profit assertion.
        observed_result = finance.get("result") or {}
        h.report["data"]["policyObservation_projectResult"] = {
            "policyStatus": "NOT APPROVED / G4-01B",
            "cashResult": str(dec(finance.get("cashResult"))),
            "reportedResultExpense": str(dec(observed_result.get("expense"))),
            "reportedResultProfit": str(dec(observed_result.get("profit"))),
            "reportedMargin": observed_result.get("margin"),
            "hypothesis": "Manual delivery/installation/bonus payout rows may coexist with projectResult fallback for the same completed objects; runtime probe required, not asserted as PASS/FAIL here.",
        }
        h.phase("A19", "Итоговая сверка денежных и складских данных", True,
                {"cashResult": "260000.00", "stockItemsReconciled": len(final_stock), "confirmedExpenseRows": len(expenses)})

        # REL04-T04-B — authoritative accrual result from RevenueRecognition / CostRecognition ledgers (read-only SQL).
        fin_ledgers = h.one_dict(
            'SELECT '
            ' (SELECT coalesce(sum("amountKopecks"),0) FROM "RevenueRecognition" WHERE "projectId"=%s) AS revenue, '
            ' (SELECT coalesce(sum("amountKopecks"),0) FROM "CostRecognition" WHERE "projectId"=%s AND location=%s) AS cogs, '
            ' (SELECT coalesce(sum("amountKopecks"),0) FROM "CostRecognition" WHERE "projectId"=%s AND location=%s) AS wip, '
            ' (SELECT count(*) FROM "RevenueRecognition" WHERE "projectId"=%s) AS revenue_rows',
            (pid, pid, "COGS", pid, "WIP", pid),
        )
        cost_by_class = {row["costClass"]: int(row["amount"]) for row in h.dicts(
            'SELECT "costClass", coalesce(sum("amountKopecks"),0) AS amount FROM "CostRecognition" '
            'WHERE "projectId"=%s AND location=%s GROUP BY "costClass" ORDER BY "costClass"', (pid, "COGS"))}
        revenue = int(fin_ledgers["revenue"]); cogs = int(fin_ledgers["cogs"]); wip = int(fin_ledgers["wip"])
        gross = revenue - cogs
        margin_bps = int(Decimal(gross) * Decimal(10000) / Decimal(revenue)) if revenue > 0 else None
        assert revenue == 50_000_000 and cogs == 24_000_000 and wip == 0 and gross == 26_000_000 and margin_bps == 5200, (fin_ledgers, cost_by_class)
        assert cost_by_class == {"MATERIALS": 18_000_000, "DELIVERY": 1_000_000, "INSTALLATION": 2_500_000, "DESIGNER_BONUS": 2_500_000}, cost_by_class
        assert int(fin_ledgers["revenue_rows"]) == 1, fin_ledgers
        h.report["data"]["financialRecognitionOracle"] = {
            "revenueKopecks": str(revenue), "costKopecks": str(cogs), "grossProfitKopecks": str(gross),
            "grossMarginBasisPoints": margin_bps, "wipKopecks": str(wip), "revenueRows": int(fin_ledgers["revenue_rows"]),
            "costByClassKopecks": {k: str(v) for k, v in cost_by_class.items()},
            "cashResultKopecks": "26000000",
        }
        print("G4_REL04_FIN_ORACLE revenue=50000000 cost=24000000 gross=26000000 marginBps=5200 wip=0 PASS", flush=True)

        # A20 — exact audit/history, idempotent replay, business-key uniqueness, no external mail
        prod_id = fixture.data["productionId"]
        assert h.scalar('SELECT count(*) FROM "Production" WHERE id=%s', (prod_id,)) == 1
        assert h.scalar('SELECT count(*) FROM "ProductionStage" WHERE "productionId"=%s', (prod_id,)) == 8
        assert h.scalar('SELECT count(*) FROM "ProductionOperationIdempotency" WHERE "productionId"=%s', (prod_id,)) == 1
        outbox = h.dicts('SELECT status,"operation","eventKey" FROM "ProductionWorkflowOutbox" WHERE "productionId"=%s', (prod_id,))
        assert len(outbox) == 1 and outbox[0]["status"] == "processed" and outbox[0]["operation"] == "production:created", outbox
        create_history = h.dicts(
            'SELECT action,"actorId" FROM "ProductionHistory" WHERE "productionId"=%s AND action=%s ORDER BY id', (prod_id, "create")
        )
        assert len(create_history) == 9 and all(row["actorId"] == uid["OPS03E_M"] for row in create_history), create_history
        stage_history = h.dicts(
            'SELECT "entityId",action,"actorId","afterState" FROM "ProductionHistory" WHERE "productionId"=%s AND action=%s ORDER BY id',
            (prod_id, "stage-update"),
        )
        for stage in stage_rows:
            matched = [row for row in stage_history if row["entityId"] == h.scalar('SELECT id FROM "ProductionStage" WHERE "productionId"=%s AND code=%s', (prod_id, stage["code"])) and (row["afterState"] or {}).get("status") == "completed"]
            assert len(matched) == 1 and matched[0]["actorId"] == uid["ADMIN"], (stage["code"], matched)

        # Exact invoice approval audit with actor + link.
        invoice_audits = h.dicts('SELECT "userId",action,changes FROM "AuditLog" WHERE "entityType"=%s AND "entityId"=%s', ("invoice", invoice_id))
        assert len(invoice_audits) == 1 and invoice_audits[0]["action"] == "approve_reconciliation" and invoice_audits[0]["userId"] == uid["OPS03E_D"], invoice_audits
        assert (invoice_audits[0]["changes"] or {}).get("to") == "approved", invoice_audits[0]
        # Bonus update + payout have exact actors, entity relation and no override declaration.
        bonus_audits = h.dicts('SELECT action,"userId",metadata FROM "AuditLog" WHERE "entityType"=%s AND "entityId"=%s ORDER BY "createdAt", id', ("designer_bonus", fixture.data["designerBonusId"]))
        bonus_by_action = {row["action"]: row for row in bonus_audits}
        assert "mark_paid" in bonus_by_action and "update" in bonus_by_action, bonus_audits
        assert bonus_by_action["mark_paid"]["userId"] == uid["OPS03E_B"], bonus_audits
        assert bonus_by_action["update"]["userId"] == uid["OPS03E_B"], bonus_audits
        bonus_meta = bonus_by_action["mark_paid"]["metadata"] or {}
        assert bonus_meta.get("overrideUnmet") is False and bonus_meta.get("reason") is None, bonus_meta
        assert dec(bonus_meta.get("contractAmount")) == Decimal("500000"), bonus_meta
        assert dec(bonus_meta.get("confirmedIncome")) in (Decimal("500000"), Decimal("0")), bonus_meta
        h.report["data"]["bonusAuditObserved"] = [{"action": row["action"], "userId": row["userId"]} for row in bonus_audits]

        # Completion history: exact actor, previous status and deal transition link.
        project_history = h.dicts(
            'SELECT "fromStatus","toStatus","changedById","reason" FROM "ProjectStatusHistory" WHERE "projectId"=%s ORDER BY "changedAt",id', (pid,)
        )
        assert len(project_history) == 1 and project_history[0]["toStatus"] == "completed" and project_history[0]["fromStatus"] == before_complete_status["status"] and project_history[0]["changedById"] == uid["ADMIN"], project_history
        won_stage_id = h.scalar('SELECT id FROM "DealStage" WHERE "pipelineId"=%s AND "isWonStage"=true', (h.scalar('SELECT "pipelineId" FROM "Deal" WHERE id=%s', (fixture.data["dealId"],)),))
        deal_history = h.dicts('SELECT "toStageId","changedBy" FROM "DealHistory" WHERE "dealId"=%s AND "toStageId"=%s AND "changedBy"=%s', (fixture.data["dealId"], won_stage_id, uid["ADMIN"]))
        assert len(deal_history) == 1, deal_history
        # Issue idempotency rows carry supply actor and point to the actual out transaction.
        issue_idem = h.scalar(
            'SELECT count(*) FROM "WarehouseOperationIdempotency" w JOIN "WarehouseTransaction" t ON t.id=w."transactionId" '
            'WHERE t."productionId"=%s AND t.type=%s AND w."actorId"=%s AND w.operation=%s',
            (prod_id, "out", uid["OPS03E_S"], "warehouse:transaction"),
        )
        assert issue_idem == 4, issue_idem
        # No external recipient: exactly the synthetic invalid address appears for this PR, no other project mail log.
        email_logs = h.dicts('SELECT "to",direction FROM "EmailLog" WHERE "projectId"=%s ORDER BY id', (pid,))
        assert len(email_logs) == 1 and email_logs[0]["direction"] == "outbound" and email_logs[0]["to"].endswith("@example.invalid"), email_logs

        # Business-key duplicate checks (not only UUID uniqueness).
        duplicate_queries = {
            "Project_by_deal": ('SELECT count(*) FROM (SELECT "dealId",count(*) FROM "Project" WHERE "dealId"=%s GROUP BY "dealId" HAVING count(*)>1) d', (fixture.data["dealId"],)),
            "Contract_by_deal": ('SELECT count(*) FROM (SELECT "dealId",count(*) FROM "Contract" WHERE "dealId"=%s GROUP BY "dealId" HAVING count(*)>1) d', (fixture.data["dealId"],)),
            "PurchaseRequest_per_project": ('SELECT count(*) FROM (SELECT "projectId",count(*) FROM "PurchaseRequest" WHERE "projectId"=%s GROUP BY "projectId" HAVING count(*)>1) d', (pid,)),
            "Invoice_number": ('SELECT count(*) FROM (SELECT "invoiceNumber",count(*) FROM "Invoice" WHERE "projectId"=%s GROUP BY "invoiceNumber" HAVING count(*)>1) d', (pid,)),
            "Production_per_project": ('SELECT count(*) FROM (SELECT "projectId",count(*) FROM "Production" WHERE "projectId"=%s GROUP BY "projectId" HAVING count(*)>1) d', (pid,)),
            "ProductionStage_code": ('SELECT count(*) FROM (SELECT "productionId",code,count(*) FROM "ProductionStage" WHERE "productionId"=%s GROUP BY "productionId",code HAVING count(*)>1) d', (prod_id,)),
            "BOMItem_article": ('SELECT count(*) FROM (SELECT "bomId",article,count(*) FROM "BOMItem" WHERE "bomId"=%s GROUP BY "bomId",article HAVING count(*)>1) d', (fixture.data["bomId"],)),
            "WarehouseItem_article": ('SELECT count(*) FROM (SELECT article,count(*) FROM "WarehouseItem" WHERE article = ANY(%s) GROUP BY article HAVING count(*)>1) d', ([i["article"] for i in fixture.bom_items],)),
            "Reservation_production_bom": ('SELECT count(*) FROM (SELECT "productionId","bomItemId",count(*) FROM "WarehouseReservation" WHERE "productionId"=%s GROUP BY "productionId","bomItemId" HAVING count(*)>1) d', (prod_id,)),
            "ProjectPayment_type": ('SELECT count(*) FROM (SELECT "projectId","paymentType",count(*) FROM "ProjectPayment" WHERE "projectId"=%s GROUP BY "projectId","paymentType" HAVING count(*)>1) d', (pid,)),
        }
        duplicate_counts = {name: h.scalar(query, args) for name, (query, args) in duplicate_queries.items()}
        assert all(v == 0 for v in duplicate_counts.values()), duplicate_counts

        # Idempotent production create: identical request body => 201 same id, unchanged state.
        replay_body = {
            "title": "G4-01A производство " + h.run_id, "type": "PLATE",
            "materialMode": "our_materials", "idempotencyKey": fixture.data["productionKey"],
        }
        before_replay = h.snapshot()
        replay = h.request(manager, "POST", f"/api/projects/{pid}/productions", replay_body)
        assert replay.status_code == 201, (replay.status_code, replay.text[:300])
        assert replay.json()["data"]["id"] == prod_id
        assert h.snapshot() == before_replay, "production idempotent replay changed state"
        # Same key + altered payload => contract conflict, no new production.
        changed_prod_body = dict(replay_body); changed_prod_body["title"] = replay_body["title"] + " CHANGED"
        before_changed_prod = h.snapshot()
        changed_prod = h.request(manager, "POST", f"/api/projects/{pid}/productions", changed_prod_body)
        changed_prod_payload = h.expect_error(changed_prod, 409, "production create same-key changed payload")
        assert "другим содержимым" in changed_prod_payload.get("message", ""), changed_prod_payload
        assert h.snapshot() == before_changed_prod, "changed production replay changed state"
        # Replay completion: already completed is 409, no further history/status write.
        before_complete_replay = h.snapshot()
        complete_replay = h.request(admin, "POST", project_path("/complete"), None)
        complete_payload = h.expect_error(complete_replay, 409, "complete already completed project")
        assert "уже закрыт" in complete_payload.get("message", ""), complete_payload
        assert h.snapshot() == before_complete_replay, "project completion replay changed state"
        h.report["data"]["replayContracts"] = {
            "productionSameKeyIdentical": {"status": 201, "sameId": True, "snapshotUnchanged": True},
            "productionSameKeyChanged": {"status": 409, "message": changed_prod_payload.get("message"), "snapshotUnchanged": True},
            "invoiceSameKeyIdenticalUnpaid": {"status": 200, "replay": True, "sameTransaction": True, "snapshotUnchanged": True},
            "invoiceSameKeyChangedUnpaid": {"status": 409, "message": changed_payload.get("message"), "snapshotUnchanged": True},
            "invoiceNewKeyAfterFull": {"status": 409, "message": newkey_payload.get("message"), "snapshotUnchanged": True},
            "invoiceSameKeyIdenticalAfterFull": {"status": 200, "replay": True, "sameTransaction": True, "snapshotUnchanged": True},
            "completionReplay": {"status": 409, "message": complete_payload.get("message"), "snapshotUnchanged": True},
        }
        h.phase("A20", "История, аудит, повторные запросы и отсутствие дублей", True,
                {"productionCreateHistory": 9, "productionStageCompletedAudit": 6,
                 "businessKeyDuplicateCounts": duplicate_counts, "replayContracts": h.report["data"]["replayContracts"],
                 "onlySyntheticEmailRecipient": email_logs[0]["to"]})

        h.report["status"] = "PASS"
        h.report["result"] = "G4-01A_CORE_FLOW_PASS_REL04_ADAPTED"
        h.report["blockedByPolicy"] = ["G4-01B profit/margin", "inventory valuation/FIFO", "business timezone boundaries"]
        h.report["blockedByScope"] = ["quantity-level partial physical receipt (not the partial cash payment contract probe)", "claims/rework", "overpayment/refund"]
        h.report["uiParity"] = "NOT CLOSED — separate G4-10 UI parity assertion; this harness is API/DB core-flow only"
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
