"""Pure tests for G4-01B.1A diagnostics oracle (no DB/server)."""
import sys
from datetime import datetime, timezone
from decimal import Decimal
sys.path.insert(0, r'D:\CLAUDE\Project\unified-crm-finance\apps\web\scripts')
import g4_financial_oracle as o

T = datetime(2026, 1, 1, tzinfo=timezone.utc)

def op(i, typ, amount, source='manual', invoiceId=None, externalId=None, date=T, projectId='p'):
    return {'id': i, 'type': typ, 'amount': Decimal(str(amount)), 'date': date,
            'invoiceId': invoiceId, 'externalId': externalId, 'projectId': projectId,
            'source': source, 'status': 'confirmed'}

def invoice(status='approved', paidAt=None, total='180000', items=None, id='inv1'):
    return {'id': id, 'status': status, 'totalAmount': Decimal(total), 'paidAt': paidAt,
            'InvoiceItem': items or []}

def issue(id='out1', qty='30', unit='3500', bom='b1', bomPrice='3500', date=T):
    return {'id': id, 'bomItemId': bom, 'quantity': Decimal(qty),
            'unitCost': None if unit is None else Decimal(unit),
            'bomPrice': None if bomPrice is None else Decimal(bomPrice),
            'createdAt': date, 'warehouseItemId': 'w1', 'name': 'x', 'unit': 'шт'}

def raw(ops=None, invs=None, issues=None, dels=None, insts=None, bonus=None):
    return {'operations': ops or [], 'invoices': invs or [], 'warehouse_issues': issues or [],
            'deliveries': dels or [], 'installations': insts or [], 'designer_bonus': bonus}

def api_from(computed):
    return {
        'income': float(computed['income']), 'expense': float(computed['expense']),
        'profit': float(computed['profit']), 'margin': int(computed['margin']),
        'transactionCount': int(computed['transactionCount']),
        'expenseBreakdown': {k: float(v) for k, v in computed['expenseBreakdown'].items()},
        'warehouseIssues': [
            {'id': x['id'], 'quantity': float(x['quantity']),
             'unitCost': None if x['unitCost'] is None else float(x['unitCost']),
             'amount': float(x['amount'])}
            for x in computed['warehouseIssues']
        ],
    }

base_ops = [op('inc', 'income', 350000, source='project_payment')]

# 1. unpaid fully covered -> material recognised 0, outstanding 180k
r = o.current_formula(raw(base_ops, [invoice(items=[{'bomItemId': 'b1', 'quantity': 30}])], [issue()]))
assert r['expenseBreakdown']['warehouseMaterials'] == 0 and r['expenseBreakdown']['ledger'] == 0
assert r['expenseBreakdown']['invoiceFallback'] == 0

# 2. partially covered issue -> exact residual cost 18 * 3500 = 63000
r = o.current_formula(raw(base_ops, [invoice(items=[{'bomItemId': 'b1', 'quantity': 12}])], [issue()]))
assert r['expenseBreakdown']['warehouseMaterials'] == Decimal('63000'), r
assert r['expenseBreakdown']['ledger'] == 0
assert Decimal(r['warehouseIssues'][0]['quantity']) == Decimal('18')

# 3. cancelled invoice does not cover warehouse write-off -> full 180000
r = o.current_formula(raw(base_ops, [invoice(status='cancelled', items=[{'bomItemId': 'b1', 'quantity': 30}])], [issue()]))
assert r['expenseBreakdown']['warehouseMaterials'] == Decimal('105000'), r

# 4. partial payment ledger only; full payment control
r = o.current_formula(raw(base_ops + [op('e1', 'expense', 100000, source='invoice_payment', invoiceId='inv1')], [invoice(items=[{'bomItemId': 'b1', 'quantity': 30}])], [issue()]))
assert r['expenseBreakdown']['ledger'] == 100000 and r['expenseBreakdown']['warehouseMaterials'] == 0
r = o.current_formula(raw(base_ops + [op('e1', 'expense', 100000, source='invoice_payment', invoiceId='inv1'), op('e2', 'expense', 80000, source='invoice_payment', invoiceId='inv1')], [invoice(items=[{'bomItemId': 'b1', 'quantity': 30}], paidAt=T)], [issue()]))
assert r['expenseBreakdown']['ledger'] == 180000 and r['expenseBreakdown']['invoiceFallback'] == 0

# 5. delivery fallback vs manual payout vs specialized source
d = {'id': 'd1', 'status': 'delivered', 'cost': Decimal('10000'), 'actualDate': T, 'invoiceId': None}
r = o.current_formula(raw([op('inc', 'income', 500000, source='project_payment')], dels=[d]))
assert r['expenseBreakdown']['delivery'] == 10000 and r['expense'] == 10000
r = o.current_formula(raw([op('inc', 'income', 500000, source='project_payment'), op('m1', 'expense', 10000, source='manual')], dels=[d]))
assert r['expenseBreakdown']['ledger'] == 10000 and r['expenseBreakdown']['delivery'] == 10000 and r['expense'] == 20000
r = o.current_formula(raw([op('inc', 'income', 500000, source='project_payment'), op('m1', 'expense', 10000, source='delivery_cost', externalId='d1')], dels=[d]))
assert r['expenseBreakdown']['ledger'] == 10000 and r['expenseBreakdown']['delivery'] == 0 and r['expense'] == 10000

