"""Independent Decimal/kopeck and quantity oracle for G4-01A.

No runtime finance/warehouse helper is imported. Policy-blocked measures
(accrued profit/margin, inventory valuation) are intentionally not computed
as PASS in G4-01A.
"""
from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP

ZERO = Decimal("0.00")
HUNDRED = Decimal("100")


def dec(value) -> Decimal:
    if value is None:
        return ZERO
    return Decimal(str(value))


def cents(value) -> int:
    return int((dec(value) * HUNDRED).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def money(value) -> Decimal:
    return (dec(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def cash_balances(*, contract_amount, income_amounts, expense_amounts) -> dict[str, Decimal]:
    """Confirmed-cash, contract debt and supplier-payment arithmetic only."""
    contract = money(contract_amount)
    received = money(sum((money(v) for v in income_amounts), ZERO))
    spent = money(sum((money(v) for v in expense_amounts), ZERO))
    return {
        "contractAmount": contract,
        "received": received,
        "spent": spent,
        "receivable": max(ZERO, contract - received),
        "overpayment": max(ZERO, received - contract),
        "cashResult": received - spent,
    }


def supplier_payable(invoice_total, confirmed_paid_amounts) -> Decimal:
    total = money(invoice_total)
    paid = money(sum((money(v) for v in confirmed_paid_amounts), ZERO))
    return max(ZERO, total - paid)


def stock_expected(*, opening_qty, movement_rows, active_reservations):
    """Reconstruct quantity/reserved/available from raw movement/reservation rows.

    movement_rows: iterable of (type, quantity). Types: in, out, reserve, release.
    active_reservations: iterable of remaining quantities for the item.
    """
    qty = dec(opening_qty)
    reserved = ZERO
    for kind, raw_qty in movement_rows:
        q = dec(raw_qty)
        if kind == "in":
            qty += q
        elif kind == "out":
            qty -= q
        elif kind == "reserve":
            reserved += q
        elif kind == "release":
            reserved -= q
        else:
            raise ValueError("unknown warehouse movement: " + str(kind))
    reservation_sum = sum((dec(v) for v in active_reservations), ZERO)
    return {
        "quantity": qty,
        "reservedQty": reserved,
        "availableQty": qty - reserved,
        "reservationRemaining": reservation_sum,
    }


def assert_stock_identity(result: dict) -> None:
    assert result["quantity"] >= ZERO and result["reservedQty"] >= ZERO and result["availableQty"] >= ZERO
    assert result["availableQty"] == result["quantity"] - result["reservedQty"]
    assert result["reservedQty"] == result["reservationRemaining"]


def payment_schedule_700_300(contract_amount) -> dict[str, Decimal]:
    """Current accepted default: integer-kopeck 70/30 with final as remainder."""
    contract_kopecks = cents(contract_amount)
    prepay_kopecks = int((Decimal(contract_kopecks) * Decimal(7) / Decimal(10)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return {
        "prepayment": Decimal(prepay_kopecks) / HUNDRED,
        "final": Decimal(contract_kopecks - prepay_kopecks) / HUNDRED,
    }
