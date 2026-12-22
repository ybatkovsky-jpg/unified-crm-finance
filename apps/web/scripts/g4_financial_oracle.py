"""Independent diagnostics oracle for G4-01B.1 (FIN-01…08).

Pure Python/Decimal. It reconstructs the documented current source formula from
captured raw facts; it does not import runtime finance helpers and does not
declare any policy-correct or economically approved profit.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

ZERO = Decimal("0")
HUNDRED = Decimal("100")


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

    expense = ledger + invoice_fallback + delivery_fallback + installation_fallback + designer_bonus + warehouse_materials
    profit = income - expense
    from decimal import Decimal as D

    def rub(kopecks):
        return D(kopecks) / HUNDRED

    return {
        "income": rub(income), "expense": rub(expense), "profit": rub(profit),
        "margin": _percent(profit, income),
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
        "expenseBreakdown": {k: money_str(v) for k, v in result["expenseBreakdown"].items()},
        "warehouseIssues": result["warehouseIssues"], "kopeckInputs": result["kopeckInputs"],
    }
    return out


def compare_api_result(api_result: dict, computed: dict) -> dict:
    """Return exact field comparisons between GET finances result and oracle."""
    differences = []
    for field in ("income", "expense", "profit"):
        got = money(api_result.get(field))
        expected = money(computed[field])
        if got != expected:
            differences.append({"field": field, "api": str(got), "oracle": str(expected)})
    if int(api_result.get("margin") if api_result.get("margin") is not None else 0) != int(computed["margin"]):
        differences.append({"field": "margin", "api": api_result.get("margin"), "oracle": computed["margin"]})
    api_b = api_result.get("expenseBreakdown") or {}
    for field in ("ledger", "invoiceFallback", "delivery", "installation", "designerBonus", "warehouseMaterials"):
        got = money(api_b.get(field))
        expected = money(computed["expenseBreakdown"][field])
        if got != expected:
            differences.append({"field": "expenseBreakdown." + field, "api": str(got), "oracle": str(expected)})
    return {"exactMatch": not differences, "differences": differences}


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