# 6. installation and bonus fallback, manual double
ins = {'id': 'i1', 'status': 'completed', 'cost': Decimal('25000'), 'actualEndDate': T}
bon = {'id': 'b1', 'status': 'paid', 'amount': Decimal('25000'), 'paidAt': T}
r = o.current_formula(raw([op('inc', 'income', 500000, source='project_payment')], insts=[ins], bonus=bon))
assert r['expenseBreakdown']['installation'] == 25000 and r['expenseBreakdown']['designerBonus'] == 25000 and r['expense'] == 50000
r = o.current_formula(raw([op('inc', 'income', 500000, source='project_payment'), op('m2', 'expense', 25000), op('m3', 'expense', 25000)], insts=[ins], bonus=bon))
assert r['expenseBreakdown']['installation'] == 25000 and r['expenseBreakdown']['ledger'] == 50000 and r['expense'] == 100000

# 7. strict API schema: missing required component with expected zero MUST raise
computed = o.current_formula(raw(base_ops))
api_ok = api_from(computed)
assert o.compare_api_result(api_ok, computed)['exactMatch'] is True
for field in ('income', 'expense', 'profit', 'margin', 'transactionCount', 'expenseBreakdown', 'warehouseIssues'):
    bad = dict(api_ok)
    bad.pop(field)
    try:
        o.compare_api_result(bad, computed)
        raise AssertionError('missing field accepted: ' + field)
    except o.OracleSchemaError:
        pass
for field in ('ledger', 'invoiceFallback', 'delivery', 'installation', 'designerBonus', 'warehouseMaterials'):
    bad = dict(api_ok)
    bad['expenseBreakdown'] = dict(api_ok['expenseBreakdown']); bad['expenseBreakdown'].pop(field)
    try:
        o.compare_api_result(bad, computed)
        raise AssertionError('missing breakdown accepted: ' + field)
    except o.OracleSchemaError:
        pass
for badval in (None, float('nan'), float('inf'), '0', True):
    bad = dict(api_ok); bad['expense'] = badval
    try:
        o.compare_api_result(bad, computed)
        raise AssertionError('bad money accepted: ' + repr(badval))
    except o.OracleSchemaError:
        pass

# 8. one kopeck difference is detected and stops via ensure_exact_match
bad = dict(api_ok); bad['expense'] = float(Decimal(str(api_ok['expense'])) + Decimal('0.01'))
cmp = o.compare_api_result(bad, computed)
assert cmp['exactMatch'] is False and any(d['field'] == 'expense' for d in cmp['differences'])
try:
    o.ensure_exact_match(cmp)
    raise AssertionError('expected OracleMismatch')
except o.OracleMismatch:
    pass
# transactionCount / warehouseIssues details compared
bad = dict(api_ok); bad['transactionCount'] = api_ok['transactionCount'] + 1
assert o.compare_api_result(bad, computed)['exactMatch'] is False
partial = o.current_formula(raw(base_ops, [invoice(items=[{'bomItemId': 'b1', 'quantity': 12}])], [issue()]))
api_partial = api_from(partial)
assert o.compare_api_result(api_partial, partial)['exactMatch'] is True
bad = dict(api_partial); bad['warehouseIssues'] = [dict(api_partial['warehouseIssues'][0], amount=63000.01)]
assert o.compare_api_result(bad, partial)['exactMatch'] is False

# 9. hypothesis refutation is a diagnostic result, not an exception
assert o.classify_hypothesis(False) == 'HYPOTHESIS_REFUTED'
assert o.classify_hypothesis(True) == 'HYPOTHESIS_CONFIRMED'

# 10. cash/API field reconciliation exact and detects one kopeck mismatch
api = {
    'contractAmount': 500000, 'received': 350000, 'spent': 0, 'cashResult': 350000,
    'payable': 180000, 'receivable': 150000, 'overpayment': 0,
}
raw_cash = raw(base_ops, [invoice(items=[{'bomItemId': 'b1', 'quantity': 30}])], [issue()])
cash = o.reconcile_cash_fields(api, raw_cash)
assert cash['exactMatch'] is True, cash
badapi = dict(api); badapi['cashResult'] = 349999.99
assert o.reconcile_cash_fields(badapi, raw_cash)['exactMatch'] is False
# overpayment and cancelled invoice payable
api2 = dict(api, received=500000, cashResult=500000, receivable=0, overpayment=0, payable=0)
raw2 = raw(base_ops + [op('inc2', 'income', 150000, source='project_payment')], [invoice(status='cancelled')])
assert o.reconcile_cash_fields(api2, raw2)['exactMatch'] is True

print('FINANCIAL_ORACLE_EXTENDED_TESTS_PASS')
