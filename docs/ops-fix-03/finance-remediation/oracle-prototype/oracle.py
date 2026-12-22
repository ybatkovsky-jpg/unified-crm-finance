"""FIN-R10 pure-oracle prototype (G4-FIN-REMEDIATION-PLAN.1).

Standard library only. NOT runtime code; no Prisma/server/DB/runtime imports.
Implements a small subsets of approved OWNER-01..07 and OD-01..12 invariants:
cash vs accrual, act revenue, advances/AR, WIP release, weighted-average stock,
shop-WIP transfer/consumption/return, idempotent posting, signed exact reversal,
overpayment rejection, and Asia/Vladivostok business date.

Some schema/rate details are intentionally NOT modeled here (VAT rates, overhead
allocation, multi-currency, tax/net profit). Those report fields are None /
NOT_DETERMINED, never fabricated as zero profit.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from fractions import Fraction

UTC = timezone.utc
VST = timezone(timedelta(hours=10), name="Asia/Vladivostok")
MICRO = 1_000_000


class OracleError(Exception):
    pass


class ValidationError(OracleError):
    pass


class DuplicateKeyConflict(OracleError):
    pass


class OverpaymentError(OracleError):
    pass


class PolicyError(OracleError):
    pass


class ReversalError(OracleError):
    pass


def kopecks(value) -> int:
    """Convert a RUB amount (str/int/Decimal, max 2 decimals, no float) to kopecks."""
    if isinstance(value, float) or isinstance(value, bool):
        raise ValidationError("no binary float / bool money")
    try:
        d = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValidationError("invalid money")
    if not d.is_finite():
        raise ValidationError("non-finite money")
    c = d * 100
    if c != c.to_integral_value():
        raise ValidationError("more than 2 decimal places")
    return int(c)


def amount_str(k: int) -> str:
    sign = "-" if k < 0 else ""
    k = abs(int(k))
    return f"{sign}{k // 100}.{k % 100:02d}"


def qty_micro(value) -> int:
    if isinstance(value, float) or isinstance(value, bool):
        raise ValidationError("no binary float quantity")
    try:
        d = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValidationError("invalid quantity")
    if not d.is_finite() or d < 0:
        raise ValidationError("quantity must be nonnegative finite")
    m = d * MICRO
    if m != m.to_integral_value():
        raise ValidationError("quantity max 6 decimal places")
    return int(m)


def _round_half_up_fraction(f: Fraction) -> int:
    if f >= 0:
        return (2 * f.numerator + f.denominator) // (2 * f.denominator)
    # symmetric for exact negative reversal values only; reversal normally copies integer
    return -_round_half_up_fraction(-f)


def round_kopecks(value) -> int:
    if isinstance(value, Fraction):
        return _round_half_up_fraction(value)
    if isinstance(value, float):
        raise ValidationError("float rounding forbidden")
    return int(Decimal(value).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def business_date(occurred_at: datetime) -> str:
    if not isinstance(occurred_at, datetime) or occurred_at.tzinfo is None:
        raise ValidationError("occurred_at must be timezone-aware")
    return occurred_at.astimezone(VST).date().isoformat()


def percentage(profit_kopecks: int, revenue_kopecks: int):
    if revenue_kopecks == 0:
        return None
    x = Fraction(profit_kopecks * 100, revenue_kopecks)
    return _round_half_up_fraction(x)


class WeightedAverageInventory:
    """Per-item moving weighted average, quantity micros + value micro-kopecks."""

    def __init__(self, item_id: str):
        self.item_id = item_id
        self.qty_micro = 0
        self.value_micro = 0

    @property
    def value_kopecks(self) -> int:
        return round_kopecks(Fraction(self.value_micro, MICRO))

    def receive(self, qty_m: int, unit_cost_kopecks: int) -> int:
        if qty_m <= 0 or unit_cost_kopecks < 0:
            raise ValidationError("invalid receipt")
        self.value_micro += qty_m * unit_cost_kopecks
        self.qty_micro += qty_m
        return self.value_kopecks

    def receive_value(self, qty_m: int, value_micro: int) -> None:
        if qty_m <= 0 or value_micro < 0:
            raise ValidationError("invalid value receipt")
        self.qty_micro += qty_m
        self.value_micro += value_micro

    def issue(self, qty_m: int) -> int:
        if qty_m <= 0 or qty_m > self.qty_micro:
            raise ValidationError("insufficient stock/value movement")
        if self.qty_micro == 0:
            raise ValidationError("empty stock")
        if qty_m == self.qty_micro:
            cost = round_kopecks(Fraction(self.value_micro, MICRO))
            self.qty_micro = 0
            self.value_micro = 0
            return cost
        exact = Fraction(self.value_micro * qty_m, self.qty_micro * MICRO)
        cost = round_kopecks(exact)
        max_cost = self.value_micro // MICRO
        if cost > max_cost:  # guard nonnegative pool for tiny fractional pools
            cost = max_cost
        self.qty_micro -= qty_m
        self.value_micro -= cost * MICRO
        if self.value_micro < 0:
            raise ValidationError("negative inventory value")
        return cost


@dataclass
class Event:
    event_id: str
    kind: str
    payload: dict
    effect: dict


class ProjectLedger:
    """Single-project pure diagnostic ledger (not production code)."""

    def __init__(self, project_id: str, contract_amount_kopecks: int):
        if contract_amount_kopecks <= 0:
            raise ValidationError("contract amount must be positive")
        self.project_id = project_id
        self.contract_amount = contract_amount_kopecks
        self.cash_received = 0
        self.cash_spent = 0
        self.advance_balance = 0          # unearned customer receipts (contract liability)
        self.receivable = 0               # earned unpaid (signed acts)
        self.revenue_recognized = 0
        self.wip_cost = 0                 # incurred eligible project cost not yet P&L
        self.recognized_cost = 0
        self.recognized_by_class: dict[str, int] = {}
        self.wip_by_class: dict[str, int] = {}
        self.inventory: dict[str, WeightedAverageInventory] = {}
        self.workshop: dict[str, dict] = {}  # item -> qty_micro,value_micro (asset WIP transfer)
        self.ap: dict[str, int] = {}       # invoiceId -> open payable kopecks
        self.signed_acts: dict[str, dict] = {}
        self.reversed_originals: set[str] = set()
        self.events: dict[str, Event] = {}
        self.posting_log: list[dict] = []

    # ---------- primitives ----------
    def _event(self, event_id: str, kind: str, payload: dict):
        if not isinstance(event_id, str) or not event_id:
            raise ValidationError("event_id required")
        old = self.events.get(event_id)
        if old is not None:
            if old.kind == kind and old.payload == payload:
                return old, True
            raise DuplicateKeyConflict(f"event key {event_id} reused with different payload")
        return None, False

    def _apply_effect(self, effect: dict, sign: int = 1):
        scalar_fields = ["cash_received", "cash_spent", "advance_balance", "receivable",
                         "revenue_recognized", "wip_cost", "recognized_cost"]
        proposed = {k: getattr(self, k) + sign * effect.get(k, 0) for k in scalar_fields}
        nonnegative = ("cash_received", "cash_spent", "advance_balance", "receivable", "revenue_recognized", "wip_cost", "recognized_cost")
        for k in nonnegative:
            if proposed[k] < 0:
                raise ReversalError("effect would make balance negative: " + k)
        for field in ("recognized_by_class", "wip_by_class"):
            old = getattr(self, field)
            for k, v in effect.get(field, {}).items():
                if old.get(k, 0) + sign * v < 0:
                    raise ReversalError("effect would make " + field + "." + k + " negative")
        for k in scalar_fields:
            setattr(self, k, proposed[k])
        for field in ("recognized_by_class", "wip_by_class"):
            old = getattr(self, field)
            for k, v in effect.get(field, {}).items():
                old[k] = old.get(k, 0) + sign * v
                if old[k] == 0:
                    old.pop(k, None)

    def _post(self, event_id: str, kind: str, payload: dict, effect: dict, apply: bool = True):
        old, replayed = self._event(event_id, kind, payload)
        if replayed:
            return old, True
        if apply:
            self._apply_effect(effect, 1)
        ev = Event(event_id, kind, payload, effect)
        self.events[event_id] = ev
        self.posting_log.append({"eventId": event_id, "kind": kind, "effect": effect})
        return ev, False

    # ---------- inventory / workshop WIP ----------
    def receive_inventory(self, item_id: str, qty, unit_cost_kopecks: int, event_id: str, at: datetime):
        qm = qty_micro(qty)
        payload = {"item": item_id, "qtyMicro": qm, "unitCostKopecks": int(unit_cost_kopecks), "at": at.isoformat()}
        old, replay = self._event(event_id, "inventory_receipt", payload)
        if replay:
            return self.inventory[item_id].value_kopecks
        if item_id not in self.inventory:
            self.inventory[item_id] = WeightedAverageInventory(item_id)
        val = self.inventory[item_id].receive(qm, int(unit_cost_kopecks))
        self.events[event_id] = Event(event_id, "inventory_receipt", payload, {})
        self.posting_log.append({"eventId": event_id, "kind": "inventory_receipt", "businessDate": business_date(at)})
        return val

    def issue_to_workshop(self, item_id: str, qty, event_id: str, at: datetime):
        qm = qty_micro(qty)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat()}
        old, replay = self._event(event_id, "issue_to_workshop", payload)
        if replay:
            return self.workshop.get(item_id, {}).get("lastIssueCostKopecks", 0)
        inv = self.inventory.get(item_id)
        if inv is None:
            raise ValidationError("unknown inventory item")
        cost = inv.issue(qm)
        w = self.workshop.setdefault(item_id, {"qty_micro": 0, "value_micro": 0})
        w["qty_micro"] += qm
        w["value_micro"] += cost * MICRO
        w["lastIssueCostKopecks"] = cost
        self.events[event_id] = Event(event_id, "issue_to_workshop", payload, {})
        self.posting_log.append({"eventId": event_id, "kind": "issue_to_workshop", "businessDate": business_date(at), "costKopecks": cost})
        return cost

    def _workshop_remove(self, item_id: str, qm: int) -> int:
        w = self.workshop.get(item_id)
        if not w or qm <= 0 or qm > w["qty_micro"]:
            raise ValidationError("insufficient workshop WIP quantity")
        if qm == w["qty_micro"]:
            cost = round_kopecks(Fraction(w["value_micro"], MICRO))
            w["qty_micro"] = 0
            w["value_micro"] = 0
            self.workshop.pop(item_id, None)
            return cost
        cost = round_kopecks(Fraction(w["value_micro"] * qm, w["qty_micro"] * MICRO))
        w["qty_micro"] -= qm
        w["value_micro"] -= cost * MICRO
        if w["value_micro"] < 0:
            raise ValidationError("negative workshop WIP value")
        return cost

    def consume_workshop_material(self, item_id: str, qty, event_id: str, at: datetime, cost_class="materials"):
        qm = qty_micro(qty)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "class": cost_class}
        if self.events.get(event_id) is not None:
            old, replay = self._event(event_id, "material_consumption", payload)
            if replay:
                return old.effect.get("wip_by_class", {}).get(cost_class, 0) + old.effect.get("recognized_by_class", {}).get(cost_class, 0)
        cost = self._workshop_remove(item_id, qm)
        effect = self._cost_effect(cost, cost_class)
        ev, _ = self._post(event_id, "material_consumption", payload, effect)
        self.posting_log.append({"eventId": event_id, "kind": "material_consumption", "businessDate": business_date(at), "costKopecks": cost})
        return cost

    def return_workshop_to_stock(self, item_id: str, qty, event_id: str, at: datetime):
        qm = qty_micro(qty)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat()}
        old, replay = self._event(event_id, "wip_return_to_stock", payload)
        if replay:
            return self.inventory[item_id].value_kopecks
        cost = self._workshop_remove(item_id, qm)
        if item_id not in self.inventory:
            self.inventory[item_id] = WeightedAverageInventory(item_id)
        self.inventory[item_id].receive_value(qm, cost * MICRO)
        self.events[event_id] = Event(event_id, "wip_return_to_stock", payload, {})
        self.posting_log.append({"eventId": event_id, "kind": "wip_return_to_stock", "businessDate": business_date(at), "costKopecks": cost})
        return self.inventory[item_id].value_kopecks

    def scrap_workshop_material(self, item_id: str, qty, event_id: str, at: datetime, reason: str, approved_by: str):
        if not reason.strip() or not approved_by:
            raise ValidationError("scrap requires reason and approver")
        qm = qty_micro(qty)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "reason": reason, "approvedBy": approved_by}
        cost = self._workshop_remove(item_id, qm)
        effect = self._cost_effect(cost, "scrap")
        self._post(event_id, "scrap", payload, effect)
        self.posting_log.append({"eventId": event_id, "kind": "scrap", "businessDate": business_date(at), "costKopecks": cost, "reason": reason})
        return cost

    def _cost_effect(self, amount_kopecks: int, cost_class: str) -> dict:
        if amount_kopecks < 0:
            raise ValidationError("negative cost")
        if self.revenue_recognized > 0:  # management prototype: after first signed act post period cost
            return {"recognized_cost": amount_kopecks, "recognized_by_class": {cost_class: amount_kopecks}}
        return {"wip_cost": amount_kopecks, "wip_by_class": {cost_class: amount_kopecks}}

    # ---------- revenue / cash ----------
    def receive_customer_cash(self, amount_kopecks: int, event_id: str, at: datetime):
        if amount_kopecks <= 0:
            raise ValidationError("cash must be positive")
        payload = {"amount": amount_kopecks, "at": at.isoformat(), "businessDate": business_date(at)}
        old, replay = self._event(event_id, "customer_receipt", payload)
        if replay:
            return
        if self.cash_received + amount_kopecks > self.contract_amount:
            raise OverpaymentError("customer overpayment exceeds contract; credit policy document required")
        applied = min(amount_kopecks, self.receivable)
        excess = amount_kopecks - applied
        effect = {"cash_received": amount_kopecks, "receivable": -applied, "advance_balance": excess}
        self._post(event_id, "customer_receipt", payload, effect)
        self.posting_log.append({"eventId": event_id, "kind": "customer_receipt", "businessDate": business_date(at), "amount": amount_kopecks})

    def recognize_acceptance_act(self, act_id: str, amount_kopecks: int, signed_at: datetime, event_id: str | None = None):
        if amount_kopecks <= 0:
            raise ValidationError("act amount must be positive")
        event_id = event_id or ("acceptance_act:" + act_id)
        payload = {"actId": act_id, "amount": amount_kopecks, "signedAt": signed_at.isoformat()}
        old, replay = self._event(event_id, "acceptance_act", payload)
        if replay:
            return
        if act_id in self.signed_acts:
            raise DuplicateKeyConflict("acceptance act already recognized")
        if self.revenue_recognized + amount_kopecks > self.contract_amount:
            raise PolicyError("multiple acts may not exceed contract amount")
        applied_adv = min(self.advance_balance, amount_kopecks)
        new_receivable = amount_kopecks - applied_adv
        # release all eligible WIP on signed act (single-act minimal; multiple acts sum capped)
        wip_release = self.wip_cost
        release_by_class = dict(self.wip_by_class)
        effect = {
            "revenue_recognized": amount_kopecks, "advance_balance": -applied_adv,
            "receivable": new_receivable,
        }
        if wip_release:
            effect["wip_cost"] = -wip_release
            effect["recognized_cost"] = wip_release
            effect["wip_by_class"] = {k: -v for k, v in release_by_class.items()}
            effect["recognized_by_class"] = dict(release_by_class)
        ev, _ = self._post(event_id, "acceptance_act", payload, effect)
        self.signed_acts[act_id] = {"amount": amount_kopecks, "signedAt": signed_at.isoformat(), "businessDate": business_date(signed_at), "eventId": event_id}
        self.posting_log.append({"eventId": event_id, "kind": "acceptance_act", "businessDate": business_date(signed_at), "amount": amount_kopecks, "wipReleased": wip_release})
        return ev

    def incur_performed_work_cost(self, kind: str, amount_kopecks: int, event_id: str, at: datetime, claim_id: str | None = None):
        allowed = {"delivery", "installation", "direct_labor", "claim_work", "designer_bonus", "warranty_work"}
        if kind not in allowed:
            raise ValidationError("unknown cost kind")
        if amount_kopecks <= 0:
            raise ValidationError("cost amount must be positive")
        payload = {"kind": kind, "amount": amount_kopecks, "at": at.isoformat(), "claimId": claim_id}
        old, replay = self._event(event_id, "performed_work_cost", payload)
        if replay:
            return
        if kind == "designer_bonus":
            if not self.signed_acts:
                raise PolicyError("designer bonus is not earned before signed acceptance act")
            if self.receivable != 0 or self.advance_balance != 0 or self.cash_received < self.contract_amount:
                raise PolicyError("designer bonus is earned only after signed act and full client payment")
        cost_class = kind
        effect = self._cost_effect(amount_kopecks, cost_class)
        if claim_id:
            payload["claimId"] = claim_id
        self._post(event_id, "performed_work_cost", payload, effect)
        self.posting_log.append({"eventId": event_id, "kind": "performed_work_cost", "costClass": cost_class, "businessDate": business_date(at), "amount": amount_kopecks, "claimId": claim_id})

    # ---------- supplier AP / cash ----------
    def register_supplier_invoice(self, invoice_id: str, total_kopecks: int):
        if total_kopecks <= 0 or invoice_id in self.ap:
            raise ValidationError("invalid/duplicate supplier invoice")
        self.ap[invoice_id] = total_kopecks

    def pay_supplier(self, invoice_id: str, amount_kopecks: int, event_id: str, at: datetime):
        if amount_kopecks <= 0:
            raise ValidationError("payment must be positive")
        payload = {"invoiceId": invoice_id, "amount": amount_kopecks, "at": at.isoformat()}
        old, replay = self._event(event_id, "supplier_payment", payload)
        if replay:
            return
        if invoice_id not in self.ap:
            raise ValidationError("unknown invoice")
        if amount_kopecks > self.ap[invoice_id]:
            raise OverpaymentError("supplier overpayment rejected")
        effect = {"cash_spent": amount_kopecks}
        self._post(event_id, "supplier_payment", payload, effect)
        self.ap[invoice_id] -= amount_kopecks
        self.posting_log.append({"eventId": event_id, "kind": "supplier_payment", "businessDate": business_date(at), "amount": amount_kopecks})

    def pay_performed_work_cash(self, amount_kopecks: int, event_id: str, at: datetime):
        """Manual/worker payment registration: cash only; never a second cost."""
        if amount_kopecks <= 0:
            raise ValidationError("payment must be positive")
        payload = {"amount": amount_kopecks, "at": at.isoformat()}
        old, replay = self._event(event_id, "performed_work_cash_payout", payload)
        if replay:
            return
        self._post(event_id, "performed_work_cash_payout", payload, {"cash_spent": amount_kopecks})
        self.posting_log.append({"eventId": event_id, "kind": "performed_work_cash_payout", "businessDate": business_date(at), "amount": amount_kopecks})

    # ---------- reversal (signed exact inverse once) ----------
    def reverse_event(self, original_event_id: str, reversal_event_id: str, at: datetime, reason: str, approved_by: str):
        if not reason.strip() or not approved_by:
            raise ReversalError("reversal requires reason and approval")
        if original_event_id not in self.events:
            raise ReversalError("original event not found")
        if original_event_id in self.reversed_originals:
            raise ReversalError("original already reversed")
        if reversal_event_id in self.events:
            raise DuplicateKeyConflict("reversal event already exists")
        original = self.events[original_event_id]
        if original.kind not in {"acceptance_act", "performed_work_cost", "material_consumption", "scrap"}:
            raise ReversalError("reversal of this event kind is not modeled in prototype")
        payload = {"original": original_event_id, "at": at.isoformat(), "reason": reason, "approvedBy": approved_by}
        self._apply_effect(original.effect, -1)  # exact negative; original remains posted
        self.events[reversal_event_id] = Event(reversal_event_id, "reversal", payload, {k: -v for k, v in original.effect.items() if isinstance(v, int)})
        self.reversed_originals.add(original_event_id)
        if original.kind == "acceptance_act":
            # Remove the act from active map; reversal itself already restored revenue/advance/AR/WIP
            self.signed_acts.pop(next((k for k, v in self.signed_acts.items() if v.get("eventId") == original_event_id), None), None)
        self.posting_log.append({"eventId": reversal_event_id, "kind": "reversal", "originalEventId": original_event_id, "businessDate": business_date(at), "reason": reason, "approvedBy": approved_by})
        return reversal_event_id

    # ---------- projection (read-only) ----------
    def snapshot(self) -> dict:
        gross = self.revenue_recognized - self.recognized_cost
        return {
            "revenueRecognizedKopecks": self.revenue_recognized,
            "recognizedDirectCostKopecks": self.recognized_cost,
            "grossProfitKopecks": gross,
            "grossMarginPercent": percentage(gross, self.revenue_recognized),
            "operatingProfitKopecks": None,
            "netProfitKopecks": None,
            "profitStatus": "gross_profit_only; operating/net not determined without overhead/tax data",
            "recognizedCostByClass": dict(self.recognized_by_class),
            "wipCostKopecks": self.wip_cost,
            "wipByClass": dict(self.wip_by_class),
            "cash": {"receivedKopecks": self.cash_received, "spentKopecks": self.cash_spent,
                     "cashResultKopecks": self.cash_received - self.cash_spent},
            "earnedReceivableKopecks": self.receivable,
            "customerAdvancesKopecks": self.advance_balance,
            "contractAmountKopecks": self.contract_amount,
            "supplierPayables": {k: v for k, v in self.ap.items() if v > 0},
            "inventoryValueKopecks": sum(v.value_kopecks for v in self.inventory.values()),
            "workshopWipValueKopecks": sum(round_kopecks(Fraction(w["value_micro"], MICRO)) for w in self.workshop.values()),
            "inventory": {k: {"qtyMicro": v.qty_micro, "valueKopecks": v.value_kopecks} for k, v in self.inventory.items()},
            "taxes": None,
            "currency": "RUB",
            "snapshotIsProjection": True,
        }
