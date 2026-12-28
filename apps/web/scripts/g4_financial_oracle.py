"""Independent diagnostics oracle for G4-01B.1 (FIN-01…08).

Pure Python/Decimal. It reconstructs the documented current source formula from
captured raw facts; it does not import runtime finance helpers and does not
declare any policy-correct or economically approved profit.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from math import isfinite

ZERO = Decimal("0")
HUNDRED = Decimal("100")


class OracleSchemaError(ValueError):
    """Required API numeric field is absent, null, non-numeric or non-finite."""


class OracleMismatch(ValueError):
    """Independent recomputation differs from the API result."""


def dec(value) -> Decimal:
    if value is None:
        return ZERO
    return Decimal(str(value))


def money(value) -> Decimal:
    return dec(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def cents(value) -> int:
    return int((dec(value) * HUNDRED).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def money_str(value) -> str:
    return format(money(value), ".2f")


def _required_money(value, field: str) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise OracleSchemaError(field + " must be a non-null finite number")
    if isinstance(value, float) and not isfinite(value):
        raise OracleSchemaError(field + " must be a finite number")
    if isinstance(value, Decimal) and not value.is_finite():
        raise OracleSchemaError(field + " must be a finite Decimal")
    return money(value)


def _in_period(value, period) -> bool:
    if value is None:
        return False
    if period is None:
        return True
    start, end = period
    return start <= value <= end


def _quantity_cost_kopecks(unit_cost_kopecks: int, quantity) -> int:
    # Mirrors quantityCost: positive unit kopecks times decimal quantity, rounded half up.
    return int((Decimal(unit_cost_kopecks) * dec(quantity)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _percent(profit_kopecks: int, income_kopecks: int) -> int:
    # Source uses integer ratio rounding; all diagnostic states have positive income.
    if income_kopecks <= 0:
        return 0
    return int((Decimal(profit_kopecks) * HUNDRED / Decimal(income_kopecks)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def current_formula(raw: dict, period=None) -> dict:
    """Recompute current projectResult from raw confirmed facts (source mirror).

    raw operations must already be confirmed/not-deleted income|expense rows as
    selected by getOrderFinances; raw invoices include all project invoices.
    Amounts are converted to integer kopecks for exact arithmetic.
    """
    operations = raw["operations"]
    invoices = raw["invoices"]
    issues = sorted(raw["warehouse_issues"], key=lambda row: (row["createdAt"], row["id"]))
    deliveries = raw["deliveries"]
    installations = raw["installations"]
    bonus = raw.get("designer_bonus")

    def kop(value):
        return cents(value)

    income = sum((kop(row["amount"]) for row in operations if row["type"] == "income" and _in_period(row["date"], period)), 0)
    ledger = sum((kop(row["amount"]) for row in operations if row["type"] == "expense" and _in_period(row["date"], period)), 0)
    expenses = [row for row in operations if row["type"] == "expense"]
    linked_invoice_ids = {row["invoiceId"] for row in expenses if row.get("invoiceId")}
    # JavaScript Set key for source:null is "manual:null"; only specialized keys matter here.
    recorded_sources = {
        f"{row['source']}:{'null' if row.get('externalId') is None else row['externalId']}"
        for row in expenses
    }

    invoice_fallback = sum(
        (kop(inv["totalAmount"]) for inv in invoices
         if inv["status"] != "cancelled" and inv.get("paidAt") and _in_period(inv["paidAt"], period)
         and inv["id"] not in linked_invoice_ids),
        0,
    )
    delivery_fallback = sum(
        (kop(item.get("cost")) for item in deliveries
         if item["status"] == "delivered" and _in_period(item.get("actualDate"), period)
         and f"delivery_cost:{item['id']}" not in recorded_sources),
        0,
    )
    installation_fallback = sum(
        (kop(item.get("cost")) for item in installations
         if item["status"] == "completed" and _in_period(item.get("actualEndDate"), period)
         and f"installation_cost:{item['id']}" not in recorded_sources),
        0,
    )
    designer_bonus = (
        kop(bonus.get("amount"))
        if bonus and bonus["status"] == "paid" and _in_period(bonus.get("paidAt"), period)
        and f"designer_bonus:{bonus['id']}" not in recorded_sources
        else 0
    )

    invoiced_quantity: dict[str, Decimal] = {}
    for inv in invoices:
        if inv["status"] == "cancelled":
            continue
        for line in inv.get("InvoiceItem", []):
            bom_id = line.get("bomItemId")
            q = dec(line.get("quantity"))
            if bom_id and q > 0:
                invoiced_quantity[bom_id] = invoiced_quantity.get(bom_id, ZERO) + q

    warehouse_materials = 0
    warehouse_lines = []
    for issue in issues:
        bom_id = issue.get("bomItemId")
        qty = dec(issue["quantity"])
        remaining = invoiced_quantity.get(bom_id, ZERO) if bom_id else ZERO
        covered = min(qty, remaining)
        if bom_id and covered > 0:
            invoiced_quantity[bom_id] = remaining - covered
        residual = qty - covered
        if residual <= 0 or not _in_period(issue.get("createdAt"), period):
            continue
        stored = issue.get("unitCost")
        bom_price = issue.get("bomPrice")
        unit = kop(stored if stored is not None else (bom_price if bom_price is not None else 0))
        amount = _quantity_cost_kopecks(unit, residual) if unit > 0 else 0
        warehouse_materials += amount
        warehouse_lines.append({
            "id": issue["id"], "bomItemId": bom_id, "quantity": str(residual),
            "unitCost": money_str(Decimal(unit) / HUNDRED) if unit > 0 else None,
            "amount": money_str(Decimal(amount) / HUNDRED),
        })

    operation_count = sum(1 for row in operations if _in_period(row["date"], period))
    expense = ledger + invoice_fallback + delivery_fallback + installation_fallback + designer_bonus + warehouse_materials
    profit = income - expense
    from decimal import Decimal as D

    def rub(kopecks):
        return D(kopecks) / HUNDRED

    return {
        "income": rub(income), "expense": rub(expense), "profit": rub(profit),
        "margin": _percent(profit, income), "transactionCount": operation_count,
        "expenseBreakdown": {
            "ledger": rub(ledger), "invoiceFallback": rub(invoice_fallback),
            "delivery": rub(delivery_fallback), "installation": rub(installation_fallback),
            "designerBonus": rub(designer_bonus), "warehouseMaterials": rub(warehouse_materials),
        },
        "warehouseIssues": warehouse_lines,
        "kopeckInputs": {
            "income": income, "ledger": ledger, "invoiceFallback": invoice_fallback,
            "delivery": delivery_fallback, "installation": installation_fallback,
            "designerBonus": designer_bonus, "warehouseMaterials": warehouse_materials,
            "expense": expense, "profit": profit,
        },
    }


def serialized_formula(result: dict) -> dict:
    out = {
        "income": money_str(result["income"]), "expense": money_str(result["expense"]),
        "profit": money_str(result["profit"]), "margin": result["margin"],
        "transactionCount": result["transactionCount"],
        "expenseBreakdown": {k: money_str(v) for k, v in result["expenseBreakdown"].items()},
        "warehouseIssues": result["warehouseIssues"], "kopeckInputs": result["kopeckInputs"],
    }
    return out


def compare_api_result(api_result: dict, computed: dict) -> dict:
    """Strictly compare GET finances result with independent current-formula oracle.

    Missing/null/non-numeric/non-finite required fields raise OracleSchemaError;
    they can never masquerade as zero. A real numeric difference is returned
    for the caller to stop with UNEXPLAINED_FORMULA_MISMATCH.
    """
    if not isinstance(api_result, dict):
        raise OracleSchemaError("result must be an object")
    differences = []
    for field in ("income", "expense", "profit"):
        if field not in api_result:
            raise OracleSchemaError("missing required result." + field)
        got = _required_money(api_result[field], "result." + field)
        expected = money(computed[field])
        if got != expected:
            differences.append({"field": field, "api": str(got), "oracle": str(expected)})
    if "margin" not in api_result:
        raise OracleSchemaError("missing required result.margin")
    if isinstance(api_result["margin"], bool) or not isinstance(api_result["margin"], (int, float, Decimal)):
        raise OracleSchemaError("result.margin must be numeric")
    if isinstance(api_result["margin"], float) and not isfinite(api_result["margin"]):
        raise OracleSchemaError("result.margin must be finite")
    if int(api_result["margin"]) != int(computed["margin"]):
        differences.append({"field": "margin", "api": api_result["margin"], "oracle": computed["margin"]})
    api_b = api_result.get("expenseBreakdown")
    if not isinstance(api_b, dict):
        raise OracleSchemaError("missing required result.expenseBreakdown object")
    for field in ("ledger", "invoiceFallback", "delivery", "installation", "designerBonus", "warehouseMaterials"):
        if field not in api_b:
            raise OracleSchemaError("missing required result.expenseBreakdown." + field)
        got = _required_money(api_b[field], "result.expenseBreakdown." + field)
        expected = money(computed["expenseBreakdown"][field])
        if got != expected:
            differences.append({"field": "expenseBreakdown." + field, "api": str(got), "oracle": str(expected)})
    if "transactionCount" not in api_result:
        raise OracleSchemaError("missing required result.transactionCount")
    tc = api_result["transactionCount"]
    if isinstance(tc, bool) or not isinstance(tc, (int, float, Decimal)) or int(tc) != tc:
        raise OracleSchemaError("result.transactionCount must be an integer number")
    if int(tc) != int(computed["transactionCount"]):
        differences.append({"field": "transactionCount", "api": tc, "oracle": computed["transactionCount"]})
    api_wi = api_result.get("warehouseIssues")
    if not isinstance(api_wi, list):
        raise OracleSchemaError("missing required result.warehouseIssues list")
    oracle_wi = computed.get("warehouseIssues", [])
    if len(api_wi) != len(oracle_wi):
        differences.append({"field": "warehouseIssues.length", "api": len(api_wi), "oracle": len(oracle_wi)})
    else:
        api_by_id = {item.get("id"): item for item in api_wi if isinstance(item, dict)}
        if len(api_by_id) != len(api_wi):
            raise OracleSchemaError("warehouseIssues entries must be objects with distinct ids")
        for expected in oracle_wi:
            got = api_by_id.get(expected["id"])
            if got is None:
                differences.append({"field": "warehouseIssues.id", "api": None, "oracle": expected["id"]})
                continue
            for field in ("quantity", "unitCost", "amount"):
                if field not in got:
                    raise OracleSchemaError("missing warehouseIssues." + field)
            if money(got["quantity"]) != money(expected["quantity"]):
                differences.append({"field": "warehouseIssues[" + expected["id"] + "].quantity", "api": str(got["quantity"]), "oracle": expected["quantity"]})
            got_unit = None if got["unitCost"] is None else _required_money(got["unitCost"], "warehouseIssues.unitCost")
            oracle_unit = None if expected["unitCost"] is None else money(expected["unitCost"])
            if got_unit != oracle_unit:
                differences.append({"field": "warehouseIssues[" + expected["id"] + "].unitCost", "api": str(got["unitCost"]), "oracle": expected["unitCost"]})
            got_amount = _required_money(got["amount"], "warehouseIssues.amount")
            if got_amount != money(expected["amount"]):
                differences.append({"field": "warehouseIssues[" + expected["id"] + "].amount", "api": str(got_amount), "oracle": expected["amount"]})
    return {"exactMatch": not differences, "differences": differences}


def ensure_exact_match(comparison: dict) -> None:
    if not comparison.get("exactMatch"):
        raise OracleMismatch(json_dump(comparison.get("differences", [])))


def json_dump(value) -> str:
    import json
    return json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)


def classify_hypothesis(confirmed: bool) -> str:
    """A prediction is not an execution gate: refutation is diagnostic result."""
    return "HYPOTHESIS_CONFIRMED" if confirmed else "HYPOTHESIS_REFUTED"


def reconcile_cash_fields(api: dict, raw: dict) -> dict:
    """Independently reconcile received/spent/cashResult/receivable/overpayment/payable."""
    operations = raw["operations"]
    income = sum((money(row["amount"]) for row in operations if row["type"] == "income"), ZERO)
    spent = sum((money(row["amount"]) for row in operations if row["type"] == "expense"), ZERO)
    contract = _required_money(api.get("contractAmount"), "api.contractAmount")
    outstanding = ZERO
    for inv in raw["invoices"]:
        if inv["status"] == "cancelled":
            continue
        paid = sum((money(row["amount"]) for row in operations
                    if row["type"] == "expense" and row.get("invoiceId") == inv["id"]), ZERO)
        outstanding += max(ZERO, money(inv["totalAmount"]) - paid)
    expected = {
        "received": money_str(income), "spent": money_str(spent),
        "cashResult": money_str(income - spent), "payable": money_str(outstanding),
        "receivable": money_str(max(ZERO, contract - income)),
        "overpayment": money_str(max(ZERO, income - contract)),
    }
    differences = []
    for field, expected_value in expected.items():
        if field not in api:
            raise OracleSchemaError("missing required api." + field)
        got = _required_money(api[field], "api." + field)
        if got != money(expected_value):
            differences.append({"field": field, "api": str(got), "oracle": expected_value})
    return {"exactMatch": not differences, "expected": expected, "differences": differences}


def breakdown_delta(before: dict, after: dict) -> dict:
    """Per-component increments (rubles as strings), not only total."""
    fields = ("ledger", "invoiceFallback", "delivery", "installation", "designerBonus", "warehouseMaterials")
    return {field: money_str(money(after.get(field)) - money(before.get(field))) for field in fields}


def confirmed_cash_summary(raw: dict) -> dict:
    ops = raw["operations"]
    income_rows = [row for row in ops if row["type"] == "income"]
    expense_rows = [row for row in ops if row["type"] == "expense"]
    by_source: dict[str, str] = {}
    for row in expense_rows:
        key = str(row["source"])
        by_source[key] = money_str(money(by_source.get(key, 0)) + money(row["amount"]))
    return {
        "incomeCount": len(income_rows), "incomeSum": money_str(sum((money(row["amount"]) for row in income_rows), ZERO)),
        "expenseCount": len(expense_rows), "expenseSum": money_str(sum((money(row["amount"]) for row in expense_rows), ZERO)),
        "expenseBySource": by_source,
        "incomeIds": [row["id"] for row in income_rows],
        "expenseIds": [row["id"] for row in expense_rows],
    }


def supplier_liability(raw: dict) -> list[dict]:
    rows = []
    for inv in raw["invoices"]:
        paid = sum((money(row["amount"]) for row in raw["operations"]
                    if row["type"] == "expense" and row.get("invoiceId") == inv["id"]), ZERO)
        total = money(inv["totalAmount"])
        rows.append({
            "invoiceId": inv["id"], "status": inv["status"], "totalAmount": money_str(total),
            "confirmedPaid": money_str(paid), "outstanding": money_str(max(ZERO, total - paid)),
            "paidAt": inv.get("paidAt"),
        })
    return rows
