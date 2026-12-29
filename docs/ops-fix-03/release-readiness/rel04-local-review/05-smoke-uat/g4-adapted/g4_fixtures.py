"""Synthetic API-only fixture drivers for G4-01A standard order.

Every business write is an authorized HTTP request. Read-only SQL is used only
to discover canonical ids (pipeline/stage/category) and to verify persisted rows.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_key(prefix: str) -> str:
    value = (prefix + "-" + uuid.uuid4().hex).strip("-")
    assert 16 <= len(value) <= 128, (prefix, len(value))
    return value


class G4StandardFixture:
    def __init__(self, h, admin, director, manager, supply, accountant):
        self.h = h
        self.admin = admin
        self.director = director
        self.manager = manager
        self.supply = supply
        self.accountant = accountant
        self.run = h.run_id
        self.data: dict = {}
        self.bom_items: list[dict] = []
        self.warehouse_by_article: dict[str, dict] = {}

    def _p(self, method, session, path, body=None, expected=200, timeout=45):
        return self.h.request(session, method, path, body, expected=expected, timeout=timeout)

    # A01 — client/contact + deal
    def create_client_and_deal(self, title: str):
        response = self._p(
            "POST",
            self.manager,
            "/api/contacts",
            {
                "type": "person",
                "firstName": "Галина",
                "lastName": "Синтетическая",
                "phone": "+79990000001",
                "email": f"g4-01a-{self.run}@example.invalid",
                "notes": "G4-01A synthetic client; no real personal data",
            },
            expected=201,
        )
        contact = response.json()["data"]
        stage = self.h.one_dict(
            'SELECT s."pipelineId", s.id FROM "DealStage" s JOIN "Pipeline" p ON p.id=s."pipelineId" '
            'WHERE s.code=%s ORDER BY p."createdAt", s."order" LIMIT 1',
            ("new",),
        )
        assert stage, "canonical initial deal stage not found"
        response = self._p(
            "POST",
            self.manager,
            "/api/deals",
            {
                "title": title,
                "pipelineId": stage["pipelineId"],
                "stageId": stage["id"],
                "amount": 500000,
                "contactId": contact["id"],
                "description": "G4-01A synthetic standard order; no external delivery",
            },
            expected=201,
        )
        deal = response.json()["data"]
        self.data.update(contactId=contact["id"], dealId=deal["id"], title=title)
        return contact, deal

    # A02 — convert canonical order, sign contract via supported PATCH
    def convert_order(self):
        deal_id = self.data["dealId"]
        response = self._p(
            "POST",
            self.manager,
            f"/api/deals/{deal_id}/convert-to-project",
            {"name": self.data["title"], "contactId": self.data["contactId"]},
            expected=201,
        )
        payload = response.json()["data"]
        project = payload.get("project") or {}
        contract = payload.get("contract") or {}
        project_id = project.get("id")
        contract_id = contract.get("id") or project.get("contractId")
        assert project_id and contract_id, payload.keys()
        self.data.update(projectId=project_id, contractId=contract_id)
        self.data["conversionPayloadKeys"] = list(payload.keys())
        return payload

    def sign_contract(self):
        contract_id = self.data["contractId"]
        signed_at = now_iso()
        self._p(
            "PATCH",
            self.manager,
            f"/api/contracts/{contract_id}",
            {"status": "signed", "signedAt": signed_at},
            expected=200,
        )
        contract_row = self.h.one_dict('SELECT status,"signedAt",amount FROM "Contract" WHERE id=%s', (contract_id,))
        assert contract_row and contract_row["status"] == "signed" and contract_row["signedAt"]
        self.data["signedAt"] = signed_at
        return contract_row

    def convert_and_sign(self):
        payload = self.convert_order()
        self.sign_contract()
        return payload

    # A03 — default schedule and prepayment
    def payments(self):
        response = self._p("GET", self.manager, f"/api/projects/{self.data['projectId']}/payments", expected=200)
        data = response.json()["data"]
        self.data["payments"] = [
            {"id": p["id"], "paymentType": p.get("paymentType"), "plannedAmount": str(p.get("plannedAmount"))}
            for p in data
        ]
        return data

    def record_client_payment(self, payment_type: str, amount=None, description=None, key_prefix="G4PAY"):
        rows = self.payments()
        row = next((p for p in rows if p.get("paymentType") == payment_type), None)
        assert row, ("payment stage missing", payment_type, [(p.get("paymentType"), p.get("id")) for p in rows])
        amount = str(row["plannedAmount"]) if amount is None else amount
        body = {
            "amount": float(amount),
            "paymentMethod": "bank",
            "transactionDate": now_iso(),
            "description": description or f"G4-01A {payment_type} client payment",
            "idempotencyKey": new_key(key_prefix),
        }
        response = self._p(
            "POST",
            self.accountant,
            f"/api/project-payments/{row['id']}/record",
            body,
            expected=201,
        )
        self.data.setdefault("clientPayments", []).append(
            {"paymentType": payment_type, "stageId": row["id"], "amount": amount, "key": body["idempotencyKey"], "response": response.json()["data"]}
        )
        return response

    # A04 — supplier + BOM (4 lines)
    def create_supplier(self):
        response = self._p(
            "POST",
            self.supply,
            "/api/counterparties",
            {
                "name": "ООО «G4-01A Синтетический поставщик» " + self.run,
                "type": "supplier",
                "types": ["materials", "universal"],
                "email": f"g4-supplier-{self.run}@example.invalid",
                "phone": "+70000000002",
                "contactPerson": "Синтетический поставщик",
                "address": "Синтетический адрес",
                "notes": "G4-01A local-only supplier; no external mail",
            },
            expected=201,
        )
        supplier = response.json()["data"]
        self.data.update(supplierId=supplier["id"], supplierEmail=supplier.get("email"))
        return supplier

    def create_bom(self):
        supplier_id = self.data["supplierId"]
        specs = [
            ("ЛДСП G4-01A " + self.run, "G4-LDSP-" + self.run, "Плитные материалы", 30, "лист", 3500),
            ("МДФ G4-01A " + self.run, "G4-MDF-" + self.run, "Плитные материалы", 10, "лист", 4500),
            ("Фурнитура G4-01A " + self.run, "G4-HARD-" + self.run, "Фурнитура", 20, "шт", 1200),
            ("Кромка G4-01A " + self.run, "G4-EDGE-" + self.run, "Кромка", 200, "м", 30),
        ]
        items = [
            {
                "rowNumber": i + 1,
                "name": name,
                "article": article,
                "category": category,
                "quantity": quantity,
                "unit": unit,
                "price": price,
                "supplierId": supplier_id,
                "isFromWarehouse": False,
                "notes": "G4-01A synthetic specification",
            }
            for i, (name, article, category, quantity, unit, price) in enumerate(specs)
        ]
        response = self._p(
            "POST", self.manager, "/api/bom", {"projectId": self.data["projectId"], "items": items}, expected=201
        )
        body = response.json()["data"]
        bom_items = body.get("items") or body.get("BOMItem")
        assert len(bom_items) == 4, (list(body.keys()), len(bom_items or []))
        self.bom_items = bom_items
        self.data["bomId"] = body["id"]
        self._p("POST", self.manager, f"/api/bom/{body['id']}/lock", expected=200)
        return body

    # A05 — price request → supplier email log → invoice → approval
    def send_request_and_approve_invoice(self):
        project_id = self.data["projectId"]
        supplier_id = self.data["supplierId"]
        supplier_email = self.data["supplierEmail"]
        pr_key = new_key("G4PR")
        line_items = [
            {
                "bomItemId": item["id"],
                "quantity": item["quantity"],
                "price": float(item["price"]),
                "available": False,
                "availableQty": 0,
                "deliveryDays": 0,
            }
            for item in self.bom_items
        ]
        pr_body = {
            "projectId": project_id,
            "supplierId": supplier_id,
            "idempotencyKey": pr_key,
            "number": "G4-01A-" + self.run,
            "emailTo": supplier_email,
            "emailSubject": "G4-01A synthetic purchase " + self.run,
            "emailBody": "Synthetic G4-01A purchase request; local verification only",
            "notes": "G4-01A standard order procurement",
            "items": line_items,
        }
        response = self._p("POST", self.supply, "/api/purchase-requests", pr_body, expected=201)
        request_row = response.json()["data"]
        request_id = request_row["id"]
        self.data.update(purchaseRequestId=request_id, purchaseRequestKey=pr_key)
        # Accepted API status machine: draft -> sent; sender logs an outbound EmailLog only.
        self._p("POST", self.manager, f"/api/purchase-requests/{request_id}/send", expected=200)

        invoice_number = "G4-INV-" + self.run
        invoice_body = {
            "projectId": project_id,
            "supplierId": supplier_id,
            "purchaseRequestId": request_id,
            "invoiceNumber": invoice_number,
            "totalAmount": 180000.0,
            "dueDate": "2026-12-31",
            "notes": "G4-01A synthetic supplier invoice; exact 180000.00",
            "items": [
                {"name": item["name"], "quantity": item["quantity"], "price": float(item["price"])}
                for item in self.bom_items
            ],
        }
        response = self._p("POST", self.accountant, "/api/invoices", invoice_body, expected=201)
        invoice_id = response.json()["data"]["id"]
        self.data.update(invoiceId=invoice_id, invoiceNumber=invoice_number, invoiceTotal="180000.00")

        detail = self._p("GET", self.accountant, f"/api/invoices/{invoice_id}", expected=200).json()["data"]
        invoice_items = detail.get("InvoiceItem") or detail.get("items") or []
        assert len(invoice_items) == 4, (list(detail.keys()), len(invoice_items))
        by_name = {item["name"]: item for item in self.bom_items}
        for item in invoice_items:
            bom = by_name.get(item["name"])
            assert bom, ("invoice line not in BOM", item.get("name"))
            self._p(
                "POST",
                self.accountant,
                f"/api/invoices/items/{item['id']}/match",
                {"bomItemId": bom["id"]},
                expected=200,
            )
        self._p("POST", self.accountant, f"/api/invoices/{invoice_id}/recompute", expected=200)
        # Director-only decision; must be approved before warehouse receipt.
        self._p("POST", self.director, f"/api/invoices/{invoice_id}/approve", expected=200)
        row = self.h.one_dict('SELECT status,"totalAmount","purchaseRequestId" FROM "Invoice" WHERE id=%s', (invoice_id,))
        assert row and row["status"] == "approved", row
        return request_id, invoice_id

    # A06 — material receipt via approved invoice + delivery delivered
    def receive_materials(self):
        project_id = self.data["projectId"]
        supplier_id = self.data["supplierId"]
        invoice_id = self.data["invoiceId"]
        response = self._p(
            "POST",
            self.supply,
            "/api/deliveries",
            {
                "projectId": project_id,
                "supplierId": supplier_id,
                "invoiceId": invoice_id,
                "deliveryType": "supplier_material",
                "notes": "G4-01A actual supplier material receipt; delivered triggers stock only",
            },
            expected=201,
        )
        delivery_id = response.json()["data"]["id"]
        self._p("PATCH", self.supply, f"/api/deliveries/{delivery_id}/status", {"status": "delivered"}, expected=200)
        self.data["materialDeliveryId"] = delivery_id
        articles = [item["article"] for item in self.bom_items]
        rows = self.h.dicts(
            'SELECT id,name,article,quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE article = ANY(%s)',
            (articles,),
        )
        assert len(rows) == 4, rows
        self.warehouse_by_article = {row["article"]: row for row in rows}
        for item in self.bom_items:
            stock = self.warehouse_by_article[item["article"]]
            assert Decimal(str(stock["quantity"])) == Decimal(str(item["quantity"])), (item["article"], stock)
        return rows

    # A07/A08 — production creation, allocation, reserve, readiness, activate
    def create_production(self):
        project_id = self.data["projectId"]
        production_key = new_key("G4PROD")
        response = self._p(
            "POST",
            self.manager,
            f"/api/projects/{project_id}/productions",
            {
                "title": "G4-01A производство " + self.run,
                "type": "PLATE",
                "materialMode": "our_materials",
                "idempotencyKey": production_key,
            },
            expected=201,
        )
        production = response.json()["data"]
        production_id = production["id"]
        self.data.update(productionId=production_id, productionKey=production_key)
        return production

    def allocate_all(self):
        production_id = self.data["productionId"]
        for item in self.bom_items:
            self._p(
                "PUT",
                self.admin,
                f"/api/productions/{production_id}/allocation",
                {"bomItemId": item["id"], "quantity": item["quantity"]},
                expected=200,
            )
        return len(self.bom_items)

    def reserve_one(self, index: int):
        production_id = self.data["productionId"]
        item = self.bom_items[index]
        stock = self.warehouse_by_article[item["article"]]
        response = self._p(
            "POST",
            self.admin,
            f"/api/productions/{production_id}/reserve",
            {
                "warehouseItemId": stock["id"],
                "bomItemId": item["id"],
                "quantity": item["quantity"],
                "reason": "G4-01A standard order quantitative reserve",
                "idempotencyKey": new_key("G4RES"),
            },
            expected=201,
        )
        result = response.json()
        assert result.get("reservationId"), result
        self.data.setdefault("reserveIds", {})[item["id"]] = result["reservationId"]
        return result

    def reserve_all(self):
        return [self.reserve_one(i) for i in range(len(self.bom_items))]

    def production_readiness(self):
        production_id = self.data["productionId"]
        return self._p("GET", self.admin, f"/api/productions/{production_id}/readiness", expected=200).json()["data"]

    def activate_production(self):
        production_id = self.data["productionId"]
        response = self._p(
            "PATCH",
            self.admin,
            f"/api/productions/{production_id}",
            {"status": "active", "materialsReceived": True},
            expected=200,
        )
        return response.json()["data"]

    # A09 — actual material write-off with addressed reservations
    def issue_materials(self):
        production_id = self.data["productionId"]
        for item in self.bom_items:
            stock = self.warehouse_by_article[item["article"]]
            self._p(
                "POST",
                self.supply,
                f"/api/warehouse/{stock['id']}/transactions",
                {
                    "type": "out",
                    "quantity": item["quantity"],
                    "bomItemId": item["id"],
                    "productionId": production_id,
                    "idempotencyKey": new_key("G4OUT"),
                },
                expected=201,
            )
        return self.h.dicts(
            'SELECT id,type,quantity,"unitCost","bomItemId","productionId" FROM "WarehouseTransaction" WHERE "productionId"=%s ORDER BY id',
            (production_id,),
        )

    # A10/A11 — six mandatory factory stages, then production completion
    def complete_mandatory_stages(self):
        production_id = self.data["productionId"]
        production = self._p("GET", self.admin, f"/api/productions/{production_id}", expected=200).json()["data"]
        stages = {row["code"]: row for row in production["ProductionStage"]}
        required = ["ZAKAZ_MATERIALOV", "POSTUPLENIE", "RASKROY", "POLIROVKA", "KONTROL_KACHESTVA", "UPAKOVKA"]
        for code in required:
            stage_id = stages[code]["id"]
            self._p(
                "PATCH",
                self.admin,
                f"/api/stages/{stage_id}",
                {"status": "active", "startDate": now_iso()},
                expected=200,
            )
            self._p("PATCH", self.admin, f"/api/stages/{stage_id}", {"status": "completed"}, expected=200)
        return len(required)

    def complete_production(self):
        production_id = self.data["productionId"]
        response = self._p("PATCH", self.admin, f"/api/productions/{production_id}", {"status": "completed"}, expected=200)
        done = response.json()["data"]
        assert done["status"] == "completed" and done["progress"] == 100 and done.get("actualEndDate"), done
        return done

    # REL04-T04-B (adapted test-only): draft act + obligation + allocation + WIP consumption via standard HTTP API
    def create_draft_acceptance_structure(self):
        project_id = self.data["projectId"]
        response = self._p(
            "POST", self.manager, f"/api/projects/{project_id}/acceptance-act",
            {"signMethod": "paper", "notes": "G4-01A adapted draft acceptance act"},
            expected=201,
        )
        act = response.json()["data"]
        act_id = act["id"]
        assert self.h.scalar('SELECT status FROM "AcceptanceAct" WHERE id=%s', (act_id,)) == "draft"
        response = self._p(
            "POST", self.accountant, f"/api/projects/{project_id}/finance/obligations",
            {"code": ("G4-01A-OB-" + self.run)[:64], "title": "G4-01A contract obligation", "amountKopecks": "50000000"},
            expected=201,
        )
        obligation_id = response.json()["data"]["id"]
        response = self._p(
            "POST", self.accountant, f"/api/projects/{project_id}/finance/allocations",
            {"acceptanceActId": act_id, "obligationId": obligation_id, "amountKopecks": "50000000",
             "scopeDescription": "G4-01A standard order full contract allocation"},
            expected=201,
        )
        allocation_id = response.json()["data"]["id"]
        self.data.update(acceptanceActId=act_id, obligationId=obligation_id, costAllocationId=allocation_id)
        revenue_count = self.h.scalar('SELECT count(*) FROM "RevenueRecognition" WHERE "projectId"=%s', (project_id,))
        cost_count = self.h.scalar('SELECT count(*) FROM "CostRecognition" WHERE "projectId"=%s', (project_id,))
        cost_event_count = self.h.scalar('SELECT count(*) FROM "CostEvent" WHERE "projectId"=%s', (project_id,))
        assert revenue_count == 0 and cost_count == 0 and cost_event_count == 0, (revenue_count, cost_count, cost_event_count)
        self.data["draftFinance"] = {"acceptanceActId": act_id, "obligationId": obligation_id, "allocationId": allocation_id,
            "acceptanceActStatus": "draft", "revenueRecognitions": revenue_count, "costRecognitions": cost_count, "costEvents": cost_event_count}
        return self.data["draftFinance"]

    def post_wip_consumption(self):
        project_id = self.data["projectId"]
        production_id = self.data["productionId"]
        allocation_id = self.data["costAllocationId"]
        movements = self.h.dicts(
            'SELECT id,"warehouseItemId","bomItemId","quantityMicros","valueKopecks" FROM "WorkshopWipMovement" '
            'WHERE "productionId"=%s AND kind=%s ORDER BY id', (production_id, "ISSUE_TO_WORKSHOP")
        )
        assert movements, "no workshop WIP issue movements"
        results = []
        for movement in movements:
            quantity = float(movement["quantityMicros"]) / 1_000_000
            response = self._p(
                "POST", self.supply, f"/api/productions/{production_id}/wip-outflows",
                {"kind": "CONSUMPTION", "sourceIssueMovementId": movement["id"], "quantity": quantity,
                 "allocationId": allocation_id, "idempotencyKey": new_key("G4WIP")},
                expected=200,
            )
            payload = response.json()["data"]
            assert payload.get("replayed") is False, payload
            assert int(str(payload.get("valueKopecks"))) == int(movement["valueKopecks"]), (payload, movement)
            results.append({"sourceIssueMovementId": movement["id"], "quantity": str(quantity),
                            "valueKopecks": str(payload.get("valueKopecks")),
                            "costEventId": payload.get("costEventId")})
        materials_wip = self.h.scalar(
            'SELECT coalesce(sum("amountKopecks"),0) FROM "CostRecognition" WHERE "projectId"=%s AND location=%s', (project_id, "WIP"))
        cogs = self.h.scalar(
            'SELECT coalesce(sum("amountKopecks"),0) FROM "CostRecognition" WHERE "projectId"=%s AND location=%s', (project_id, "COGS"))
        revenue_count = self.h.scalar('SELECT count(*) FROM "RevenueRecognition" WHERE "projectId"=%s', (project_id,))
        assert int(materials_wip) == 18_000_000, materials_wip
        assert int(cogs) == 0, cogs
        assert revenue_count == 0, revenue_count
        self.data["wipConsumption"] = {"movements": results, "materialsWipKopecks": str(materials_wip),
            "cogsKopecks": str(cogs), "revenueRecognitions": revenue_count}
        return self.data["wipConsumption"]

    # A12 — factual client delivery (no invoice means no supplier stock receipt)
    def client_delivery(self):
        project_id = self.data["projectId"]
        supplier_id = self.data["supplierId"]
        response = self._p(
            "POST",
            self.supply,
            "/api/deliveries",
            {
                "projectId": project_id,
                "supplierId": supplier_id,
                "deliveryType": "client",
                "cost": 10000,
                "costAllocationId": self.data["costAllocationId"],
                "notes": "G4-01A factual client delivery; cost 10000.00",
            },
            expected=201,
        )
        delivery_id = response.json()["data"]["id"]
        self._p("PATCH", self.supply, f"/api/deliveries/{delivery_id}/status", {"status": "delivered"}, expected=200)
        self.data.update(clientDeliveryId=delivery_id, deliveryCost="10000.00")
        return delivery_id

    # A13 — factual installation AFTER full client payment; no director exception
    def complete_installation(self):
        project_id = self.data["projectId"]
        response = self._p(
            "POST",
            self.admin,
            f"/api/projects/{project_id}/installations",
            {"cost": 25000, "advancePercent": 0, "costAllocationId": self.data["costAllocationId"], "notes": "G4-01A factual installation; cost 25000.00"},
            expected=201,
        )
        installation_id = response.json()["data"]["id"]
        self._p(
            "PATCH",
            self.admin,
            f"/api/installations/{installation_id}/status",
            {"status": "started"},
            expected=200,
        )
        self._p(
            "PATCH",
            self.admin,
            f"/api/installations/{installation_id}/status",
            {"status": "completed"},
            expected=200,
        )
        self.data.update(installationId=installation_id, installationCost="25000.00")
        return installation_id

    # A14 — sign the previously created draft act via authorized projects actor
    def sign_acceptance_act(self):
        project_id = self.data["projectId"]
        act_id = self.data.get("acceptanceActId")
        if not act_id:
            response = self._p(
                "POST", self.manager, f"/api/projects/{project_id}/acceptance-act",
                {"signMethod": "paper", "notes": "G4-01A synthetic acceptance act"}, expected=None,
            )
            assert response.status_code in (200, 201), (response.status_code, response.text[:300])
            act_id = response.json()["data"]["id"]
            self.data["acceptanceActId"] = act_id
        self._p("PATCH", self.manager, f"/api/acceptance-acts/{act_id}/sign", {"signMethod": "paper"}, expected=200)
        row = self.h.one_dict('SELECT status,"signedAt","signedById" FROM "AcceptanceAct" WHERE id=%s', (act_id,))
        assert row and row["status"] == "signed" and row["signedAt"] and row["signedById"], row
        self.data["acceptanceActId"] = act_id
        return act_id

    def complete_project_stages(self):
        project_id = self.data["projectId"]
        project = self._p("GET", self.manager, f"/api/projects/{project_id}", expected=200).json()["data"]
        stages = project.get("ProjectStage") or project.get("stages") or self.h.dicts(
            'SELECT id,status FROM "ProjectStage" WHERE "projectId"=%s ORDER BY "order", id', (project_id,)
        )
        assert stages, "no project stages"
        for stage in stages:
            if stage["status"] != "completed":
                self._p(
                    "PATCH",
                    self.manager,
                    f"/api/projects/{project_id}/stages/{stage['id']}",
                    {"status": "completed"},
                    expected=200,
                )
        return len(stages)

    # A15/A16 — final client payment, supplier invoice approval/pay, designer bonus payout + actual costs
    def record_final_client_payment(self):
        return self.record_client_payment(
            "final", amount=None, description="G4-01A final client payment 30%", key_prefix="G4FINAL"
        )

    def approve_invoice_payment(self):
        project_id = self.data["projectId"]
        invoice_id = self.data["invoiceId"]
        # Invoice-payment approval controlled by director.
        approval = self._p(
            "POST",
            self.accountant,
            "/api/approvals",
            {
                "type": "payment",
                "entityId": invoice_id,
                "amount": 180000,
                "comment": "G4-01A synthetic supplier invoice payment approval",
            },
            expected=201,
        ).json()["data"]
        self._p(
            "POST",
            self.director,
            f"/api/approvals/{approval['id']}/decide",
            {"decision": "approved", "comment": "G4-01A director approval for full-test invoice payment"},
            expected=200,
        )
        category = self.h.one_dict(
            'SELECT id,name FROM "Category" WHERE type=%s ORDER BY "order", id LIMIT 1', ("expense",)
        )
        assert category, "expense category missing"
        self.data.update(approvalId=approval["id"], expenseCategoryId=category["id"])
        return self.data["approvalId"]

    def pay_invoice(self, *, amount, key, description, date=None):
        """Return the exact request body plus response; caller can replay it unchanged."""
        invoice_id = self.data["invoiceId"]
        body = {
            "amount": amount,
            "date": date or now_iso(),
            "categoryId": self.data["expenseCategoryId"],
            "description": description,
            "idempotencyKey": key,
        }
        response = self._p(
            "POST", self.accountant, f"/api/invoices/{invoice_id}/pay", body, expected=200
        )
        return body, response

    # REL04-T04-B (adapted test-only): current product auto-creates 10% bonus on conversion and earns it at sign;
    # configure the agreed 5% = 25000.00 via the standard PUT before final payment/earning.
    def configure_designer_bonus(self):
        project_id = self.data["projectId"]
        response = self._p(
            "PUT", self.accountant, f"/api/projects/{project_id}/designer-bonus",
            {"percent": 0.05, "amount": 25000, "notes": "G4-01A agreed designer bonus 5% = 25000.00; configured before final payment/earn"},
            expected=200,
        )
        bonus = self.h.one_dict('SELECT id,amount,percent,status FROM "DesignerBonus" WHERE "projectId"=%s', (project_id,))
        assert bonus and Decimal(str(bonus["amount"])) == Decimal("25000.00") and float(bonus["percent"]) == 0.05 and bonus["status"] == "pending", bonus
        earn_events = self.h.scalar('SELECT count(*) FROM "CostEvent" WHERE "projectId"=%s AND "sourceType"=%s', (project_id, "DESIGNER_BONUS_EARNED"))
        assert earn_events == 0, earn_events
        self.data["bonusConfigured"] = {"id": bonus["id"], "amount": "25000.00", "percent": 0.05, "status": "pending", "costEventsBeforeEarn": earn_events}
        return self.data["bonusConfigured"]

    def pay_designer_bonus(self):
        project_id = self.data["projectId"]
        # Bonus upsert to fixture 25,000.00 (5% of 500,000), then mark paid (requires full client payment).
        self._p(
            "PUT",
            self.accountant,
            f"/api/projects/{project_id}/designer-bonus",
            {"percent": 0.05, "amount": 25000, "notes": "G4-01A synthetic designer bonus; not company tariff"},
            expected=200,
        )
        bonus = self.h.one_dict('SELECT id,amount,status,"paidAt" FROM "DesignerBonus" WHERE "projectId"=%s', (project_id,))
        assert bonus and float(bonus["amount"]) == 25000.0, bonus
        self._p(
            "PATCH",
            self.accountant,
            f"/api/designer-bonuses/{bonus['id']}/mark-paid",
            {},
            expected=200,
        )
        self.data.update(designerBonusId=bonus["id"], designerBonusAmount="25000.00")
        return bonus

    def record_manual_cost_transactions(self):
        # Record actual cash expenses for delivery and installation and the designer payout.
        # Generic finance route only accepts source=manual; these are real confirmed cash-out rows.
        project_id = self.data["projectId"]
        tx_specs = [
            ("delivery", 10000, "G4-01A delivery payout 10000.00; source delivery " + self.data["clientDeliveryId"], "deliveryCostTxn", self.data["clientDeliveryId"]),
            ("installation", 25000, "G4-01A installation payout 25000.00; source installation " + self.data["installationId"], "installationCostTxn", self.data["installationId"]),
        ]
        self.data["costTransactions"] = []
        for label, amount, description, data_key, operation_ref in tx_specs:
            response = self._p(
                "POST",
                self.accountant,
                "/api/transactions",
                {
                    "categoryId": self.data["expenseCategoryId"],
                    "date": now_iso(),
                    "amount": amount,
                    "type": "expense",
                    "projectId": project_id,
                    "description": description,
                    "status": "confirmed",
                    "paymentMethod": "bank",
                },
                expected=201,
            )
            tx = response.json()["data"]
            self.data[data_key] = tx["id"]
            self.data["costTransactions"].append({
                "label": label, "id": tx["id"], "amount": str(tx["amount"]),
                "source": tx.get("source"), "operationRef": operation_ref,
            })
        return self.data["costTransactions"]
