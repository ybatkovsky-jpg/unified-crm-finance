"""G4-01B.1 diagnostic raw-fact collection and environment guards.

Read-only SQL captures facts for independent recomputation; business mutations
are performed only by the separate diagnostics driver through HTTP. This module
does not modify the accepted G4-01A harness.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import psycopg2

from g4_harness_common import Harness
from g4_financial_oracle import (
    breakdown_delta,
    compare_api_result,
    confirmed_cash_summary,
    current_formula,
    dec,
    ensure_exact_match,
    money_str,
    OracleMismatch,
    OracleSchemaError,
    reconcile_cash_fields,
    serialized_formula,
    supplier_liability,
)

ALLOWED_DBS = {
    "material": "unified_crm_g4_01b_material_verify",
    "delivery": "unified_crm_g4_01b_delivery_verify",
    "install": "unified_crm_g4_01b_install_verify",
    "bonus": "unified_crm_g4_01b_bonus_verify",
}
ORIGIN = "http://127.0.0.1:3173"


class FinancialHarness(Harness):
    """Same HTTP/report helpers as accepted common, with G4-01B DB guards."""

    def __init__(self, scenario: str) -> None:
        assert scenario in ALLOWED_DBS, scenario
        self.scenario = scenario
        self.db_name = ALLOWED_DBS[scenario]
        env = os.environ
        self.dsn = env["OPS03G_G4_01B_DSN"]
        u = urlsplit(self.dsn)
        assert u.scheme in ("postgres", "postgresql") and u.hostname == "127.0.0.1"
        assert u.path == "/" + self.db_name and not u.query and not u.fragment, (scenario, u.path)
        self.origin = env["OPS03G_G4_01B_ORIGIN"]
        assert self.origin == ORIGIN
        self.sha = env["OPS03G_G4_01B_SHA"]
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        assert head == self.sha, ("HEAD mismatch", head, self.sha)
        self.run_id = env.get("OPS03G_G4_01B_RUN", uuid.uuid4().hex[:10])
        self.out = Path(env["OPS03G_G4_01B_OUT"]).resolve() / scenario / (self.sha[:8] + "-" + self.run_id)
        self.out.mkdir(parents=True, exist_ok=False)
        self.db = psycopg2.connect(self.dsn)
        self.db.set_session(readonly=True, autocommit=True)
        assert self.rows("SELECT current_database()") == [(self.db_name,)]
        self.report: dict = {
            "gate": "G4-01B.1 financial diagnostics",
            "scenario": scenario,
            "dbName": self.db_name,
            "candidateSha": self.sha,
            "runId": self.run_id,
            "startedAt": datetime.now(timezone.utc).isoformat(),
            "status": "RUNNING",
            "states": {},
            "checks": [],
            "data": {},
        }
        self.sessions = {}
        self.users = {}
        self.save()


def _fingerprint(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def finance_snapshot(h: FinancialHarness) -> dict:
    """Read-only full public-schema snapshot (includes AuditLog and finance tables)."""
    tables = [row[0] for row in h.rows(
        "SELECT table_name FROM information_schema.tables WHERE table_schema='public' "
        "AND table_type='BASE TABLE' ORDER BY table_name"
    )]
    snapshot = {}
    for table in tables:
        quoted = '"' + table.replace('"', '""') + '"'
        snapshot[table] = [row[0] for row in h.rows("SELECT to_jsonb(t)::text FROM " + quoted + " t ORDER BY 1")]
    digest = _fingerprint(snapshot)
    return {
        "digest": digest,
        "tableCount": len(tables),
        "rowCount": sum(len(rows) for rows in snapshot.values()),
        "rowCounts": {name: len(rows) for name, rows in snapshot.items()},
        "containsAuditLog": "AuditLog" in snapshot,
        "containsTransaction": "Transaction" in snapshot,
        "_snapshot": snapshot,
    }


def settle_database(h: FinancialHarness, timeout: float = 8.0) -> dict:
    """Wait for async effects of prior writes (e.g. payment notifications) to quiesce.

    FIN-08 compares database snapshots around read-only GETs. The baseline must be
    taken after prior fire-and-forget notifications settle, otherwise a delayed
    write caused by an earlier payment would be misattributed to GET.
    """
    deadline = time.monotonic() + timeout
    previous = finance_snapshot(h)
    stable_intervals = 0
    while time.monotonic() < deadline:
        time.sleep(0.25)
        current = finance_snapshot(h)
        if current["digest"] == previous["digest"]:
            stable_intervals += 1
            if stable_intervals >= 2:
                current["settledAfterStableIntervals"] = stable_intervals + 1
                return current
        else:
            stable_intervals = 0
        previous = current
    raise AssertionError("database did not settle before FIN-08 baseline")


def collect_state(h: FinancialHarness, session, project_id: str, label: str) -> dict:
    """Capture raw DB facts and GET finances; recompute current formula independently."""
    operations = h.dicts(
        'SELECT id,type,status,amount,date,"invoiceId","projectId",source,"externalId","description","createdAt", "deletedAt" '
        'FROM "Transaction" WHERE "deletedAt" IS NULL AND status=%s AND type IN (%s,%s) '
        'AND ("projectId"=%s OR ("projectId" IS NULL AND type=%s AND "invoiceId" IN (SELECT id FROM "Invoice" WHERE "projectId"=%s))) '
        'ORDER BY date DESC,id',
        ("confirmed", "income", "expense", project_id, "expense", project_id),
    )
    invoices = []
    for inv in h.dicts(
        'SELECT id,status,"totalAmount","paidAt" FROM "Invoice" WHERE "projectId"=%s ORDER BY id',
        (project_id,),
    ):
        inv["InvoiceItem"] = h.dicts(
            'SELECT "bomItemId",quantity FROM "InvoiceItem" WHERE "invoiceId"=%s ORDER BY id', (inv["id"],)
        )
        invoices.append(inv)
    warehouse_issues = h.dicts(
        'SELECT t.id,t."bomItemId",t."productionId",t."reservationId",t.quantity,t."unitCost",t."createdAt",'
        'wi.id AS "warehouseItemId",wi.name,wi.unit,b.price AS "bomPrice" '
        'FROM "WarehouseTransaction" t JOIN "WarehouseItem" wi ON wi.id=t."warehouseItemId" '
        'LEFT JOIN "BOMItem" b ON b.id=t."bomItemId" '
        'WHERE t."projectId"=%s AND t.type=%s ORDER BY t."createdAt",t.id',
        (project_id, "out"),
    )
    deliveries = h.dicts(
        'SELECT id,cost,status,"actualDate","invoiceId" FROM "Delivery" WHERE "projectId"=%s ORDER BY id', (project_id,)
    )
    installations = h.dicts(
        'SELECT id,cost,status,"actualStartDate","actualEndDate" FROM "Installation" WHERE "projectId"=%s ORDER BY id',
        (project_id,),
    )
    designer_bonus = h.one_dict(
        'SELECT id,amount,status,"paidAt" FROM "DesignerBonus" WHERE "projectId"=%s', (project_id,)
    )
    excluded_transactions = h.dicts(
        'SELECT id,type,status,amount,date,"invoiceId","projectId",source,"externalId","description","createdAt","deletedAt" '
        'FROM "Transaction" WHERE ("projectId"=%s OR "invoiceId" IN (SELECT id FROM "Invoice" WHERE "projectId"=%s)) '
        'AND (status<>%s OR "deletedAt" IS NOT NULL) ORDER BY id',
        (project_id, project_id, "confirmed"),
    )
    installation_ids = [row["id"] for row in installations]
    installation_audits = h.dicts(
        'SELECT id,"userId",action,"entityId",metadata FROM "AuditLog" WHERE "entityType"=%s AND "entityId"=ANY(%s) ORDER BY id',
        ("installation", installation_ids),
    ) if installation_ids else []
    bonus_audits = h.dicts(
        'SELECT id,"userId",action,"entityId",metadata FROM "AuditLog" WHERE "entityType"=%s AND "entityId"=%s ORDER BY id',
        ("designer_bonus", designer_bonus["id"]),
    ) if designer_bonus else []
    raw = {
        "operations": operations,
        "invoices": invoices,
        "warehouse_issues": warehouse_issues,
        "deliveries": deliveries,
        "installations": installations,
        "designer_bonus": designer_bonus,
    }
    api = h.get(session, f"/api/projects/{project_id}/finances").json()["data"]
    computed = current_formula(raw)
    comparison = compare_api_result(api["result"], computed)
    cash_reconciliation = reconcile_cash_fields(api, raw)
    recorded_sources = sorted({
        f"{row['source']}:{'null' if row.get('externalId') is None else row['externalId']}"
        for row in operations if row["type"] == "expense"
    })
    warehouse_fingerprint = _fingerprint(warehouse_issues)
    facts = {
        "label": label,
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "raw": raw,
        "apiFinances": api,
        "oracleRecompute": serialized_formula(computed),
        "apiVsOracle": comparison,
        "confirmedCash": confirmed_cash_summary(raw),
        "supplierLiabilities": supplier_liability(raw),
        "warehouseOutCount": len(warehouse_issues),
        "warehouseOutIds": [row["id"] for row in warehouse_issues],
        "warehouseOutFingerprint": warehouse_fingerprint,
        "recordedSources": recorded_sources,
        "cashReconciliation": cash_reconciliation,
        "excludedTransactions": excluded_transactions,
        "installationAudits": installation_audits,
        "bonusAudits": bonus_audits,
        "nullProjectInvoiceLinkedExpenses": [
            row for row in operations if row.get("projectId") is None and row.get("invoiceId")
        ],
        "objectSourceLinks": {
            "delivery": [{"id": d["id"], "recordedSpecialized": f"delivery_cost:{d['id']}" in recorded_sources} for d in deliveries],
            "installation": [{"id": x["id"], "recordedSpecialized": f"installation_cost:{x['id']}" in recorded_sources} for x in installations],
            "designer_bonus": None if designer_bonus is None else {"id": designer_bonus["id"], "recordedSpecialized": f"designer_bonus:{designer_bonus['id']}" in recorded_sources},
        },
    }
    h.report["states"][label] = facts
    h.save()
    try:
        ensure_exact_match(comparison)
    except OracleMismatch:
        h.report["status"] = "UNEXPLAINED_FORMULA_MISMATCH"
        h.report["data"]["failedState"] = label
        h.save()
        raise AssertionError(("API result differs from independent current-formula recompute", label, comparison["differences"]))
    except OracleSchemaError:
        h.report["status"] = "API_SCHEMA_FAILED"
        h.report["data"]["failedState"] = label
        h.save()
        raise
    return facts


def increment_evidence(before: dict, after: dict) -> dict:
    """Per-component API expense increments for FIN-04…07."""
    b = before["apiFinances"]["result"]
    a = after["apiFinances"]["result"]
    return {
        "from": before["label"], "to": after["label"],
        "breakdownDelta": breakdown_delta(b.get("expenseBreakdown") or {}, a.get("expenseBreakdown") or {}),
        "expenseDelta": money_str(dec(a["expense"]) - dec(b["expense"])),
        "profitDelta": money_str(dec(a["profit"]) - dec(b["profit"])),
        "beforeBreakdown": b.get("expenseBreakdown"),
        "afterBreakdown": a.get("expenseBreakdown"),
        "beforeExpense": str(b.get("expense")), "afterExpense": str(a.get("expense")),
    }


def warehouse_unchanged(before: dict, after: dict) -> bool:
    return before["warehouseOutFingerprint"] == after["warehouseOutFingerprint"] and before["warehouseOutIds"] == after["warehouseOutIds"]
