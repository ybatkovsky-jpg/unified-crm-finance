"""Stdlib unittest for FIN-R10 pure oracle prototype (no DB/server/runtime imports)."""
import sys
import unittest
from datetime import datetime, timezone
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle as o

UTC = timezone.utc
T = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)


def ledger(cash_contract: str = "500000.00"):
    return o.ProjectLedger("P-F-A", o.kopecks(cash_contract))


class RequiredOracleTests(unittest.TestCase):
    def test_01_advance_350k_before_act_revenue_zero(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "advance-350k", T)
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], 0)
        self.assertEqual(s["cash"]["receivedKopecks"], o.kopecks("350000.00"))
        self.assertEqual(s["customerAdvancesKopecks"], o.kopecks("350000.00"))
        self.assertEqual(s["earnedReceivableKopecks"], 0)

    def test_02_signed_act_500k_recognizes_revenue_and_advance_released(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "advance-350k", T)
        l.recognize_acceptance_act("act-1", o.kopecks("500000.00"), T)
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s["customerAdvancesKopecks"], 0)
        self.assertEqual(s["earnedReceivableKopecks"], o.kopecks("150000.00"))
        self.assertEqual(s["grossProfitKopecks"], o.kopecks("500000.00"))

    def test_03_supplier_payment_does_not_change_accrued_cost(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.receive_inventory("board", "180", o.kopecks("1000.00"), "receipt", T)  # 180k total
        l.issue_to_workshop("board", "180", "issue", T)
        l.consume_workshop_material("board", "180", "consume", T)
        before = l.snapshot()
        self.assertEqual(before["wipCostKopecks"], o.kopecks("180000.00"))
        self.assertEqual(before["recognizedDirectCostKopecks"], 0)
        l.register_supplier_invoice("inv-1", o.kopecks("180000.00"))
        l.pay_supplier("inv-1", o.kopecks("100000.00"), "pay1", T)
        after_partial = l.snapshot()
        self.assertEqual(after_partial["recognizedDirectCostKopecks"], before["recognizedDirectCostKopecks"])
        self.assertEqual(after_partial["wipCostKopecks"], before["wipCostKopecks"])
        self.assertEqual(after_partial["cash"]["spentKopecks"], o.kopecks("100000.00"))
        self.assertEqual(after_partial["supplierPayables"]["inv-1"], o.kopecks("80000.00"))
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        s_act = l.snapshot()
        self.assertEqual(s_act["recognizedDirectCostKopecks"], o.kopecks("180000.00"))
        l.pay_supplier("inv-1", o.kopecks("80000.00"), "pay2", T)
        after_full = l.snapshot()
        self.assertEqual(after_full["recognizedDirectCostKopecks"], s_act["recognizedDirectCostKopecks"])
        self.assertEqual(after_full["supplierPayables"], {})

    def test_04_payout_for_performed_work_does_not_create_duplicate_expense(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.incur_performed_work_cost("delivery", o.kopecks("10000.00"), "delivered", T)
        before = l.snapshot()
        self.assertEqual(before["recognizedDirectCostKopecks"], o.kopecks("10000.00"))
        l.pay_performed_work_cash(o.kopecks("10000.00"), "payout-1", T)
        after = l.snapshot()
        self.assertEqual(after["recognizedDirectCostKopecks"], o.kopecks("10000.00"))
        self.assertEqual(after["cash"]["spentKopecks"], o.kopecks("10000.00"))
        l.pay_performed_work_cash(o.kopecks("10000.00"), "payout-1", T)  # idempotent replay
        self.assertEqual(l.snapshot()["cash"]["spentKopecks"], o.kopecks("10000.00"))

    def test_05_weighted_average_preserves_inventory_value(self):
        inv = o.WeightedAverageInventory("x")
        inv.receive(o.qty_micro("10"), o.kopecks("100.00"))   # 1,000 rub
        inv.receive(o.qty_micro("5"), o.kopecks("160.00"))    # +800 rub
        self.assertEqual(inv.value_kopecks, o.kopecks("1800.00"))
        cost = inv.issue(o.qty_micro("10"))                  # WA = 120 rub/unit
        self.assertEqual(cost, o.kopecks("1200.00"))
        self.assertEqual(inv.qty_micro, o.qty_micro("5"))
        self.assertEqual(inv.value_kopecks, o.kopecks("600.00"))
        self.assertEqual(cost + inv.value_kopecks, o.kopecks("1800.00"))

    def test_06_full_depletion_leaves_zero_residual_value(self):
        inv = o.WeightedAverageInventory("x")
        inv.receive(o.qty_micro("10"), o.kopecks("100.00"))
        inv.receive(o.qty_micro("5"), o.kopecks("160.00"))
        inv.issue(o.qty_micro("10"))
        final = inv.issue(o.qty_micro("5"))
        self.assertEqual(final, o.kopecks("600.00"))
        self.assertEqual(inv.qty_micro, 0)
        self.assertEqual(inv.value_micro, 0)
        self.assertEqual(inv.value_kopecks, 0)

    def test_07_replay_of_same_event_does_not_duplicate(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        self.assertEqual(l.snapshot()["cash"]["receivedKopecks"], o.kopecks("350000.00"))
        l.recognize_acceptance_act("act1", o.kopecks("200000.00"), T)
        l.recognize_acceptance_act("act1", o.kopecks("200000.00"), T)
        self.assertEqual(l.snapshot()["revenueRecognizedKopecks"], o.kopecks("200000.00"))
        l.receive_inventory("m", "10", o.kopecks("10.00"), "in1", T)
        l.receive_inventory("m", "10", o.kopecks("10.00"), "in1", T)
        self.assertEqual(l.snapshot()["inventory"]["m"]["qtyMicro"], o.qty_micro("10"))
        with self.assertRaises(o.DuplicateKeyConflict):
            l.receive_inventory("m", "11", o.kopecks("10.00"), "in1", T)

    def test_08_reversal_is_exact_opposite_and_not_double_subtracted(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("act-rev", o.kopecks("500000.00"), T)
        snapshot_before = l.snapshot()
        l.reverse_event("acceptance_act:act-rev", "rev-act", T, "owner-approved correction", "director")
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], 0)  # not -500000
        self.assertEqual(s["customerAdvancesKopecks"], snapshot_before["customerAdvancesKopecks"] + o.kopecks("350000.00"))
        self.assertEqual(s["earnedReceivableKopecks"], 0)
        self.assertEqual(s["revenueRecognizedKopecks"] + s["customerAdvancesKopecks"], o.kopecks("350000.00"))
        with self.assertRaises(o.ReversalError):
            l.reverse_event("acceptance_act:act-rev", "rev-again", T, "again", "director")

    def test_09_overpayment_is_rejected_without_state_change(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        before = l.snapshot()
        with self.assertRaises(o.OverpaymentError):
            l.receive_customer_cash(o.kopecks("200000.00"), "too-much", T)
        self.assertEqual(l.snapshot(), before)
        l.register_supplier_invoice("inv", o.kopecks("100.00"))
        before = l.snapshot()
        with self.assertRaises(o.OverpaymentError):
            l.pay_supplier("inv", o.kopecks("100.01"), "bad-pay", T)
        self.assertEqual(l.snapshot(), before)

    def test_10_business_date_boundary_utc10(self):
        # UTC+10 midnight local = 14:00 UTC of previous calendar date.
        self.assertEqual(o.business_date(datetime(2026, 12, 23, 13, 59, 59, tzinfo=UTC)), "2026-12-23")
        self.assertEqual(o.business_date(datetime(2026, 12, 23, 14, 0, 0, tzinfo=UTC)), "2026-12-24")
        l = ledger()
        l.receive_customer_cash(o.kopecks("100.00"), "late-cash", datetime(2026, 12, 23, 15, 30, tzinfo=UTC))
        self.assertEqual(l.posting_log[-1]["businessDate"], "2026-12-24")


class ApprovedODAdditionalTests(unittest.TestCase):
    def test_designer_bonus_requires_signed_act_and_full_client_payment(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        with self.assertRaises(o.PolicyError):
            l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus-too-early", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        with self.assertRaises(o.PolicyError):
            l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus-unpaid", T)
        self.assertEqual(l.snapshot()["recognizedDirectCostKopecks"], 0)
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus-earned", T)
        self.assertEqual(l.snapshot()["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        l.pay_performed_work_cash(o.kopecks("25000.00"), "bonus-paid", T)
        self.assertEqual(l.snapshot()["recognizedDirectCostKopecks"], o.kopecks("25000.00"))

    def test_issue_to_workshop_return_and_scrap_are_separate(self):
        l = ledger()
        l.receive_inventory("sheet", "30", o.kopecks("350.00"), "receipt", T)  # 10,500 rub
        issue = l.issue_to_workshop("sheet", "30", "issue", T)
        self.assertEqual(issue, o.kopecks("10500.00"))
        s = l.snapshot()
        self.assertEqual((s["recognizedDirectCostKopecks"], s["wipCostKopecks"]), (0, 0))
        self.assertEqual(s["inventoryValueKopecks"], 0)
        self.assertEqual(s["workshopWipValueKopecks"], o.kopecks("10500.00"))
        consumed = l.consume_workshop_material("sheet", "18", "consume", T)
        self.assertEqual(consumed, o.kopecks("6300.00"))
        self.assertEqual(l.snapshot()["wipCostKopecks"], o.kopecks("6300.00"))
        l.return_workshop_to_stock("sheet", "10", "return", T)
        self.assertEqual(l.snapshot()["inventoryValueKopecks"], o.kopecks("3500.00"))
        self.assertEqual(l.snapshot()["workshopWipValueKopecks"], o.kopecks("700.00"))
        l.scrap_workshop_material("sheet", "2", "scrap", T, "damaged edge", "director")
        self.assertEqual(l.snapshot()["wipCostKopecks"], o.kopecks("7000.00"))
        self.assertEqual(l.snapshot()["wipByClass"]["scrap"], o.kopecks("700.00"))

    def test_multiple_acts_within_contract_and_reversal_of_cost(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T)
        l.recognize_acceptance_act("a2", o.kopecks("300000.00"), T)
        self.assertEqual(l.snapshot()["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(l.snapshot()["customerAdvancesKopecks"], 0)
        self.assertEqual(l.snapshot()["earnedReceivableKopecks"], o.kopecks("150000.00"))
        with self.assertRaises(o.PolicyError):
            l.recognize_acceptance_act("a3", o.kopecks("0.01"), T)
        l.incur_performed_work_cost("installation", o.kopecks("25000.00"), "inst", T)
        self.assertEqual(l.snapshot()["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        l.reverse_event("inst", "rev-inst", T, "correction", "director")
        self.assertEqual(l.snapshot()["recognizedDirectCostKopecks"], 0)

    def test_f_a_after_act_full_work_full_payment_profit_hierarchy(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.receive_inventory("board", "1800", o.kopecks("100.00"), "in", T)  # 180,000
        l.register_supplier_invoice("mat-inv", o.kopecks("180000.00"))
        l.pay_supplier("mat-inv", o.kopecks("180000.00"), "pay-supplier", T)
        l.issue_to_workshop("board", "1800", "issue", T)
        l.consume_workshop_material("board", "1800", "consume", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.incur_performed_work_cost("delivery", o.kopecks("10000.00"), "delivery", T)
        l.pay_performed_work_cash(o.kopecks("10000.00"), "pay-delivery", T)
        l.incur_performed_work_cost("installation", o.kopecks("25000.00"), "installation", T)
        l.pay_performed_work_cash(o.kopecks("25000.00"), "pay-installation", T)
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        l.pay_performed_work_cash(o.kopecks("25000.00"), "pay-bonus", T)
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s["recognizedDirectCostKopecks"], o.kopecks("240000.00"))
        self.assertEqual(s["grossProfitKopecks"], o.kopecks("260000.00"))
        self.assertEqual(s["grossMarginPercent"], 52)
        self.assertIsNone(s["operatingProfitKopecks"])
        self.assertIsNone(s["netProfitKopecks"])
        self.assertEqual(s["wipCostKopecks"], 0)
        self.assertEqual(s["cash"]["cashResultKopecks"], o.kopecks("260000.00"))  # only 350+150 received, cost payouts not modeled here
        # only gross profit is determined; operating/net must not be mislabeled as zero


class Plan2HardeningTests(unittest.TestCase):
    """ORT-15..ORT-28 required after G4-FIN-REMEDIATION-PLAN.2 return."""

    def test_ORT15_two_acts_release_only_their_own_wip(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.incur_performed_work_cost("installation", o.kopecks("90000.00"), "cost-a1", T, obligation_id="a1")
        l.incur_performed_work_cost("installation", o.kopecks("150000.00"), "cost-a2", T, obligation_id="a2")
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="a1")
        s1 = l.snapshot()
        self.assertEqual(s1["recognizedDirectCostKopecks"], o.kopecks("90000.00"))
        self.assertEqual(s1["wipCostKopecks"], o.kopecks("150000.00"))
        self.assertEqual(s1["actResults"]["a1"]["grossProfitKopecks"], o.kopecks("110000.00"))
        self.assertEqual(s1["actResults"]["a1"]["grossMarginPercent"], 55)
        l.recognize_acceptance_act("a2", o.kopecks("300000.00"), T, obligation_id="a2")
        s2 = l.snapshot()
        self.assertEqual(s2["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s2["recognizedDirectCostKopecks"], o.kopecks("240000.00"))
        self.assertEqual(s2["actResults"]["a1"]["grossProfitKopecks"], o.kopecks("110000.00"))
        self.assertEqual(s2["actResults"]["a2"]["grossProfitKopecks"], o.kopecks("150000.00"))
        self.assertEqual(s2["actResults"]["a2"]["grossMarginPercent"], 50)
        self.assertEqual(s2["wipCostKopecks"], 0)

    def test_ORT16_costs_after_first_act_for_second_stage_stay_wip(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.incur_performed_work_cost("installation", o.kopecks("90000.00"), "cost-a1", T, obligation_id="a1")
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="a1")
        l.incur_performed_work_cost("installation", o.kopecks("150000.00"), "cost-a2", T, obligation_id="a2")
        mid = l.snapshot()
        self.assertEqual(mid["recognizedDirectCostKopecks"], o.kopecks("90000.00"))
        self.assertEqual(mid["wipCostKopecks"], o.kopecks("150000.00"))
        self.assertEqual(mid["wipByObligation"], {"a2": o.kopecks("150000.00")})
        l.recognize_acceptance_act("a2", o.kopecks("300000.00"), T, obligation_id="a2")
        end = l.snapshot()
        self.assertEqual(end["recognizedDirectCostKopecks"], o.kopecks("240000.00"))
        self.assertEqual(end["wipCostKopecks"], 0)

    def test_ORT17_repeat_scrap_is_idempotent_and_changed_payload_conflicts(self):
        l = ledger()
        l.receive_inventory_value("m", "10", 100000, "in", T)
        l.issue_to_workshop("m", "10", "issue", T)
        cost1 = l.scrap_workshop_material("m", "2", "scrap1", T, "damaged", "director")
        self.assertEqual(cost1, 20000)
        s = l.snapshot()
        self.assertEqual(l.scrap_workshop_material("m", "2", "scrap1", T, "damaged", "director"), cost1)
        self.assertEqual(l.snapshot(), s)
        with self.assertRaises(o.DuplicateKeyConflict):
            l.scrap_workshop_material("m", "3", "scrap1", T, "damaged", "director")
        self.assertEqual(l.snapshot(), s)
        self.assertEqual(l.snapshot()["workshop"]["m"]["qtyMicro"], o.qty_micro("8"))

    def test_ORT18_repeat_key_changed_parameters_rejected_without_change(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "key-1", T)
        s = l.snapshot()
        with self.assertRaises(o.DuplicateKeyConflict):
            l.receive_customer_cash(o.kopecks("350001.00"), "key-1", T)
        self.assertEqual(l.snapshot(), s)
        l.incur_performed_work_cost("delivery", o.kopecks("10000.00"), "cost-key", T)
        s = l.snapshot()
        with self.assertRaises(o.DuplicateKeyConflict):
            l.incur_performed_work_cost("delivery", o.kopecks("10001.00"), "cost-key", T)
        self.assertEqual(l.snapshot(), s)

    def test_ORT19_reversal_contains_all_expense_detail(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.incur_performed_work_cost("delivery", o.kopecks("10000.00"), "delivery", T)
        l.incur_performed_work_cost("installation", o.kopecks("25000.00"), "installation", T)
        l.incur_performed_work_cost("direct_labor", o.kopecks("5000.00"), "labor", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        s_before = l.snapshot()
        self.assertEqual(s_before["recognizedCostByClass"],
                         {"delivery": o.kopecks("10000.00"), "direct_labor": o.kopecks("5000.00"),
                          "installation": o.kopecks("25000.00")})
        l.reverse_event("acceptance_act:act", "rev-act", T, "correction", "director")
        s = l.snapshot()
        self.assertEqual(s["recognizedDirectCostKopecks"], 0)
        self.assertEqual(s["recognizedCostByClass"], {})
        self.assertEqual(s["wipCostKopecks"], o.kopecks("40000.00"))
        self.assertEqual(s["wipByClass"], {"delivery": o.kopecks("10000.00"),
                                           "direct_labor": o.kopecks("5000.00"),
                                           "installation": o.kopecks("25000.00")})
        rev_ev = l.events["rev-act"]
        self.assertEqual(rev_ev.effect["recognized_by_key"],
                         {"default|delivery": -o.kopecks("10000.00"),
                          "default|direct_labor": -o.kopecks("5000.00"),
                          "default|installation": -o.kopecks("25000.00")})
        self.assertEqual(rev_ev.effect["wip_by_key"]["default|installation"], o.kopecks("25000.00"))
        # original stays posted; only one reversal exists
        self.assertIn("acceptance_act:act", l.events)
        with self.assertRaises(o.ReversalError):
            l.reverse_event("acceptance_act:act", "rev-again", T, "again", "director")

    def test_ORT20_material_cost_correction_and_separate_physical_return(self):
        l = ledger()
        l.receive_inventory_value("sheet", "30", 1050000, "in", T)  # 10,500 rub
        l.issue_to_workshop("sheet", "30", "issue", T)
        l.consume_workshop_material("sheet", "18", "consume", T)
        before = l.snapshot()
        self.assertEqual(before["wipCostKopecks"], 630000)
        self.assertEqual(before["workshop"]["sheet"]["qtyMicro"], o.qty_micro("12"))
        l.correct_material_cost_only("consume", "corr", T, "wrong project", "director")
        corrected = l.snapshot()
        self.assertEqual(corrected["wipCostKopecks"], 0)
        self.assertEqual(corrected["recognizedDirectCostKopecks"], 0)
        # no fabricated physical movement: only remaining 12 in workshop, qty not restored
        self.assertEqual(corrected["workshop"]["sheet"]["qtyMicro"], o.qty_micro("12"))
        self.assertEqual(corrected["workshop"]["sheet"]["valueKopecks"], 420000)
        self.assertEqual(corrected["inventoryValueKopecks"], 0)
        corr_ev = l.events["corr"]
        self.assertNotIn("workshop_qty", corr_ev.effect)
        self.assertNotIn("workshop_value", corr_ev.effect)
        # separate explicit physical return of unused remainder only
        l.return_workshop_to_stock("sheet", "12", "return-rem", T)
        after_return = l.snapshot()
        self.assertEqual(after_return["inventoryValueKopecks"], 420000)
        self.assertEqual(after_return["workshopWipValueKopecks"], 0)
        # Full reversal of a consumption event is also exact, including workshop qty/value;
        # a later explicit return is still a separate event.
        l2 = ledger()
        l2.receive_inventory_value("sheet", "30", 1050000, "in", T)
        l2.issue_to_workshop("sheet", "30", "issue", T)
        l2.consume_workshop_material("sheet", "18", "consume", T)
        l2.reverse_event("consume", "rev-consume", T, "entry error", "director")
        restored = l2.snapshot()
        self.assertEqual(restored["wipCostKopecks"], 0)
        self.assertEqual(restored["workshop"]["sheet"]["qtyMicro"], o.qty_micro("30"))
        self.assertEqual(restored["workshop"]["sheet"]["valueKopecks"], 1050000)
        self.assertEqual(restored["inventoryValueKopecks"], 0)
        l2.return_workshop_to_stock("sheet", "18", "return18", T)
        self.assertEqual(l2.snapshot()["inventoryValueKopecks"], 630000)

    def test_ORT21_fractional_quantities_and_value_conservation(self):
        inv = o.WeightedAverageInventory("sheet")
        inv.receive_document(o.qty_micro("1.5"), 10000)
        self.assertEqual(inv.issue(o.qty_micro("0.5")), 3333)
        self.assertEqual(inv.value_kopecks, 6667)
        self.assertEqual(inv.qty_micro, o.qty_micro("1"))
        self.assertEqual(inv.issue(o.qty_micro("1")), 6667)
        self.assertEqual((inv.qty_micro, inv.value_micro), (0, 0))
        l = ledger()
        val = l.receive_inventory_value("sheet", "1.5", 10000, "doc", T)
        self.assertEqual(val, 10000)
        issued = l.issue_to_workshop("sheet", "0.5", "issue-part", T)
        self.assertEqual(issued, 3333)
        self.assertEqual(l.snapshot()["inventory"]["sheet"]["valueKopecks"], 6667)
        # non-integer kopeck total from qty×unit-cost receipt is rejected before state change
        l2 = ledger()
        s = l2.snapshot()
        with self.assertRaises(o.ValidationError):
            l2.receive_inventory("sheet", "0.5", 1, "invalid-fraction-doc", T)  # 0.5 kopeck document total
        self.assertEqual(l2.snapshot(), s)

    def test_ORT22_multiple_receipts_and_full_depletion_conserve_value(self):
        inv = o.WeightedAverageInventory("x")
        inv.receive_document(o.qty_micro("2.5"), 1000)
        inv.receive_document(o.qty_micro("1.25"), 777)
        self.assertEqual(inv.value_kopecks, 1777)
        issued = [inv.issue(o.qty_micro(q)) for q in ("1", "0.75", "1", "1")]
        self.assertEqual(inv.qty_micro, 0)
        self.assertEqual(inv.value_micro, 0)
        self.assertEqual(sum(issued), 1777)
        l = ledger()
        l.receive_inventory_value("x", "2.5", 1000, "in1", T)
        l.receive_inventory_value("x", "1.25", 777, "in2", T)
        issued_ledger = [l.issue_to_workshop("x", q, "i" + str(i), T) for i, q in enumerate(("1", "0.75", "1", "1"))]
        self.assertEqual(sum(issued_ledger), 1777)
        depleted = l.snapshot()["inventory"].get("x", {"qtyMicro": 0, "valueKopecks": 0})
        self.assertEqual(depleted["qtyMicro"], 0)
        self.assertEqual(depleted["valueKopecks"], 0)
        self.assertEqual(l.snapshot()["workshop"]["x"]["valueKopecks"], 1777)

    def test_ORT23_state_unchanged_after_each_rejected_request(self):
        l = ledger()
        l.receive_inventory_value("m", "10", 100000, "in", T)
        l.issue_to_workshop("m", "10", "issue", T)
        l.consume_workshop_material("m", "2", "consume", T)
        snapshot = l.snapshot()
        events_before = len(l.events)
        naive = datetime(2026, 12, 20, 12, 0)  # no tz: must fail before state
        calls = [
            lambda: l.receive_inventory_value("m", "1", 1000, "bad-date-1", naive),
            lambda: l.issue_to_workshop("m", "1", "bad-date-2", naive),
            lambda: l.consume_workshop_material("m", "1", "bad-date-3", naive),
            lambda: l.return_workshop_to_stock("m", "1", "bad-date-4", naive),
            lambda: l.scrap_workshop_material("m", "1", "bad-date-5", naive, "reason", "director"),
            lambda: l.recognize_acceptance_act("act", 1000, naive),
            lambda: l.incur_performed_work_cost("delivery", 1000, "bad-date-7", naive),
            lambda: l.pay_performed_work_cash(1000, "bad-date-8", naive),
            lambda: l.pay_supplier("inv", 100, "bad-date-9", naive),
        ]
        for call in calls:
            with self.assertRaises(o.ValidationError):
                call()
            self.assertEqual(l.snapshot(), snapshot)
            self.assertEqual(len(l.events), events_before)
        with self.assertRaises(o.ValidationError):
            l.scrap_workshop_material("m", "1", "bad-reason", T, "", "director")
        self.assertEqual(l.snapshot(), snapshot)
        self.assertEqual(len(l.events), events_before)

    def test_ORT24_old_issue_replay_after_new_movements_returns_original_cost(self):
        l = ledger()
        l.receive_inventory_value("m", "10", 100000, "in1", T)
        first = l.issue_to_workshop("m", "2", "issue-old", T)
        self.assertEqual(first, 20000)
        l.receive_inventory_value("m", "10", 300000, "in2", T)  # raises average
        l.issue_to_workshop("m", "5", "issue-new", T)
        before = l.snapshot()
        replay_result = l.issue_to_workshop("m", "2", "issue-old", T)
        self.assertEqual(replay_result, first)
        self.assertEqual(l.snapshot(), before)

    def test_ORT25_invalid_money_types_rejected_without_change(self):
        l = ledger()
        s = l.snapshot()
        bad_values = [None, float("nan"), float("inf"), float("-inf"), 1.5, True, False, "100", Decimal("1.00")]
        for i, bad in enumerate(bad_values):
            with self.assertRaises(o.ValidationError):
                l.receive_customer_cash(bad, "bad-cash-" + str(i), T)
            self.assertEqual(l.snapshot(), s)
        for bad in (0, -1, 1.5, True, "100", float("nan")):
            with self.assertRaises(o.ValidationError):
                l.receive_inventory("m", "1", bad, "bad-unit-" + str(bad), T)
            self.assertEqual(l.snapshot(), s)
        with self.assertRaises(o.ValidationError):
            o.kopecks("1.001")
        with self.assertRaises(o.ValidationError):
            o.kopecks(float("nan"))
        self.assertEqual(l.snapshot(), s)

    def test_ORT26_projection_rebuilds_exactly_from_journal(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.receive_inventory_value("sheet", "30", 1050000, "in", T)
        l.register_supplier_invoice("inv", 1050000)
        l.pay_supplier("inv", 500000, "pay-supplier", T)
        l.issue_to_workshop("sheet", "30", "issue", T)
        l.consume_workshop_material("sheet", "18", "consume", T)
        l.scrap_workshop_material("sheet", "2", "scrap", T, "damage", "director")
        l.return_workshop_to_stock("sheet", "5", "return", T)
        l.incur_performed_work_cost("delivery", o.kopecks("10000.00"), "delivery", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.pay_performed_work_cash(o.kopecks("10000.00"), "payout", T)
        l.correct_material_cost_only("consume", "corr-consume", T, "correction", "director")
        l.reverse_event("delivery", "rev-delivery", T, "correct cost", "director")
        live = l.snapshot()
        rebuilt = o.ProjectLedger.replay_from_journal(l.journal(), l.project_id, l.contract_amount)
        self.assertEqual(rebuilt.snapshot(), live)
        self.assertTrue(l.journal())
        # every journal row has an additive effect (reversal nested maps included)
        self.assertIn("recognized_by_key", l.events["rev-delivery"].effect)
        self.assertEqual(rebuilt.snapshot()["recognizedDirectCostKopecks"], live["recognizedDirectCostKopecks"])

    def test_ORT27_designer_bonus_multiple_acts_partial_payment(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="a1")
        l.recognize_acceptance_act("a2", o.kopecks("300000.00"), T, obligation_id="a2")
        mid = l.snapshot()
        self.assertEqual(mid["earnedReceivableKopecks"], o.kopecks("150000.00"))
        self.assertEqual(mid["customerAdvancesKopecks"], 0)
        with self.assertRaises(o.PolicyError):
            l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus-unpaid", T)
        self.assertEqual(l.snapshot(), mid)
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        self.assertEqual(l.snapshot()["earnedReceivableKopecks"], 0)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus-earned", T)
        self.assertEqual(l.snapshot()["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        self.assertEqual(l.snapshot()["recognizedCostByClass"], {"designer_bonus": o.kopecks("25000.00")})

    def test_ORT28_adjustment_after_advance_applied_and_later_payments(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.incur_performed_work_cost("delivery", o.kopecks("10000.00"), "delivery", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        before = l.snapshot()
        self.assertEqual(before["earnedReceivableKopecks"], 0)
        self.assertEqual(before["customerAdvancesKopecks"], 0)
        self.assertEqual(before["cash"]["receivedKopecks"], o.kopecks("500000.00"))
        l.reverse_event("acceptance_act:act", "rev-act", T, "correct act amount", "director")
        after = l.snapshot()
        self.assertEqual(after["revenueRecognizedKopecks"], 0)
        self.assertEqual(after["earnedReceivableKopecks"], 0)
        self.assertEqual(after["customerAdvancesKopecks"], o.kopecks("500000.00"))
        self.assertEqual(after["cash"]["receivedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(after["recognizedDirectCostKopecks"], 0)
        self.assertEqual(after["wipCostKopecks"], o.kopecks("10000.00"))
        # corrected new recognition after reversal; full received cash is now advance
        l.recognize_acceptance_act("act-corrected", o.kopecks("400000.00"), T, event_id="act-corrected-evt", obligation_id="default")
        corrected = l.snapshot()
        self.assertEqual(corrected["revenueRecognizedKopecks"], o.kopecks("400000.00"))
        self.assertEqual(corrected["customerAdvancesKopecks"], o.kopecks("100000.00"))
        self.assertEqual(corrected["recognizedDirectCostKopecks"], o.kopecks("10000.00"))
        self.assertEqual(corrected["wipCostKopecks"], 0)


def _qty_from_micro(m: int) -> str:
    return format(Decimal(m) / Decimal(o.MICRO), "f")


class Plan3ResidualTests(unittest.TestCase):
    """ORT-29..ORT-35 after PLAN.2 residual ORC-RES-01..05."""

    def test_ORT29_repeat_act_with_changed_obligation_is_conflict(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="a1")
        s = l.snapshot()
        # identical replay is allowed and does nothing
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="a1")
        self.assertEqual(l.snapshot(), s)
        with self.assertRaises(o.DuplicateKeyConflict):
            l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="a2")
        self.assertEqual(l.snapshot(), s)
        self.assertIn("a1", l.obligation_to_act.values())

    def test_ORT30_designer_bonus_attributes_to_latest_act_even_when_default_exists(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T)  # no obligation -> literal default
        l.recognize_acceptance_act("a2", o.kopecks("300000.00"), T, obligation_id="a2")
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        s = l.snapshot()
        self.assertEqual(s["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        self.assertEqual(s["recognizedCostByObligation"], {"a2": o.kopecks("25000.00")})
        self.assertEqual(s["actResults"]["a1"]["recognizedCostKopecks"], 0)
        self.assertEqual(s["actResults"]["a2"]["recognizedCostKopecks"], o.kopecks("25000.00"))

    def test_ORT31_value_preserved_in_suspense_after_financial_correction(self):
        l = ledger()
        l.receive_inventory_value("sheet", "30", 1050000, "in", T)
        l.issue_to_workshop("sheet", "30", "issue", T)
        l.consume_workshop_material("sheet", "18", "consume", T)
        l.correct_material_cost_only("consume", "corr", T, "wrong project", "director")
        s = l.snapshot()
        self.assertEqual(s["wipCostKopecks"], 0)
        self.assertEqual(s["materialSuspenseValueKopecks"], 630000)
        self.assertEqual(s["materialSuspense"]["sheet"], {"qtyMicro": o.qty_micro("18"), "valueKopecks": 630000})
        self.assertEqual(s["inventoryValueKopecks"] + s["workshopWipValueKopecks"] + s["materialSuspenseValueKopecks"], 1050000)
        # explicit physical return of corrected quantity clears suspense into stock
        l.return_corrected_material_to_stock("sheet", "18", "return-susp", T)
        after = l.snapshot()
        self.assertEqual(after["materialSuspenseValueKopecks"], 0)
        self.assertEqual(after["inventoryValueKopecks"], 630000)
        self.assertEqual(after["workshopWipValueKopecks"], 420000)
        self.assertEqual(after["inventoryValueKopecks"] + after["workshopWipValueKopecks"], 1050000)

    def test_ORT32_continue_operations_after_journal_rebuild(self):
        l = o.ProjectLedger("P-CONT", o.kopecks("1000000.00"))
        l.receive_customer_cash(o.kopecks("400000.00"), "adv", T)
        l.receive_inventory_value("m", "10", 100000, "in", T)
        l.issue_to_workshop("m", "10", "issue", T)
        l.consume_workshop_material("m", "4", "consume", T, obligation_id="a1")
        l.recognize_acceptance_act("a1", o.kopecks("300000.00"), T, obligation_id="a1")
        rebuilt = o.ProjectLedger.replay_from_journal(l.journal(), l.project_id, l.contract_amount)
        self.assertEqual(rebuilt.snapshot(), l.snapshot())

        def continue_both(name, *args, **kwargs):
            a = getattr(l, name)(*args, **kwargs)
            b = getattr(rebuilt, name)(*args, **kwargs)
            self.assertEqual(b, a)
            self.assertEqual(rebuilt.snapshot(), l.snapshot())

        continue_both("incur_performed_work_cost", "installation", o.kopecks("20000.00"), "inst-a2", T, obligation_id="a2")
        continue_both("receive_customer_cash", o.kopecks("200000.00"), "pay2", T)
        continue_both("recognize_acceptance_act", "a2", o.kopecks("300000.00"), T, obligation_id="a2")
        continue_both("reverse_event", "acceptance_act:a1", "rev-a1", T, "correction", "director")
        self.assertEqual(rebuilt.snapshot()["revenueRecognizedKopecks"], l.snapshot()["revenueRecognizedKopecks"])
        self.assertEqual(rebuilt.obligation_to_act, l.obligation_to_act)
        self.assertEqual(rebuilt.act_order, l.act_order)
        self.assertTrue(rebuilt.reversed_originals)
        self.assertEqual(o.ProjectLedger.replay_from_journal(rebuilt.journal(), rebuilt.project_id, rebuilt.contract_amount).snapshot(), rebuilt.snapshot())

    def test_ORT33_reverse_act_with_other_open_acts_reallocates_advance_and_payments(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="a1")
        l.recognize_acceptance_act("a2", o.kopecks("300000.00"), T, obligation_id="a2")
        l.receive_customer_cash(o.kopecks("100000.00"), "partial", T)
        pre = l.snapshot()
        self.assertEqual(pre["earnedReceivableKopecks"], o.kopecks("50000.00"))
        self.assertEqual(l.act_cash_collected.get("a2"), o.kopecks("100000.00"))
        l.reverse_event("acceptance_act:a1", "rev-a1", T, "correct act1", "director")
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], o.kopecks("300000.00"))
        self.assertEqual(s["earnedReceivableKopecks"], 0)
        self.assertEqual(s["customerAdvancesKopecks"], o.kopecks("150000.00"))
        self.assertEqual(s["cash"]["receivedKopecks"], o.kopecks("450000.00"))
        self.assertEqual(set(s["actResults"]), {"a2"})
        self.assertEqual(s["actResults"]["a2"]["revenueKopecks"], o.kopecks("300000.00"))
        # a2: original advance150k + reallocated50k from reversed a1's restored consideration; cash collected100k
        self.assertEqual(l.act_advance_applied.get("a2"), o.kopecks("200000.00"))
        self.assertEqual(l.act_cash_collected.get("a2"), o.kopecks("100000.00"))
        self.assertNotIn("a2", l.act_open_receivable)
        self.assertNotIn("a1", l.act_advance_applied)
        self.assertEqual(s["earnedReceivableKopecks"] + s["customerAdvancesKopecks"], s["cash"]["receivedKopecks"] - s["revenueRecognizedKopecks"])

    def test_ORT34_generative_inventory_quantity_and_value_conservation(self):
        import random
        rng = random.Random(20261223)
        l = ledger()
        total_qty = 0
        total_value = 0
        lost_qty = 0
        seq = 0
        for _ in range(140):
            seq += 1
            action = rng.choice(["receive", "issue", "return", "issue", "consume", "scrap"])
            inv = l.snapshot()["inventory"].get("x", {"qtyMicro": 0})
            ws = l.snapshot()["workshop"].get("x", {"qtyMicro": 0})
            if action == "receive":
                qm = rng.randint(250000, 4000000)
                value = rng.randint(100, 250000)
                l.receive_inventory_value("x", _qty_from_micro(qm), value, f"in-{seq}", T)
                total_qty += qm
                total_value += value
            elif action == "issue" and inv["qtyMicro"] > 0:
                qm = rng.randint(1, inv["qtyMicro"])
                l.issue_to_workshop("x", _qty_from_micro(qm), f"issue-{seq}", T)
            elif action == "return" and ws["qtyMicro"] > 0:
                qm = rng.randint(1, ws["qtyMicro"])
                l.return_workshop_to_stock("x", _qty_from_micro(qm), f"return-{seq}", T)
            elif action == "consume" and ws["qtyMicro"] > 0:
                qm = rng.randint(1, ws["qtyMicro"])
                l.consume_workshop_material("x", _qty_from_micro(qm), f"consume-{seq}", T)
                lost_qty += qm
            elif action == "scrap" and ws["qtyMicro"] > 0:
                qm = rng.randint(1, ws["qtyMicro"])
                l.scrap_workshop_material("x", _qty_from_micro(qm), f"scrap-{seq}", T, "defect", "director")
                lost_qty += qm
            s = l.snapshot()
            self.assertEqual(s["inventoryValueKopecks"] + s["workshopWipValueKopecks"] + s["wipCostKopecks"] + s["recognizedDirectCostKopecks"] + s["materialSuspenseValueKopecks"], total_value)
            self.assertEqual(s["inventory"].get("x", {"qtyMicro": 0})["qtyMicro"] + s["workshop"].get("x", {"qtyMicro": 0})["qtyMicro"] + s["materialSuspense"].get("x", {"qtyMicro": 0})["qtyMicro"] + lost_qty, total_qty)
            self.assertGreaterEqual(s["inventoryValueKopecks"], 0)
            self.assertGreaterEqual(s["workshopWipValueKopecks"], 0)
        self.assertGreater(seq, 0)
        rebuilt = o.ProjectLedger.replay_from_journal(l.journal(), l.project_id, l.contract_amount)
        self.assertEqual(rebuilt.snapshot(), l.snapshot())

    def test_ORT35_generative_replay_idempotency_and_atomic_failures(self):
        import random
        rng = random.Random(20261224)
        contract = o.kopecks("10000000.00")  # 10 million RUB, ample for random receipts
        l = o.ProjectLedger("P-GEN", contract)
        l.receive_inventory_value("m", "1", 1000, "base-key", T)
        history = [lambda: l.receive_inventory_value("m", "1", 1000, "base-key", T)]
        seq = 0
        for _ in range(120):
            seq += 1
            action = rng.choice(["receipt", "issue", "return", "payout", "customer_cash", "delivery"])
            s = l.snapshot()
            inv = s["inventory"].get("m", {"qtyMicro": 0})
            ws = s["workshop"].get("m", {"qtyMicro": 0})
            if action == "receipt":
                qm = rng.randint(250000, 3000000)
                args = ("m", _qty_from_micro(qm), rng.randint(1, 50000), f"gen-in-{seq}", T)
                closure = lambda a=args: l.receive_inventory_value(*a)
            elif action == "issue" and inv["qtyMicro"] > 0:
                qm = rng.randint(1, inv["qtyMicro"])
                args = ("m", _qty_from_micro(qm), f"gen-issue-{seq}", T)
                closure = lambda a=args: l.issue_to_workshop(*a)
            elif action == "return" and ws["qtyMicro"] > 0:
                qm = rng.randint(1, ws["qtyMicro"])
                args = ("m", _qty_from_micro(qm), f"gen-return-{seq}", T)
                closure = lambda a=args: l.return_workshop_to_stock(*a)
            elif action == "payout":
                args = (rng.randint(1, 500000), f"gen-payout-{seq}", T)
                closure = lambda a=args: l.pay_performed_work_cash(*a)
            elif action == "customer_cash" and s["cash"]["receivedKopecks"] < contract:
                max_amt = contract - s["cash"]["receivedKopecks"]
                args = (rng.randint(1, min(max_amt, 500000)), f"gen-cash-{seq}", T)
                closure = lambda a=args: l.receive_customer_cash(*a)
            else:
                args = ("delivery", rng.randint(1, 50000), f"gen-delivery-{seq}", T)
                closure = lambda a=args: l.incur_performed_work_cost(*a)
            closure()
            history.append(closure)
            # replay a random earlier successful event: exact same result, no state change
            if rng.random() < 0.7:
                replay_closure = rng.choice(history)
                before_replay = l.snapshot()
                replay_closure()
                self.assertEqual(l.snapshot(), before_replay)
            # one invalid op per iteration must be atomic (no state/journal change)
            before_bad = l.snapshot()
            events_before_bad = len(l.events)
            bad_kind = rng.choice(["negative", "float_money", "naive_date", "changed_key", "over_issue", "overpay"])
            cur = l.snapshot()
            if bad_kind == "negative":
                with self.assertRaises(o.ValidationError):
                    l.pay_performed_work_cash(-1, f"bad-neg-{seq}", T)
            elif bad_kind == "float_money":
                with self.assertRaises(o.ValidationError):
                    l.receive_inventory_value("m", "1", 1.5, f"bad-float-{seq}", T)
            elif bad_kind == "naive_date":
                with self.assertRaises(o.ValidationError):
                    l.pay_performed_work_cash(100, f"bad-date-{seq}", datetime(2026, 12, 20, 12, 0))
            elif bad_kind == "changed_key":
                with self.assertRaises(o.DuplicateKeyConflict):
                    l.receive_inventory_value("m", "1", 1001, "base-key", T)
            elif bad_kind == "over_issue":
                avail = cur["inventory"].get("m", {"qtyMicro": 0})["qtyMicro"]
                with self.assertRaises(o.ValidationError):
                    l.issue_to_workshop("m", _qty_from_micro(avail + 1), f"bad-overissue-{seq}", T)
            else:
                remaining = contract - cur["cash"]["receivedKopecks"]
                with self.assertRaises(o.OverpaymentError):
                    l.receive_customer_cash(remaining + 1, f"bad-overpay-{seq}", T)
            self.assertEqual(l.snapshot(), before_bad)
            self.assertEqual(len(l.events), events_before_bad)
        rebuilt = o.ProjectLedger.replay_from_journal(l.journal(), l.project_id, l.contract_amount)
        self.assertEqual(rebuilt.snapshot(), l.snapshot())


class Plan4FinalDesignTests(unittest.TestCase):
    """ORT-36..ORT-42 for PLAN.4 final design readiness."""

    def test_ORT36_multiple_partial_acts_per_one_obligation_with_allocations(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        # One contractual obligation ob1, two acceptance allocations for its two partial acts.
        l.incur_performed_work_cost("installation", o.kopecks("90000.00"), "cost-a1", T,
                                    obligation_id="ob1", allocation_id="alloc-a1")
        l.incur_performed_work_cost("installation", o.kopecks("150000.00"), "cost-a2", T,
                                    obligation_id="ob1", allocation_id="alloc-a2")
        l.recognize_acceptance_act("a1", o.kopecks("200000.00"), T, obligation_id="ob1", allocation_id="alloc-a1")
        s1 = l.snapshot()
        self.assertEqual(s1["recognizedDirectCostKopecks"], o.kopecks("90000.00"))
        self.assertEqual(s1["wipCostKopecks"], o.kopecks("150000.00"))
        self.assertEqual(s1["actResults"]["a1"]["grossProfitKopecks"], o.kopecks("110000.00"))
        self.assertEqual(s1["actResults"]["a1"]["grossMarginPercent"], 55)
        l.recognize_acceptance_act("a2", o.kopecks("300000.00"), T, obligation_id="ob1", allocation_id="alloc-a2")
        s2 = l.snapshot()
        self.assertEqual(s2["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s2["recognizedDirectCostKopecks"], o.kopecks("240000.00"))
        self.assertEqual(s2["wipCostKopecks"], 0)
        self.assertEqual(s2["actResults"]["a2"]["grossProfitKopecks"], o.kopecks("150000.00"))
        self.assertEqual(s2["actResults"]["a2"]["grossMarginPercent"], 50)
        self.assertEqual(l.signed_acts["a1"]["obligationId"], "ob1")
        self.assertEqual(l.signed_acts["a2"]["obligationId"], "ob1")
        self.assertEqual(l.signed_acts["a1"]["allocationId"], "alloc-a1")
        self.assertEqual(l.signed_acts["a2"]["allocationId"], "alloc-a2")

    def test_ORT37_act_then_full_payment_then_single_bonus_accrual(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        before = l.snapshot()
        self.assertEqual(before["recognizedDirectCostKopecks"], 0)
        self.assertEqual(before["customerAdvancesKopecks"], 0)
        self.assertEqual(before["earnedReceivableKopecks"], 0)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        after = l.snapshot()
        self.assertEqual(after["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        self.assertEqual(after["accruedLiabilityKopecks"], o.kopecks("25000.00"))
        self.assertEqual(after["actResults"]["act"]["recognizedCostKopecks"], o.kopecks("25000.00"))
        # replay same event id is idempotent; a second distinct bonus event is rejected
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        self.assertEqual(l.snapshot(), after)
        with self.assertRaises(o.DuplicateKeyConflict):
            l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus-again", T)
        self.assertEqual(l.snapshot(), after)
        self.assertEqual(after["cash"]["receivedKopecks"], o.kopecks("500000.00"))

    def test_ORT38_full_payment_then_act_then_single_bonus_accrual(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("500000.00"), "prepay-full", T)
        self.assertEqual(l.snapshot()["customerAdvancesKopecks"], o.kopecks("500000.00"))
        self.assertEqual(l.snapshot()["revenueRecognizedKopecks"], 0)
        with self.assertRaises(o.PolicyError):
            l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "too-early", T)
        self.assertEqual(l.snapshot()["recognizedDirectCostKopecks"], 0)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        s_act = l.snapshot()
        self.assertEqual(s_act["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s_act["customerAdvancesKopecks"], 0)
        self.assertEqual(s_act["earnedReceivableKopecks"], 0)
        self.assertEqual(s_act["recognizedDirectCostKopecks"], 0)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        after = l.snapshot()
        self.assertEqual(after["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        self.assertEqual(after["accruedLiabilityKopecks"], o.kopecks("25000.00"))
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        self.assertEqual(l.snapshot(), after)
        with self.assertRaises(o.DuplicateKeyConflict):
            l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus-again", T)
        self.assertEqual(l.snapshot(), after)

    def test_ORT39_opening_receivable_is_not_new_revenue(self):
        l = ledger()
        opening = o.kopecks("100000.00")
        l.import_opening_earned_receivable(opening, "opening-ar", T)
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], 0)
        self.assertEqual(s["earnedReceivableKopecks"], opening)
        self.assertEqual(s["openingReceivableKopecks"], opening)
        self.assertEqual(s["openingBalanceEquityKopecks"], opening)
        self.assertEqual(s["cash"]["receivedKopecks"], 0)
        l.receive_customer_cash(opening, "settle-opening", T)
        after = l.snapshot()
        self.assertEqual(after["revenueRecognizedKopecks"], 0)
        self.assertEqual(after["earnedReceivableKopecks"], 0)
        self.assertEqual(after["openingReceivableKopecks"], 0)
        self.assertEqual(after["cash"]["receivedKopecks"], opening)
        self.assertEqual(after["openingBalanceEquityKopecks"], opening)
        # opening receivable import replay is idempotent
        l.import_opening_earned_receivable(opening, "opening-ar", T)
        self.assertEqual(l.snapshot(), after)

    def test_ORT40_performed_work_accrual_and_partial_settlement(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.incur_performed_work_cost("delivery", o.kopecks("10000.00"), "delivery", T)
        s = l.snapshot()
        self.assertEqual(s["recognizedDirectCostKopecks"], o.kopecks("10000.00"))
        self.assertEqual(s["accruedLiabilityKopecks"], o.kopecks("10000.00"))
        self.assertEqual(s["liabilityByEvent"], {"delivery": o.kopecks("10000.00")})
        l.pay_performed_work_cash(o.kopecks("6000.00"), "pay-part", T)
        mid = l.snapshot()
        self.assertEqual(mid["cash"]["spentKopecks"], o.kopecks("6000.00"))
        self.assertEqual(mid["accruedLiabilityKopecks"], o.kopecks("4000.00"))
        self.assertEqual(mid["liabilityByEvent"], {"delivery": o.kopecks("4000.00")})
        self.assertEqual(mid["recognizedDirectCostKopecks"], o.kopecks("10000.00"))
        l.pay_performed_work_cash(o.kopecks("4000.00"), "pay-rest", T)
        end = l.snapshot()
        self.assertEqual(end["cash"]["spentKopecks"], o.kopecks("10000.00"))
        self.assertEqual(end["accruedLiabilityKopecks"], 0)
        self.assertEqual(end["liabilityByEvent"], {})
        self.assertEqual(end["recognizedDirectCostKopecks"], o.kopecks("10000.00"))
        # payment above outstanding accrual is an explicit contractor prepayment asset, not cost
        l.pay_performed_work_cash(o.kopecks("1000.00"), "prepay-worker", T)
        extra = l.snapshot()
        self.assertEqual(extra["contractorPrepaymentKopecks"], o.kopecks("1000.00"))
        self.assertEqual(extra["recognizedDirectCostKopecks"], o.kopecks("10000.00"))

    def test_ORT41_material_suspense_reason_term_and_approved_closure(self):
        l = ledger()
        l.receive_inventory_value("sheet", "30", 1050000, "in", T)
        l.issue_to_workshop("sheet", "30", "issue", T)
        l.consume_workshop_material("sheet", "18", "consume", T)
        due = datetime(2027, 1, 19, 12, 0, tzinfo=UTC)
        l.correct_material_cost_only("consume", "corr", T, "wrong project", "director",
                                     responsible_by="accountant-1", resolution_due_at=due)
        ev = l.events["corr"]
        self.assertEqual(ev.payload["original"], "consume")
        self.assertEqual(ev.payload["reason"], "wrong project")
        self.assertEqual(ev.payload["approvedBy"], "director")
        self.assertEqual(ev.payload["responsibleBy"], "accountant-1")
        self.assertEqual(ev.payload["resolutionDueDate"], "2027-01-19")
        pending = l.snapshot()
        self.assertEqual(pending["materialSuspenseValueKopecks"], 630000)
        self.assertFalse(pending["financialCloseReady"])
        self.assertIn("UNRESOLVED_MATERIAL_SUSPENSE", pending["financialCloseBlockers"])
        with self.assertRaises(o.ValidationError):
            l.close_material_suspense_to_stock("sheet", "8", "bad-close", T, "", "director")
        self.assertEqual(l.snapshot(), pending)
        l.close_material_suspense_to_stock("sheet", "8", "close-1", T, "physical return to stock", "director")
        part = l.snapshot()
        self.assertEqual(part["materialSuspenseValueKopecks"], 350000)
        self.assertEqual(part["materialSuspense"]["sheet"]["qtyMicro"], o.qty_micro("10"))
        self.assertFalse(part["financialCloseReady"])
        self.assertEqual(part["inventoryValueKopecks"], 280000)
        l.close_material_suspense_to_stock("sheet", "10", "close-2", T, "remaining physical return", "director")
        closed = l.snapshot()
        self.assertEqual(closed["materialSuspenseValueKopecks"], 0)
        self.assertEqual(closed["inventoryValueKopecks"], 630000)
        self.assertEqual(closed["workshopWipValueKopecks"], 420000)
        self.assertTrue(closed["financialCloseReady"])
        self.assertEqual(closed["financialCloseBlockers"], [])
        with self.assertRaises(o.ValidationError):
            l.close_material_suspense_to_stock("sheet", "1", "close-too-much", T, "extra", "director")
        self.assertEqual(l.snapshot(), closed)

    def test_ORT42_rounding_allocation_conserves_document_total_and_precision(self):
        self.assertEqual(o.allocate_rounding(100, [1, 1, 1]), [33, 33, 34])
        self.assertEqual(sum(o.allocate_rounding(100, [1, 1, 1])), 100)
        self.assertEqual(o.allocate_rounding(10, [1, 2, 3]), [2, 3, 5])
        self.assertEqual(o.allocate_rounding(2, [1, 1, 1]), [1, 1, 0])
        self.assertEqual(o.allocate_rounding(10, [0, 1, 1]), [0, 5, 5])
        for total, weights in [(101, [1, 1, 1]), (99999, [3, 7, 11, 13]), (1, [1]), (0, [1, 2])]:
            parts = o.allocate_rounding(total, weights)
            self.assertEqual(sum(parts), total)
            self.assertTrue(all(isinstance(x, int) and x >= 0 for x in parts))
        self.assertEqual(o.kopecks("999999999999.99"), 99999999999999)
        with self.assertRaises(o.ValidationError):
            o.allocate_rounding(-1, [1])
        with self.assertRaises(o.ValidationError):
            o.allocate_rounding(10, [0, 0])
        with self.assertRaises(o.ValidationError):
            o.allocate_rounding(10, [1.5, 1])


class FreezeVerifyTests(unittest.TestCase):
    """ORT-43..ORT-48 for G4-FIN-FREEZE-VERIFY."""

    def test_ORT43_two_kopecks_four_lines_nonnegative_rounding(self):
        parts = o.allocate_rounding(2, [1, 1, 1, 1])
        self.assertEqual(parts, [1, 1, 0, 0])
        self.assertEqual(sum(parts), 2)
        self.assertTrue(all(isinstance(x, int) and x >= 0 for x in parts))
        self.assertEqual(o.allocate_rounding(2, [1, 1, 1, 1]), parts)  # deterministic
        self.assertEqual(o.allocate_rounding(3, [1, 1, 1, 1]), [1, 1, 1, 0])

    def test_ORT44_generative_rounding_nonnegative_exact(self):
        import random
        rng = random.Random(20261225)
        for _ in range(1500):
            n = rng.randint(1, 25)
            weights = [rng.randint(0, 20) for _ in range(n)]
            if sum(weights) == 0:
                weights[rng.randrange(n)] = 1
            total = rng.choice([0, 1, 2, 3, rng.randint(0, 200), rng.randint(0, 10 ** 14)])
            parts = o.allocate_rounding(total, weights)
            self.assertEqual(sum(parts), total)
            self.assertEqual(len(parts), n)
            self.assertTrue(all(isinstance(x, int) and x >= 0 for x in parts))
            self.assertEqual(o.allocate_rounding(total, weights), parts)

    def test_ORT45_opening_advance_and_new_act_after_cutover(self):
        l = ledger()
        opening_adv = o.kopecks("350000.00")
        l.import_opening_customer_advance(opening_adv, "opening-advance", T)
        start = l.snapshot()
        self.assertEqual(start["revenueRecognizedKopecks"], 0)
        self.assertEqual(start["cash"]["receivedKopecks"], 0)  # opening cash not new-period receipt
        self.assertEqual(start["customerAdvancesKopecks"], opening_adv)
        self.assertEqual(start["openingCustomerAdvanceKopecks"], opening_adv)
        self.assertEqual(start["openingAdvanceRemainingKopecks"], opening_adv)
        self.assertEqual(start["periodAdvancesReceivedKopecks"], 0)
        self.assertEqual(start["customerCashInvariant"]["differenceKopecks"], 0)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s["earnedReceivableKopecks"], o.kopecks("150000.00"))
        self.assertEqual(s["customerAdvancesKopecks"], 0)
        self.assertEqual(s["openingAdvanceRemainingKopecks"], 0)
        self.assertEqual(s["openingAdvanceAppliedKopecks"], opening_adv)
        self.assertEqual(s["periodAdvancesReceivedKopecks"], 0)
        self.assertEqual(s["cash"]["receivedKopecks"], 0)
        inv = s["customerCashInvariant"]
        self.assertEqual(inv["differenceKopecks"], 0)
        self.assertEqual(inv["cashReceivedPeriodNetKopecks"], 0)
        self.assertEqual(inv["openingCustomerAdvanceKopecks"], opening_adv)
        self.assertEqual(inv["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(inv["newActReceivableKopecks"], o.kopecks("150000.00"))

    def test_ORT46_simultaneous_opening_advances_and_receivable(self):
        l = ledger()
        l.import_opening_earned_receivable(o.kopecks("100000.00"), "opening-ar", T)
        l.import_opening_customer_advance(o.kopecks("50000.00"), "opening-advance", T)
        start = l.snapshot()
        self.assertEqual(start["revenueRecognizedKopecks"], 0)
        self.assertEqual(start["earnedReceivableKopecks"], o.kopecks("100000.00"))
        self.assertEqual(start["openingReceivableKopecks"], o.kopecks("100000.00"))
        self.assertEqual(start["customerAdvancesKopecks"], o.kopecks("50000.00"))
        self.assertEqual(start["openingAdvanceRemainingKopecks"], o.kopecks("50000.00"))
        self.assertEqual(start["cash"]["receivedKopecks"], 0)
        self.assertEqual(start["customerCashInvariant"]["differenceKopecks"], 0)
        l.recognize_acceptance_act("act", o.kopecks("300000.00"), T)
        s = l.snapshot()
        self.assertEqual(s["revenueRecognizedKopecks"], o.kopecks("300000.00"))
        self.assertEqual(s["openingAdvanceAppliedKopecks"], o.kopecks("50000.00"))
        self.assertEqual(s["openingAdvanceRemainingKopecks"], 0)
        self.assertEqual(s["customerAdvancesKopecks"], 0)
        self.assertEqual(s["earnedReceivableKopecks"], o.kopecks("350000.00"))
        self.assertEqual(s["customerCashInvariant"]["differenceKopecks"], 0)
        l.receive_customer_cash(o.kopecks("100000.00"), "collect-opening-ar", T)
        end = l.snapshot()
        self.assertEqual(end["cash"]["receivedKopecks"], o.kopecks("100000.00"))
        self.assertEqual(end["openingReceivableKopecks"], 0)
        self.assertEqual(end["openingReceivableCollectedKopecks"], o.kopecks("100000.00"))
        self.assertEqual(end["earnedReceivableKopecks"], o.kopecks("250000.00"))
        self.assertEqual(end["revenueRecognizedKopecks"], o.kopecks("300000.00"))
        self.assertEqual(end["customerCashInvariant"]["differenceKopecks"], 0)

    def test_ORT47_act_reversal_after_bonus_accrual_keeps_bonus_expense(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        l.pay_performed_work_cash(o.kopecks("25000.00"), "pay-bonus", T)
        before = l.snapshot()
        self.assertEqual(before["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        self.assertEqual(before["accruedLiabilityKopecks"], 0)
        l.reverse_event("acceptance_act:act", "rev-act", T, "correct act", "director")
        after = l.snapshot()
        self.assertEqual(after["revenueRecognizedKopecks"], 0)
        self.assertEqual(after["customerAdvancesKopecks"], o.kopecks("500000.00"))
        self.assertEqual(after["earnedReceivableKopecks"], 0)
        # OWNER FREEZE-04 decision: do not auto-reverse earned/paid bonus or create designer debt.
        self.assertEqual(after["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        self.assertEqual(after["recognizedCostByClass"], {"designer_bonus": o.kopecks("25000.00")})
        self.assertEqual(after["accruedLiabilityKopecks"], 0)
        self.assertEqual(after["cash"]["spentKopecks"], o.kopecks("25000.00"))

    def test_ORT48_customer_refund_after_bonus_paid_keeps_bonus_expense(self):
        l = ledger()
        l.receive_customer_cash(o.kopecks("350000.00"), "adv", T)
        l.recognize_acceptance_act("act", o.kopecks("500000.00"), T)
        l.receive_customer_cash(o.kopecks("150000.00"), "final", T)
        l.incur_performed_work_cost("designer_bonus", o.kopecks("25000.00"), "bonus", T)
        l.pay_performed_work_cash(o.kopecks("25000.00"), "pay-bonus", T)
        l.refund_customer_cash(o.kopecks("500000.00"), "refund-client", T, "client payment returned", "director")
        s = l.snapshot()
        self.assertEqual(s["cash"]["receivedKopecks"], 0)
        self.assertEqual(s["cash"]["refundsKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s["cash"]["spentKopecks"], o.kopecks("25000.00"))
        self.assertEqual(s["revenueRecognizedKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s["earnedReceivableKopecks"], o.kopecks("500000.00"))
        self.assertEqual(s["customerAdvancesKopecks"], 0)
        # No automatic removal of earned/paid bonus and no fabricated designer debt.
        self.assertEqual(s["recognizedDirectCostKopecks"], o.kopecks("25000.00"))
        self.assertEqual(s["recognizedCostByClass"], {"designer_bonus": o.kopecks("25000.00")})
        self.assertEqual(s["accruedLiabilityKopecks"], 0)
        self.assertEqual(s["customerCashInvariant"]["differenceKopecks"], 0)
        self.assertEqual(s["customerCashInvariant"]["cashReceivedPeriodNetKopecks"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
