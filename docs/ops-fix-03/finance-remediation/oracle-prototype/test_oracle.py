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


if __name__ == "__main__":
    unittest.main(verbosity=2)
