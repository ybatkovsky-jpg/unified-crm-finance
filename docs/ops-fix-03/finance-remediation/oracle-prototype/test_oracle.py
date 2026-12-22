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


if __name__ == "__main__":
    unittest.main(verbosity=2)
