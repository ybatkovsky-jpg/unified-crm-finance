"""FIN-R10 v2 pure-oracle prototype after G4-FIN-REMEDIATION-PLAN.2 review.

Standard library only. NOT runtime code; no Prisma/server/DB/runtime imports.
Every successful mutation is recorded as a full additive effect in the journal;
snapshot() is derived only from those effects. replay_from_journal() must rebuild
an equal projection. Money inputs are integer kopecks (strict type checks; no
float/bool/NaN/Infinity/coercion). Quantities are integer micro-units.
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
    """Convert a RUB amount (str/int/Decimal, max 2 decimals, no float/bool/NaN/inf) to kopecks."""
    if isinstance(value, (float, bool)):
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


def _strict_kopecks(value, name="amount", *, allow_zero=False) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValidationError(name + " must be integer kopecks (no float/bool/Decimal truncation)")
    if value < 0 or (value == 0 and not allow_zero):
        raise ValidationError(name + " must be positive integer kopecks")
    return value


def amount_str(k: int) -> str:
    sign = "-" if k < 0 else ""
    k = abs(int(k))
    return f"{sign}{k // 100}.{k % 100:02d}"


def qty_micro(value) -> int:
    if isinstance(value, (float, bool)):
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
    return -_round_half_up_fraction(-f)  # symmetric only for negative display; reversals copy exact int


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
    return _round_half_up_fraction(Fraction(profit_kopecks * 100, revenue_kopecks))


def allocate_rounding(total_kopecks: int, weights: list[int]) -> list[int]:
    """OD-11/SD-COR-09: allocate a whole-kopeck document total across lines.

    Each non-last line is rounded half-up from exact proportional value; the last
    line takes the exact residual so the sum always equals total_kopecks.
    """
    if isinstance(total_kopecks, bool) or not isinstance(total_kopecks, int) or total_kopecks < 0:
        raise ValidationError("total must be nonnegative integer kopecks")
    if not weights or any(isinstance(w, bool) or not isinstance(w, int) or w < 0 for w in weights):
        raise ValidationError("weights must be nonnegative integer list")
    total_weight = sum(weights)
    if total_weight <= 0:
        raise ValidationError("sum of weights must be positive")
    out: list[int] = []
    allocated = 0
    for i, weight in enumerate(weights):
        if i == len(weights) - 1:
            amount = total_kopecks - allocated
        else:
            amount = round_kopecks(Fraction(total_kopecks * weight, total_weight))
            remaining = total_kopecks - allocated
            if amount > remaining:
                amount = remaining
        out.append(amount)
        allocated += amount
    if allocated != total_kopecks:
        raise ValidationError("rounding allocation failed to conserve total")
    return out


def _negate(effect: dict) -> dict:
    out = {}
    for k, v in effect.items():
        if isinstance(v, dict):
            out[k] = {kk: -vv for kk, vv in v.items()}
        else:
            out[k] = -v
    return out


def _merge(*effects: dict) -> dict:
    out: dict = {}
    for effect in effects:
        for k, v in effect.items():
            if isinstance(v, dict):
                dest = out.setdefault(k, {})
                for kk, vv in v.items():
                    dest[kk] = dest.get(kk, 0) + vv
            else:
                out[k] = out.get(k, 0) + v
    return out


class WeightedAverageInventory:
    """Pure moving weighted-average inventory (stdlib unit model).

    Primary document receipts must have integer total kopecks; per-unit cost is
    retained at high precision via value_micro/quantity. The ledger mirrors this
    logic using journal effects. Full depletion takes the exact remaining value.
    """

    def __init__(self, item_id: str):
        self.item_id = item_id
        self.qty_micro = 0
        self.value_micro = 0  # micro-kopecks; always multiple of 1_000_000 at posted boundaries

    @property
    def value_kopecks(self) -> int:
        return round_kopecks(Fraction(self.value_micro, MICRO))

    def receive(self, qty_m: int, unit_cost_kopecks: int) -> int:
        if isinstance(qty_m, bool) or not isinstance(qty_m, int) or qty_m <= 0:
            raise ValidationError("invalid receipt quantity")
        if isinstance(unit_cost_kopecks, bool) or not isinstance(unit_cost_kopecks, int) or unit_cost_kopecks < 0:
            raise ValidationError("invalid unit cost kopecks")
        total_micro = qty_m * unit_cost_kopecks
        if total_micro % MICRO != 0:
            raise ValidationError("primary document total must be whole kopecks; use receive_document")
        self.value_micro += total_micro
        self.qty_micro += qty_m
        return self.value_kopecks

    def receive_document(self, qty_m: int, total_kopecks: int) -> int:
        if isinstance(qty_m, bool) or not isinstance(qty_m, int) or qty_m <= 0:
            raise ValidationError("invalid receipt quantity")
        _strict_kopecks(total_kopecks, "document total", allow_zero=True)
        self.qty_micro += qty_m
        self.value_micro += total_kopecks * MICRO
        return self.value_kopecks

    def issue(self, qty_m: int) -> int:
        if isinstance(qty_m, bool) or not isinstance(qty_m, int) or qty_m <= 0 or qty_m > self.qty_micro:
            raise ValidationError("insufficient stock/value movement")
        if self.qty_micro == 0:
            raise ValidationError("empty stock")
        if qty_m == self.qty_micro:
            cost = round_kopecks(Fraction(self.value_micro, MICRO))
            self.qty_micro = 0
            self.value_micro = 0
            return cost
        cost = round_kopecks(Fraction(self.value_micro * qty_m, self.qty_micro * MICRO))
        max_cost = self.value_micro // MICRO
        if cost > max_cost:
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
    result: object = None


class ProjectLedger:
    """Single-project pure diagnostic ledger; all state changes are journal effects."""

    SCALARS = ("cash_received", "cash_spent", "advance_balance", "receivable",
               "revenue_recognized", "wip_cost", "recognized_cost", "material_suspense_value",
               "accrued_liability", "contractor_prepayment", "contractor_receivable",
               "opening_receivable", "opening_balance_equity",
               "opening_customer_advance", "opening_advance_remaining", "opening_advance_applied",
               "period_advances_received", "new_advances_applied", "opening_receivable_collected",
               "customer_refunds_total")
    MAPS = ("recognized_by_key", "wip_by_key", "inventory_qty", "inventory_value",
            "workshop_qty", "workshop_value", "ap", "act_revenue", "act_cost",
            "act_open_receivable", "act_cash_collected", "act_advance_applied",
            "material_suspense_by_item", "material_suspense_qty", "liability_by_event")

    def __init__(self, project_id: str, contract_amount_kopecks: int):
        _strict_kopecks(contract_amount_kopecks, "contract_amount")
        self.project_id = project_id
        self.contract_amount = contract_amount_kopecks
        for name in self.SCALARS:
            setattr(self, name, 0)
        for name in self.MAPS:
            setattr(self, name, {})
        self.events: dict[str, Event] = {}
        self.posting_log: list[dict] = []
        self.reversed_originals: set[str] = set()
        self.adjusted_originals: set[str] = set()
        self.obligation_to_act: dict[str, str] = {}
        self.act_order: list[str] = []
        self.signed_acts: dict[str, dict] = {}
        self.liability_order: list[str] = []

    # ---------------- journal primitives ----------------
    def _existing(self, event_id, kind, payload):
        old = self.events.get(event_id)
        if old is not None:
            if old.kind != kind or old.payload != payload:
                raise DuplicateKeyConflict(f"event key {event_id} reused with different payload")
            return old
        return None

    def _apply_effect(self, effect: dict, sign: int = 1) -> None:
        """Atomically validate every scalar/map delta before assigning any state."""
        proposed_scalars = {}
        for name in self.SCALARS:
            val = getattr(self, name) + sign * effect.get(name, 0)
            if val < 0:
                raise ReversalError("effect would make " + name + " negative")
            proposed_scalars[name] = val
        proposed_maps = {}
        for name in self.MAPS:
            old = getattr(self, name)
            new = dict(old)
            for key, delta in effect.get(name, {}).items():
                val = new.get(key, 0) + sign * delta
                if val < 0:
                    raise ReversalError("effect would make " + name + "." + str(key) + " negative")
                if val == 0:
                    new.pop(key, None)
                else:
                    new[key] = val
            proposed_maps[name] = new
        for name, val in proposed_scalars.items():
            setattr(self, name, val)
        for name, val in proposed_maps.items():
            setattr(self, name, val)

    def _post(self, event_id: str, kind: str, payload: dict, effect: dict, result=None):
        old = self._existing(event_id, kind, payload)
        if old is not None:
            return old, True
        self._apply_effect(effect, 1)
        ev = Event(event_id, kind, payload, effect, result)
        self.events[event_id] = ev
        self.posting_log.append({"eventId": event_id, "kind": kind,
                                 "businessDate": payload.get("businessDate"),
                                 "effect": effect})
        return ev, False

    def journal(self):
        return list(self.events.values())

    @classmethod
    def replay_from_journal(cls, journal, project_id: str, contract_amount_kopecks: int):
        """Rebuild projection/state AND operational metadata to continue operations."""
        obj = cls(project_id, contract_amount_kopecks)
        for ev in journal:
            obj._apply_effect(ev.effect, 1)
        # Rebuild journal index, idempotency results, adjustments and obligation metadata
        # by scanning event payloads (effects remain the sole financial truth).
        for ev in journal:
            obj.events[ev.event_id] = ev
            if ev.kind == "performed_work_cost":
                if ev.payload.get("kind") in {"delivery", "installation", "designer_bonus", "direct_labor", "claim_work", "warranty_work"}:
                    if ev.event_id not in obj.liability_order:
                        obj.liability_order.append(ev.event_id)
            elif ev.kind == "acceptance_act":
                act_id = ev.payload["actId"]
                obligation = ev.payload["obligationId"]
                bucket = ev.payload.get("bucketId", obligation)
                obj.obligation_to_act[bucket] = act_id
                if act_id not in obj.act_order:
                    obj.act_order.append(act_id)
                obj.signed_acts[act_id] = {"amount": ev.payload["amount"], "signedAt": ev.payload["signedAt"],
                                           "businessDate": ev.payload["businessDate"], "obligationId": obligation,
                                           "bucketId": bucket, "allocationId": ev.payload.get("allocationId"),
                                           "eventId": ev.event_id}
            elif ev.kind == "reversal":
                original_id = ev.payload["original"]
                obj.reversed_originals.add(original_id)
                original = obj.events.get(original_id)
                if original is not None and original.kind == "acceptance_act":
                    act_id = original.payload["actId"]
                    bucket = original.payload.get("bucketId", original.payload["obligationId"])
                    if obj.obligation_to_act.get(bucket) == act_id:
                        obj.obligation_to_act.pop(bucket, None)
                    if act_id in obj.act_order:
                        obj.act_order.remove(act_id)
                    obj.signed_acts.pop(act_id, None)
            elif ev.kind == "material_cost_correction":
                obj.adjusted_originals.add(ev.payload["original"])
        return obj

    # ---------------- weighted-average inventory / workshop WIP ----------------
    def _inventory_cost(self, item_id: str, qm: int) -> tuple[int, int, int]:
        qty = self.inventory_qty.get(item_id, 0)
        value = self.inventory_value.get(item_id, 0)
        if qm <= 0 or qm > qty:
            raise ValidationError("insufficient stock/value movement")
        if qm == qty:
            return round_kopecks(Fraction(value, MICRO)), 0, 0
        cost = round_kopecks(Fraction(value * qm, qty * MICRO))
        max_cost = value // MICRO
        if cost > max_cost:
            cost = max_cost
        new_value = value - cost * MICRO
        if new_value < 0:
            raise ValidationError("negative inventory value")
        return cost, qty - qm, new_value

    def receive_inventory(self, item_id: str, qty, unit_cost_kopecks: int, event_id: str, at: datetime):
        qm = qty_micro(qty)
        _strict_kopecks(unit_cost_kopecks, "unit cost")
        bd = business_date(at)
        payload = {"item": item_id, "qtyMicro": qm, "unitCostKopecks": unit_cost_kopecks,
                   "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "inventory_receipt", payload)
        if old is not None:
            return old.result
        total_micro = qm * unit_cost_kopecks
        if total_micro % MICRO != 0:
            raise ValidationError("primary receipt total must be whole kopecks; use receive_inventory_value")
        effect = {"inventory_qty": {item_id: qm}, "inventory_value": {item_id: total_micro}}
        new_value = round_kopecks(Fraction(self.inventory_value.get(item_id, 0) + total_micro, MICRO))
        ev, _ = self._post(event_id, "inventory_receipt", payload, effect, new_value)
        return new_value

    def receive_inventory_value(self, item_id: str, qty, total_cost_kopecks: int, event_id: str, at: datetime):
        qm = qty_micro(qty)
        _strict_kopecks(total_cost_kopecks, "document total", allow_zero=True)
        bd = business_date(at)
        payload = {"item": item_id, "qtyMicro": qm, "totalCostKopecks": total_cost_kopecks,
                   "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "inventory_receipt_document", payload)
        if old is not None:
            return old.result
        effect = {"inventory_qty": {item_id: qm}, "inventory_value": {item_id: total_cost_kopecks * MICRO}}
        new_value = round_kopecks(Fraction(self.inventory_value.get(item_id, 0) + total_cost_kopecks * MICRO, MICRO))
        ev, _ = self._post(event_id, "inventory_receipt_document", payload, effect, new_value)
        return new_value

    def issue_to_workshop(self, item_id: str, qty, event_id: str, at: datetime):
        qm = qty_micro(qty)
        bd = business_date(at)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "issue_to_workshop", payload)
        if old is not None:
            return old.result
        cost, new_q, new_v = self._inventory_cost(item_id, qm)
        effect = _merge(
            {"inventory_qty": {item_id: -qm}, "inventory_value": {item_id: -cost * MICRO}},
            {"workshop_qty": {item_id: qm}, "workshop_value": {item_id: cost * MICRO}},
        )
        ev, _ = self._post(event_id, "issue_to_workshop", payload, effect, cost)
        return cost

    def _workshop_cost(self, item_id: str, qm: int) -> tuple[int, int, int]:
        qty = self.workshop_qty.get(item_id, 0)
        value = self.workshop_value.get(item_id, 0)
        if qm <= 0 or qm > qty:
            raise ValidationError("insufficient workshop WIP quantity")
        if qm == qty:
            return round_kopecks(Fraction(value, MICRO)), 0, 0
        cost = round_kopecks(Fraction(value * qm, qty * MICRO))
        if cost > value // MICRO:
            cost = value // MICRO
        new_value = value - cost * MICRO
        if new_value < 0:
            raise ValidationError("negative workshop WIP value")
        return cost, qty - qm, new_value

    def _cost_effect(self, amount_kopecks: int, cost_class: str, bucket_id: str) -> dict:
        key = bucket_id + "|" + cost_class
        if bucket_id in self.obligation_to_act:
            act_id = self.obligation_to_act[bucket_id]
            return {"recognized_cost": amount_kopecks, "recognized_by_key": {key: amount_kopecks},
                    "act_cost": {act_id: amount_kopecks}}
        return {"wip_cost": amount_kopecks, "wip_by_key": {key: amount_kopecks}}

    def _require_obligation(self, obligation_id):
        if obligation_id is None:
            return "default"
        if not isinstance(obligation_id, str) or not obligation_id:
            raise ValidationError("obligation_id must be non-empty string")
        return obligation_id

    def consume_workshop_material(self, item_id: str, qty, event_id: str, at: datetime,
                                  cost_class="materials", obligation_id: str = "default",
                                  allocation_id: str | None = None):
        qm = qty_micro(qty)
        bd = business_date(at)
        obligation_id = self._require_obligation(obligation_id)
        bucket = allocation_id or obligation_id
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "businessDate": bd,
                   "class": cost_class, "obligationId": obligation_id, "bucketId": bucket,
                   "allocationId": allocation_id}
        old = self._existing(event_id, "material_consumption", payload)
        if old is not None:
            return old.result
        cost, new_q, new_v = self._workshop_cost(item_id, qm)
        effect = _merge(
            {"workshop_qty": {item_id: -qm}, "workshop_value": {item_id: -cost * MICRO}},
            self._cost_effect(cost, cost_class, bucket),
        )
        ev, _ = self._post(event_id, "material_consumption", payload, effect, cost)
        return cost

    def return_workshop_to_stock(self, item_id: str, qty, event_id: str, at: datetime):
        qm = qty_micro(qty)
        bd = business_date(at)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "wip_return_to_stock", payload)
        if old is not None:
            return old.result
        cost, new_q, new_v = self._workshop_cost(item_id, qm)
        effect = _merge(
            {"workshop_qty": {item_id: -qm}, "workshop_value": {item_id: -cost * MICRO}},
            {"inventory_qty": {item_id: qm}, "inventory_value": {item_id: cost * MICRO}},
        )
        new_value = round_kopecks(Fraction(self.inventory_value.get(item_id, 0) + cost * MICRO, MICRO))
        ev, _ = self._post(event_id, "wip_return_to_stock", payload, effect, new_value)
        return new_value

    def scrap_workshop_material(self, item_id: str, qty, event_id: str, at: datetime,
                                reason: str, approved_by: str, obligation_id: str = "default",
                                allocation_id: str | None = None):
        if not isinstance(reason, str) or not reason.strip() or not approved_by:
            raise ValidationError("scrap requires reason and approver")
        qm = qty_micro(qty)
        bd = business_date(at)
        obligation_id = self._require_obligation(obligation_id)
        bucket = allocation_id or obligation_id
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "businessDate": bd,
                   "reason": reason, "approvedBy": approved_by, "obligationId": obligation_id,
                   "bucketId": bucket, "allocationId": allocation_id}
        old = self._existing(event_id, "scrap", payload)
        if old is not None:
            return old.result
        cost, new_q, new_v = self._workshop_cost(item_id, qm)
        effect = _merge(
            {"workshop_qty": {item_id: -qm}, "workshop_value": {item_id: -cost * MICRO}},
            self._cost_effect(cost, "scrap", bucket),
        )
        ev, _ = self._post(event_id, "scrap", payload, effect, cost)
        return cost

    # ---------------- customer cash / revenue acts ----------------
    def import_opening_earned_receivable(self, amount_kopecks: int, event_id: str, at: datetime):
        """OD-02 opening AR from pre-cutover history: balance-sheet opening, never new revenue."""
        amount_kopecks = _strict_kopecks(amount_kopecks, "opening receivable")
        bd = business_date(at)
        payload = {"amount": amount_kopecks, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "opening_earned_receivable", payload)
        if old is not None:
            return old.result
        if self.receivable + amount_kopecks > self.contract_amount:
            raise PolicyError("opening receivable exceeds contract contour")
        effect = {"receivable": amount_kopecks, "opening_receivable": amount_kopecks,
                  "opening_balance_equity": amount_kopecks}
        self._post(event_id, "opening_earned_receivable", payload, effect)
        return None

    def import_opening_customer_advance(self, amount_kopecks: int, event_id: str, at: datetime):
        """OD-02 opening customer advance (pre-cutover cash): liability opening, no period cash/revenue."""
        amount_kopecks = _strict_kopecks(amount_kopecks, "opening customer advance")
        bd = business_date(at)
        payload = {"amount": amount_kopecks, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "opening_customer_advance", payload)
        if old is not None:
            return old.result
        effect = {"advance_balance": amount_kopecks,
                  "opening_customer_advance": amount_kopecks,
                  "opening_advance_remaining": amount_kopecks,
                  "opening_balance_equity": amount_kopecks}
        self._post(event_id, "opening_customer_advance", payload, effect)
        return None

    def receive_customer_cash(self, amount_kopecks: int, event_id: str, at: datetime):
        amount_kopecks = _strict_kopecks(amount_kopecks, "customer cash")
        bd = business_date(at)
        payload = {"amount": amount_kopecks, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "customer_receipt", payload)
        if old is not None:
            return old.result
        if self.cash_received + amount_kopecks > self.contract_amount:
            raise OverpaymentError("customer overpayment exceeds contract; credit policy document required")
        remaining = amount_kopecks
        scalar_recv_delta = 0
        maps: dict = {}
        opening_take = min(self.opening_receivable, remaining)
        if opening_take > 0:
            scalar_recv_delta -= opening_take
            remaining -= opening_take
        for act in self.act_order:
            if remaining == 0:
                break
            open_amt = self.act_open_receivable.get(act, 0)
            take = min(open_amt, remaining)
            if take > 0:
                maps.setdefault("act_open_receivable", {})[act] = -take
                maps.setdefault("act_cash_collected", {})[act] = maps.get("act_cash_collected", {}).get(act, 0) + take
                scalar_recv_delta -= take
                remaining -= take
            if remaining == 0:
                break
        effect = _merge(
            {"cash_received": amount_kopecks, "receivable": scalar_recv_delta,
             "opening_receivable": -opening_take, "opening_receivable_collected": opening_take,
             "advance_balance": remaining, "period_advances_received": remaining}, maps,
        )
        self._post(event_id, "customer_receipt", payload, effect)
        return None

    def refund_customer_cash(self, amount_kopecks: int, event_id: str, at: datetime,
                             reason: str, approved_by: str):
        """Approved customer refund: return cash, reverse unearned advances first,
        otherwise reinstate earned/opening receivable. Revenue and already earned
        designer bonus are NOT automatically reversed (FREEZE-04 owner decision)."""
        if not isinstance(reason, str) or not reason.strip() or not approved_by:
            raise ValidationError("customer refund requires reason and approver")
        amount_kopecks = _strict_kopecks(amount_kopecks, "customer refund")
        bd = business_date(at)
        payload = {"amount": amount_kopecks, "at": at.isoformat(), "businessDate": bd,
                   "reason": reason, "approvedBy": approved_by}
        old = self._existing(event_id, "customer_refund", payload)
        if old is not None:
            return old.result
        if amount_kopecks > self.cash_received:
            raise OverpaymentError("refund exceeds customer cash received")
        remaining = amount_kopecks
        maps: dict = {}
        advance_delta = 0
        opening_adv_remaining_delta = 0
        receivable_delta = 0
        if remaining > 0 and self.advance_balance > 0:
            take = min(self.advance_balance, remaining)
            advance_delta -= take
            opening_part = min(self.opening_advance_remaining, take)
            opening_adv_remaining_delta -= opening_part
            remaining -= take
        for act in reversed(self.act_order):
            if remaining == 0:
                break
            capacity = self.act_revenue.get(act, 0) - self.act_open_receivable.get(act, 0)
            take = min(max(0, capacity), remaining)
            if take > 0:
                maps.setdefault("act_open_receivable", {})[act] = take
                receivable_delta += take
                remaining -= take
        if remaining > 0 and self.opening_receivable_collected > 0:
            take = min(self.opening_receivable_collected, remaining)
            opening_restored = take
            remaining -= take
        else:
            opening_restored = 0
        if remaining > 0:
            raise PolicyError("refund exceeds unearned advances and reinstatable receivable")
        effect = _merge(
            {"cash_received": -amount_kopecks, "customer_refunds_total": amount_kopecks,
             "advance_balance": advance_delta,
             "opening_advance_remaining": opening_adv_remaining_delta,
             "receivable": receivable_delta + opening_restored,
             "opening_receivable": opening_restored,
             "opening_receivable_collected": -opening_restored},
            maps,
        )
        self._post(event_id, "customer_refund", payload, effect)
        return None

    def recognize_acceptance_act(self, act_id: str, amount_kopecks: int, signed_at: datetime,
                                 event_id: str | None = None, obligation_id: str | None = None,
                                 allocation_id: str | None = None):
        amount_kopecks = _strict_kopecks(amount_kopecks, "act amount")
        bd = business_date(signed_at)
        event_id = event_id or ("acceptance_act:" + act_id)
        requested_obligation = obligation_id
        requested_allocation = allocation_id
        old = self.events.get(event_id)
        if old is not None:
            old_arg = old.payload.get("obligationArg", old.payload.get("obligationId"))
            old_alloc = old.payload.get("allocationArg")
            if (old.kind == "acceptance_act" and old.payload["actId"] == act_id
                    and old.payload["amount"] == amount_kopecks and old.payload["signedAt"] == signed_at.isoformat()
                    and old_arg == requested_obligation and old_alloc == requested_allocation):
                return old.result
            raise DuplicateKeyConflict("event key reused with different payload")
        if act_id in self.signed_acts:
            raise DuplicateKeyConflict("acceptance act already recognized")
        if obligation_id is None:
            obligation_id = "default" if "default" not in self.obligation_to_act else act_id
        obligation_id = self._require_obligation(obligation_id)
        bucket = allocation_id or obligation_id
        if not isinstance(bucket, str) or not bucket:
            raise ValidationError("allocation_id must be non-empty string")
        if bucket in self.obligation_to_act:
            raise PolicyError("acceptance allocation already has a recognized act")
        if self.revenue_recognized + amount_kopecks > self.contract_amount:
            raise PolicyError("multiple acts may not exceed contract amount")
        payload = {"actId": act_id, "amount": amount_kopecks, "signedAt": signed_at.isoformat(),
                   "obligationId": obligation_id, "allocationId": allocation_id, "bucketId": bucket,
                   "obligationArg": requested_obligation, "allocationArg": requested_allocation, "businessDate": bd}
        applied_adv = min(self.advance_balance, amount_kopecks)
        opening_adv_applied = min(self.opening_advance_remaining, applied_adv)
        new_adv_applied = applied_adv - opening_adv_applied
        new_receivable = amount_kopecks - applied_adv
        prefix = bucket + "|"
        release_by_key = {k: v for k, v in self.wip_by_key.items() if k.startswith(prefix) and v > 0}
        release = sum(release_by_key.values())
        effect = _merge(
            {"revenue_recognized": amount_kopecks, "advance_balance": -applied_adv,
             "opening_advance_remaining": -opening_adv_applied,
             "opening_advance_applied": opening_adv_applied,
             "new_advances_applied": new_adv_applied,
             "receivable": new_receivable, "wip_cost": -release, "recognized_cost": release,
             "act_revenue": {act_id: amount_kopecks}, "act_open_receivable": {act_id: new_receivable},
             "act_advance_applied": {act_id: applied_adv}, "act_cost": {act_id: release}},
            {"wip_by_key": {k: -v for k, v in release_by_key.items()},
             "recognized_by_key": dict(release_by_key)} if release else {},
        )
        ev, _ = self._post(event_id, "acceptance_act", payload, effect, act_id)
        self.obligation_to_act[bucket] = act_id
        self.act_order.append(act_id)
        self.signed_acts[act_id] = {"amount": amount_kopecks, "signedAt": signed_at.isoformat(),
                                    "businessDate": bd, "obligationId": obligation_id, "allocationId": allocation_id,
                                    "bucketId": bucket, "eventId": event_id}
        return ev.result

    def incur_performed_work_cost(self, kind: str, amount_kopecks: int, event_id: str, at: datetime,
                                  claim_id: str | None = None, obligation_id: str = "default",
                                  allocation_id: str | None = None):
        allowed = {"delivery", "installation", "direct_labor", "claim_work", "designer_bonus", "warranty_work"}
        if kind not in allowed:
            raise ValidationError("unknown cost kind")
        amount_kopecks = _strict_kopecks(amount_kopecks, "cost amount")
        bd = business_date(at)
        requested_obligation = obligation_id
        requested_allocation = allocation_id
        old = self.events.get(event_id)
        if old is not None:
            base_matches = (old.kind == "performed_work_cost" and old.payload.get("kind") == kind
                            and old.payload.get("amount") == amount_kopecks
                            and old.payload.get("at") == at.isoformat()
                            and old.payload.get("claimId") == claim_id)
            old_arg = old.payload.get("obligationArg", old.payload.get("obligationId"))
            if base_matches and old_arg == requested_obligation and old.payload.get("allocationArg") == requested_allocation:
                return old.result
            raise DuplicateKeyConflict("event key reused with different payload")
        obligation_id = self._require_obligation(obligation_id)
        bucket = allocation_id or obligation_id
        if kind == "designer_bonus":
            if not self.signed_acts:
                raise PolicyError("designer bonus is not earned before signed acceptance act")
            if self.receivable != 0 or self.advance_balance != 0 or self.cash_received < self.contract_amount:
                raise PolicyError("designer bonus is earned only after signed act and full client payment")
            active_bonus = any(ev.kind == "performed_work_cost" and ev.payload.get("kind") == "designer_bonus"
                               and ev.event_id not in self.reversed_originals
                               and ev.event_id not in self.adjusted_originals
                               for ev in self.events.values())
            if active_bonus:
                raise DuplicateKeyConflict("designer bonus already earned for this project")
            # Earned bonus is a period cost after all revenue/payment conditions. If the
            # caller omitted an explicit obligation (default), attribute to the LATEST signed
            # act, even when an earlier act happened to claim the literal 'default' key.
            if obligation_id == "default" and self.act_order:
                latest = self.signed_acts[self.act_order[-1]]
                obligation_id = latest["obligationId"]
                bucket = latest.get("bucketId", obligation_id)
        payload = {"kind": kind, "amount": amount_kopecks, "at": at.isoformat(), "businessDate": bd,
                   "claimId": claim_id, "obligationId": obligation_id, "bucketId": bucket,
                   "allocationId": allocation_id, "obligationArg": requested_obligation,
                   "allocationArg": requested_allocation}
        # Every performed-work cost also accrues a company liability to the executor until paid.
        effect = _merge(self._cost_effect(amount_kopecks, kind, bucket),
                        {"accrued_liability": amount_kopecks, "liability_by_event": {event_id: amount_kopecks}})
        ev, _ = self._post(event_id, "performed_work_cost", payload, effect, amount_kopecks)
        if event_id not in self.liability_order:
            self.liability_order.append(event_id)
        return ev.result

    # ---------------- supplier AP / cash ----------------
    def register_supplier_invoice(self, invoice_id: str, total_kopecks: int):
        total_kopecks = _strict_kopecks(total_kopecks, "invoice total")
        event_id = "supplier_invoice:" + invoice_id
        payload = {"invoiceId": invoice_id, "total": total_kopecks}
        old = self._existing(event_id, "supplier_invoice", payload)
        if old is not None:
            return
        self._post(event_id, "supplier_invoice", payload, {"ap": {invoice_id: total_kopecks}})

    def pay_supplier(self, invoice_id: str, amount_kopecks: int, event_id: str, at: datetime):
        amount_kopecks = _strict_kopecks(amount_kopecks, "supplier payment")
        bd = business_date(at)
        payload = {"invoiceId": invoice_id, "amount": amount_kopecks, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "supplier_payment", payload)
        if old is not None:
            return old.result
        if invoice_id not in self.ap:
            raise ValidationError("unknown invoice")
        if amount_kopecks > self.ap[invoice_id]:
            raise OverpaymentError("supplier overpayment rejected")
        self._post(event_id, "supplier_payment", payload,
                   {"cash_spent": amount_kopecks, "ap": {invoice_id: -amount_kopecks}})

    def pay_performed_work_cash(self, amount_kopecks: int, event_id: str, at: datetime):
        amount_kopecks = _strict_kopecks(amount_kopecks, "cash payout")
        bd = business_date(at)
        payload = {"amount": amount_kopecks, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "performed_work_cash_payout", payload)
        if old is not None:
            return old.result
        remaining = amount_kopecks
        paid_liability = 0
        liability_map: dict[str, int] = {}
        for source_event_id in self.liability_order:
            outstanding = self.liability_by_event.get(source_event_id, 0)
            if outstanding <= 0:
                continue
            take = min(outstanding, remaining)
            if take > 0:
                liability_map[source_event_id] = -take
                paid_liability += take
                remaining -= take
            if remaining == 0:
                break
        effect = {"cash_spent": amount_kopecks, "accrued_liability": -paid_liability,
                  "liability_by_event": liability_map, "contractor_prepayment": remaining}
        self._post(event_id, "performed_work_cash_payout", payload, effect)
        return None

    # ---------------- reversal / financial correction ----------------
    def _cost_inverse_current(self, original: Event) -> dict:
        """Reverse a cost event's FINANCIAL effect in its current WIP/recognized location."""
        if original.effect.get("wip_by_key") and original.effect.get("wip_cost", 0) > 0:
            key, orig_amount = next(iter(original.effect["wip_by_key"].items()))
            amount = abs(orig_amount)
            if self.wip_by_key.get(key, 0) >= amount and self.wip_cost >= amount:
                financial = {k: v for k, v in original.effect.items()
                             if k not in {"workshop_qty", "workshop_value", "accrued_liability",
                                          "liability_by_event", "contractor_prepayment"}}
                return _negate(financial)
            if self.recognized_by_key.get(key, 0) >= amount and self.recognized_cost >= amount:
                obligation = key.split("|", 1)[0]
                act = self.obligation_to_act.get(obligation)
                effect = {"recognized_cost": -amount, "recognized_by_key": {key: -amount}}
                if act:
                    effect["act_cost"] = {act: -amount}
                return effect
            raise ReversalError("cost event already released/corrected in an unsupported state")
        if original.effect.get("recognized_by_key") and original.effect.get("recognized_cost", 0) > 0:
            key, orig_amount = next(iter(original.effect["recognized_by_key"].items()))
            amount = abs(orig_amount)
            if self.recognized_by_key.get(key, 0) >= amount and self.recognized_cost >= amount:
                effect = {"recognized_cost": -amount, "recognized_by_key": {key: -amount}}
                obligation = key.split("|", 1)[0]
                act = self.obligation_to_act.get(obligation)
                if act:
                    effect["act_cost"] = {act: -amount}
                return effect
            raise ReversalError("recognized cost is not reversible in current state")
        raise ReversalError("original cost effect is missing WIP/recognized detail")

    def reverse_event(self, original_event_id: str, reversal_event_id: str, at: datetime,
                      reason: str, approved_by: str):
        if not isinstance(reason, str) or not reason.strip() or not approved_by:
            raise ReversalError("reversal requires reason and approval")
        bd = business_date(at)
        payload = {"original": original_event_id, "at": at.isoformat(), "reason": reason,
                   "approvedBy": approved_by, "businessDate": bd}
        old = self.events.get(reversal_event_id)
        if old is not None:
            if old.kind == "reversal" and old.payload == payload:
                return old.result
            raise DuplicateKeyConflict("reversal event key already used")
        if original_event_id not in self.events:
            raise ReversalError("original event not found")
        if original_event_id in self.reversed_originals or original_event_id in self.adjusted_originals:
            raise ReversalError("original already reversed/adjusted")
        original = self.events[original_event_id]
        if original.kind not in {"acceptance_act", "performed_work_cost", "material_consumption", "scrap"}:
            raise ReversalError("reversal of this event kind is not modeled in prototype")
        if original.kind == "acceptance_act":
            act_id = original.payload["actId"]
            obligation = original.payload["obligationId"]
            bucket = original.payload.get("bucketId", obligation)
            rev = self.act_revenue.get(act_id, 0)
            open_amt = self.act_open_receivable.get(act_id, 0)
            adv_applied = self.act_advance_applied.get(act_id, 0)
            cash_coll = self.act_cash_collected.get(act_id, 0)
            prefix = bucket + "|"
            # FREEZE-04 owner rule: an already earned/paid designer bonus is not
            # automatically reversed by act reversal; it stays separate expense.
            rec_keys = {k: v for k, v in self.recognized_by_key.items()
                        if k.startswith(prefix) and v > 0 and not k.endswith("|designer_bonus")}
            rec_total = sum(rec_keys.values())
            # Restoring the reversed act's consideration creates customer advance. Contract
            # practice applies available advance to other unpaid earned acts in signing order.
            available_adv = self.advance_balance + adv_applied + cash_coll
            opening_alloc = min(self.opening_receivable, available_adv)
            available_adv -= opening_alloc
            other_alloc: dict[str, int] = {}
            for other in self.act_order:
                if other == act_id:
                    continue
                other_open = self.act_open_receivable.get(other, 0)
                take = min(other_open, available_adv)
                if take > 0:
                    other_alloc[other] = take
                    available_adv -= take
            other_take_total = opening_alloc + sum(other_alloc.values())
            effect = _merge(
                {"revenue_recognized": -rev, "receivable": -open_amt - other_take_total,
                 "opening_receivable": -opening_alloc,
                 "advance_balance": available_adv - self.advance_balance,
                 "recognized_cost": -rec_total, "wip_cost": rec_total,
                 "act_revenue": {act_id: -rev}, "act_open_receivable": {act_id: -open_amt},
                 "act_cash_collected": {act_id: -cash_coll}, "act_advance_applied": {act_id: -adv_applied},
                 "act_cost": {act_id: -rec_total}},
                {"recognized_by_key": {k: -v for k, v in rec_keys.items()},
                 "wip_by_key": dict(rec_keys)} if rec_total else {},
                {"act_open_receivable": {a: -take for a, take in other_alloc.items()},
                 "act_advance_applied": dict(other_alloc)} if other_alloc else {},
            )
        else:
            effect = self._cost_inverse_current(original)
            for physical in ("workshop_qty", "workshop_value"):
                if physical in original.effect:
                    effect[physical] = _negate({physical: original.effect[physical]})[physical]
            liability_original = original.effect.get("accrued_liability", 0)
            if liability_original > 0:
                outstanding = self.liability_by_event.get(original_event_id, 0)
                if outstanding > liability_original:
                    raise ReversalError("liability outstanding exceeds original accrual")
                already_paid = liability_original - outstanding
                effect["accrued_liability"] = effect.get("accrued_liability", 0) - outstanding
                if outstanding:
                    effect["liability_by_event"] = {original_event_id: -outstanding}
                if already_paid:
                    effect["contractor_receivable"] = effect.get("contractor_receivable", 0) + already_paid
        ev, _ = self._post(reversal_event_id, "reversal", payload, effect, reversal_event_id)
        self.reversed_originals.add(original_event_id)
        if original.kind == "acceptance_act":
            act_id = original.payload["actId"]
            obligation = original.payload["obligationId"]
            bucket = original.payload.get("bucketId", obligation)
            self.obligation_to_act.pop(bucket, None)
            if act_id in self.act_order:
                self.act_order.remove(act_id)
            self.signed_acts.pop(act_id, None)
        return ev.result

    def correct_material_cost_only(self, original_event_id: str, correction_event_id: str, at: datetime,
                                   reason: str, approved_by: str, responsible_by: str | None = None,
                                   resolution_due_at: datetime | None = None):
        """Financial-only correction: never restores workshop qty/value; physical return is separate."""
        if not isinstance(reason, str) or not reason.strip() or not approved_by:
            raise ReversalError("correction requires reason and approval")
        bd = business_date(at)
        responsible_by = responsible_by or approved_by
        due_date = business_date(resolution_due_at) if resolution_due_at is not None else None
        payload = {"original": original_event_id, "at": at.isoformat(), "reason": reason,
                   "approvedBy": approved_by, "responsibleBy": responsible_by,
                   "resolutionDueDate": due_date, "businessDate": bd}
        old = self.events.get(correction_event_id)
        if old is not None:
            if old.kind == "material_cost_correction" and old.payload == payload:
                return old.result
            raise DuplicateKeyConflict("correction event key already used")
        if original_event_id not in self.events:
            raise ReversalError("original event not found")
        if original_event_id in self.adjusted_originals or original_event_id in self.reversed_originals:
            raise ReversalError("original already adjusted")
        original = self.events[original_event_id]
        if original.kind not in {"material_consumption", "scrap"}:
            raise ReversalError("financial-only correction applies to material consumption/scrap only")
        # A material cost may have been WIP when posted and later released to recognized
        # cost by an act. Correct it in its CURRENT financial location, never in both.
        effect = self._cost_inverse_current(original)
        ph_qty = original.effect.get("workshop_qty", {})
        ph_value = original.effect.get("workshop_value", {})
        if len(ph_qty) != 1 or len(ph_value) != 1:
            raise ReversalError("material correction requires one physical item movement")
        item_id = next(iter(ph_qty))
        qm = -ph_qty[item_id]
        value_micro = -ph_value[item_id]
        if qm <= 0 or value_micro <= 0 or value_micro % MICRO != 0:
            raise ReversalError("invalid physical movement for material correction")
        cost = value_micro // MICRO
        # ORC-RES-03: value must not vanish. Debit an explicit suspense value register,
        # without fabricating warehouse/workshop quantity or physical return.
        compensation = {"material_suspense_value": cost,
                        "material_suspense_by_item": {item_id: cost},
                        "material_suspense_qty": {item_id: qm}}
        effect = _merge(effect, compensation)
        ev, _ = self._post(correction_event_id, "material_cost_correction", payload, effect, correction_event_id)
        self.adjusted_originals.add(original_event_id)
        return ev.result

    def return_corrected_material_to_stock(self, item_id: str, qty, event_id: str, at: datetime):
        """Clear suspense by an explicit physical return of corrected material qty to stock."""
        qm = qty_micro(qty)
        bd = business_date(at)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "businessDate": bd}
        old = self._existing(event_id, "corrected_material_return", payload)
        if old is not None:
            return old.result
        sq = self.material_suspense_qty.get(item_id, 0)
        sv = self.material_suspense_by_item.get(item_id, 0)
        if qm <= 0 or qm > sq:
            raise ValidationError("insufficient corrected-material suspense quantity")
        if qm == sq:
            cost = sv
        else:
            cost = round_kopecks(Fraction(sv * qm, sq))
            if cost > sv:
                cost = sv
        effect = _merge(
            {"material_suspense_value": -cost,
             "material_suspense_by_item": {item_id: -cost},
             "material_suspense_qty": {item_id: -qm}},
            {"inventory_qty": {item_id: qm}, "inventory_value": {item_id: cost * MICRO}},
        )
        new_value = round_kopecks(Fraction(self.inventory_value.get(item_id, 0) + cost * MICRO, MICRO))
        ev, _ = self._post(event_id, "corrected_material_return", payload, effect, new_value)
        return ev.result

    def close_material_suspense_to_stock(self, item_id: str, qty, event_id: str, at: datetime,
                                         reason: str, approved_by: str):
        """Strict approved closure of suspense only by actual physical return to stock."""
        if not isinstance(reason, str) or not reason.strip() or not approved_by:
            raise ValidationError("suspense closure requires reason and approver")
        qm = qty_micro(qty)
        bd = business_date(at)
        payload = {"item": item_id, "qtyMicro": qm, "at": at.isoformat(), "businessDate": bd,
                   "reason": reason, "approvedBy": approved_by}
        old = self._existing(event_id, "material_suspense_closed_to_stock", payload)
        if old is not None:
            return old.result
        sq = self.material_suspense_qty.get(item_id, 0)
        sv = self.material_suspense_by_item.get(item_id, 0)
        if qm <= 0 or qm > sq:
            raise ValidationError("insufficient corrected-material suspense quantity")
        cost = sv if qm == sq else min(sv, round_kopecks(Fraction(sv * qm, sq)))
        effect = _merge(
            {"material_suspense_value": -cost,
             "material_suspense_by_item": {item_id: -cost},
             "material_suspense_qty": {item_id: -qm}},
            {"inventory_qty": {item_id: qm}, "inventory_value": {item_id: cost * MICRO}},
        )
        new_value = round_kopecks(Fraction(self.inventory_value.get(item_id, 0) + cost * MICRO, MICRO))
        ev, _ = self._post(event_id, "material_suspense_closed_to_stock", payload, effect, new_value)
        return ev.result

    # ---------------- projection ----------------
    @staticmethod
    def _aggregate_by_class(by_key: dict) -> dict:
        out: dict[str, int] = {}
        for k, v in by_key.items():
            cls = k.split("|", 1)[1] if "|" in k else k
            out[cls] = out.get(cls, 0) + v
        return out

    @staticmethod
    def _aggregate_by_obligation(by_key: dict) -> dict:
        out: dict[str, int] = {}
        for k, v in by_key.items():
            obligation = k.split("|", 1)[0]
            out[obligation] = out.get(obligation, 0) + v
        return out

    def snapshot(self) -> dict:
        gross = self.revenue_recognized - self.recognized_cost
        new_act_receivable = sum(self.act_open_receivable.values())
        customer_lhs = self.cash_received + self.opening_customer_advance
        customer_rhs = (self.revenue_recognized - new_act_receivable + self.advance_balance
                        + self.opening_receivable_collected)
        inv_items = set(self.inventory_qty) | set(self.inventory_value)
        workshop_items = set(self.workshop_qty) | set(self.workshop_value)
        act_results = {}
        for act in self.act_revenue:
            rev = self.act_revenue.get(act, 0)
            cost = self.act_cost.get(act, 0)
            act_results[act] = {"revenueKopecks": rev, "recognizedCostKopecks": cost,
                                "grossProfitKopecks": rev - cost,
                                "grossMarginPercent": percentage(rev - cost, rev)}
        return {
            "revenueRecognizedKopecks": self.revenue_recognized,
            "recognizedDirectCostKopecks": self.recognized_cost,
            "grossProfitKopecks": gross,
            "grossMarginPercent": percentage(gross, self.revenue_recognized),
            "operatingProfitKopecks": None,
            "netProfitKopecks": None,
            "profitStatus": "gross_profit_only; operating/net not determined without overhead/tax data",
            "recognizedCostByClass": dict(sorted(self._aggregate_by_class(self.recognized_by_key).items())),
            "wipCostKopecks": self.wip_cost,
            "wipByClass": dict(sorted(self._aggregate_by_class(self.wip_by_key).items())),
            "wipByObligation": dict(sorted(self._aggregate_by_obligation(self.wip_by_key).items())),
            "recognizedCostByObligation": dict(sorted(self._aggregate_by_obligation(self.recognized_by_key).items())),
            "actResults": act_results,
            "cash": {"receivedKopecks": self.cash_received, "refundsKopecks": self.customer_refunds_total,
                     "spentKopecks": self.cash_spent,
                     "cashResultKopecks": self.cash_received - self.cash_spent},
            "earnedReceivableKopecks": self.receivable,
            "customerAdvancesKopecks": self.advance_balance,
            "contractAmountKopecks": self.contract_amount,
            "supplierPayables": {k: v for k, v in self.ap.items() if v > 0},
            "inventoryValueKopecks": sum(round_kopecks(Fraction(self.inventory_value.get(i, 0), MICRO)) for i in inv_items),
            "workshopWipValueKopecks": sum(round_kopecks(Fraction(self.workshop_value.get(i, 0), MICRO)) for i in workshop_items),
            "materialSuspenseValueKopecks": self.material_suspense_value,
            "materialSuspense": {i: {"qtyMicro": self.material_suspense_qty.get(i, 0),
                                      "valueKopecks": self.material_suspense_by_item.get(i, 0)}
                                 for i in sorted(set(self.material_suspense_qty) | set(self.material_suspense_by_item))},
            "financialCloseReady": self.material_suspense_value == 0,
            "financialCloseBlockers": ([] if self.material_suspense_value == 0
                                       else ["UNRESOLVED_MATERIAL_SUSPENSE"]),
            "accruedLiabilityKopecks": self.accrued_liability,
            "liabilityByEvent": {k: v for k, v in self.liability_by_event.items() if v > 0},
            "contractorPrepaymentKopecks": self.contractor_prepayment,
            "contractorReceivableKopecks": self.contractor_receivable,
            "openingReceivableKopecks": self.opening_receivable,
            "openingBalanceEquityKopecks": self.opening_balance_equity,
            "openingReceivableCollectedKopecks": self.opening_receivable_collected,
            "openingCustomerAdvanceKopecks": self.opening_customer_advance,
            "openingAdvanceRemainingKopecks": self.opening_advance_remaining,
            "openingAdvanceAppliedKopecks": self.opening_advance_applied,
            "periodAdvancesReceivedKopecks": self.period_advances_received,
            "newAdvancesAppliedKopecks": self.new_advances_applied,
            "customerCashInvariant": {
                "cashReceivedPeriodNetKopecks": self.cash_received,
                "openingCustomerAdvanceKopecks": self.opening_customer_advance,
                "revenueRecognizedKopecks": self.revenue_recognized,
                "newActReceivableKopecks": new_act_receivable,
                "closingCustomerAdvancesKopecks": self.advance_balance,
                "openingReceivableCollectedKopecks": self.opening_receivable_collected,
                "lhsKopecks": customer_lhs, "rhsKopecks": customer_rhs,
                "differenceKopecks": customer_lhs - customer_rhs,
            },
            "inventory": {i: {"qtyMicro": self.inventory_qty.get(i, 0),
                               "valueKopecks": round_kopecks(Fraction(self.inventory_value.get(i, 0), MICRO))}
                          for i in sorted(inv_items)},
            "workshop": {i: {"qtyMicro": self.workshop_qty.get(i, 0),
                              "valueKopecks": round_kopecks(Fraction(self.workshop_value.get(i, 0), MICRO))}
                         for i in sorted(workshop_items)},
            "taxes": None,
            "currency": "RUB",
            "snapshotIsProjection": True,
        }
