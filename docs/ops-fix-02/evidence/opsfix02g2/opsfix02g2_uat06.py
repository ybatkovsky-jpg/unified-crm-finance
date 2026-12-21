"""OPS-FIX-01F.1 — one full end-to-end synthetic UAT-06-like procurement cycle.

Only standard HTTP API calls create/mutate business data. SQL is read-only
verification. Runs against isolated migrated clone unified_crm_opsfix01f_uat06.
"""
import json, secrets, sys, time, traceback
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
import concurrent.futures, threading
import psycopg2, psycopg2.extras
import requests

sys.stdout.reconfigure(encoding='utf-8')
ROOT = Path(r'D:\CLAUDE\Project\.crm-monitor'); BASE = 'http://127.0.0.1:3155'; DB = 'unified_crm_uat06_02g2'
FX_PATH = ROOT / 'opsfix02g2-uat06-fixtures.json'; OUT_PATH = ROOT / 'opsfix02g2-uat06-results.json'
CRED = {u['email']: u for u in json.loads((ROOT / 'ops08-stand-credentials.json').read_text(encoding='utf-8-sig'))}
F2 = json.loads((ROOT / 'ops09b-fixtures.json').read_text(encoding='utf-8'))
FIX = json.loads(FX_PATH.read_text(encoding='utf-8')) if FX_PATH.exists() else {}
STAMP = FIX.get('stamp') or (FIX.get('title', '').rsplit(' ', 1)[-1] if FIX.get('title') else None) or (time.strftime('%H%M%S') + secrets.token_hex(2))
FIX['stamp'] = STAMP
env = Path(r'D:\CLAUDE\Project\unified-crm-finance\apps\web\.env').read_text(encoding='utf-8')
raw = __import__('re').search(r'^DATABASE_URL=(.*)$', env, __import__('re').M).group(1).strip().strip('"')
_p = urlsplit(raw); DSN = urlunsplit((_p.scheme, _p.netloc, '/' + DB, _p.query, _p.fragment))
RESULTS = []


def db(sql, params=()):
    c = psycopg2.connect(DSN); c.autocommit = True; c.set_session(readonly=True); cur = c.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    cur.execute(sql, params); rows = [dict(r) for r in cur.fetchall()]; c.close(); return rows


def one(sql, params=()):
    rows = db(sql, params); return rows[0] if rows else None


def save():
    FX_PATH.write_text(json.dumps(FIX, ensure_ascii=False, indent=2, default=str), encoding='utf-8')
    OUT_PATH.write_text(json.dumps({'stamp': STAMP, 'finishedAt': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'checks': RESULTS}, ensure_ascii=False, indent=2, default=str), encoding='utf-8')


def check(step, name, ok, detail, extra=None):
    row = {'step': step, 'name': name, 'ok': bool(ok), 'detail': detail, 'evidence': extra}
    RESULTS.append(row); print(('PASS' if ok else 'FAIL'), step, name, '::', str(detail)[:800], flush=True); save(); return ok


def expect(cond, msg):
    if not cond: raise RuntimeError(msg)


def js(r):
    try: return r.json()
    except Exception: return {}


def login(email):
    s = requests.Session(); r = s.post(BASE + '/api/auth/login', json={'email': email, 'password': CRED[email]['password']}, timeout=30)
    expect(r.status_code == 200, f'login {email} {r.status_code} {r.text[:150]}'); return s


S = {e: login(e) for e in ['admin@local', 'director@local', 'manager-a@local', 'manager-b@local', 'supply@local', 'accountant@local', 'technologist@local']}
AD, SD, MA, MB, SUP, ACC, TECH = [S[e] for e in ['admin@local', 'director@local', 'manager-a@local', 'manager-b@local', 'supply@local', 'accountant@local', 'technologist@local']]
now = lambda: datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def payload():
    return FIX


try:
    # ------------------------------------------------------------------ setup
    if not FIX.get('dealId'):
        title = 'OPS-FIX-01F.1 UAT-06 повтор ' + STAMP
        r = MA.post(BASE + '/api/deals', json={'title': title, 'pipelineId': F2['pipelineId'], 'stageId': F2['stageId'], 'amount': 500000, 'contactId': F2['contactA'], 'description': 'OPS-FIX-01F.1 новый синтетический заказ, полный сквозной сценарий закупок'}, timeout=40); expect(r.status_code == 201, f'deal {r.status_code} {r.text[:300]}'); FIX.update(title=title, dealId=js(r)['data']['id']); save()
        r = MA.post(BASE + f"/api/deals/{FIX['dealId']}/convert-to-project", json={'name': title, 'contactId': F2['contactA']}, timeout=60); expect(r.status_code == 201, f'convert {r.status_code} {r.text[:400]}'); jd = js(r)['data']; print('convert keys', list(jd.keys()), flush=True); FIX['projectId'] = jd['project']['id']; FIX['contractId'] = jd.get('contract', {}).get('id') or jd['project'].get('contractId'); FIX['convertKeys'] = list(jd.keys()); save()
    pid = FIX['projectId']; cid = FIX['contractId']
    # initial state & payment schedule read-only
    proj = one('SELECT id,name,status,"contractAmount","managerId","contractId","dealId" FROM "Project" WHERE id=%s', (pid,)); expect(proj and proj['managerId'] == CRED['manager-a@local']['id'], f'project {proj}')
    # sign contract through API if still draft
    con = one('SELECT status,"signedAt",amount FROM "Contract" WHERE id=%s', (cid,)); expect(con, 'contract missing')
    if con['status'] != 'signed' or not con['signedAt']:
        r = MA.patch(BASE + f'/api/contracts/{cid}', json={'status': 'signed', 'signedAt': now()}, timeout=40); expect(r.status_code == 200, f'sign contract {r.status_code} {r.text[:300]}'); con = one('SELECT status,"signedAt",amount FROM "Contract" WHERE id=%s', (cid,))
    # schedule & prepayment read-only query
    pcols = [x['column_name'] for x in db("SELECT column_name FROM information_schema.columns WHERE table_name='ProjectPayment'")]
    FIX['paymentColumns'] = pcols
    pays = db('SELECT * FROM "ProjectPayment" WHERE "projectId"=%s', (pid,))
    print('project payments', [(str(x.get('id'))[:8], x.get('name'), str(x.get('plannedAmount')), str(x.get('receivedAmount')), x.get('status'), x.get('kind'), x.get('percentage')) for x in pays], flush=True)
    FIX['payments'] = [{k: str(v) if isinstance(v, (Decimal, datetime)) else v for k, v in x.items()} for x in pays]
    # choose the earliest prepayment stage (lowest order/plannedDate/createdAt available)
    # Choose the actual prepayment stage, never rely on unstable DB row order.
    prepay = next((x for x in pays if x.get('paymentType') == 'prepayment'), None); expect(prepay is not None, 'no prepayment schedule'); FIX['prepayId'] = prepay['id']; FIX['prepayPlanned'] = str(prepay['plannedAmount'])
    # record full prepayment via accountant API only if not yet paid
    if Decimal(str(prepay.get('receivedAmount') or 0)) != Decimal(str(prepay['plannedAmount'])):
        r = ACC.post(BASE + f"/api/project-payments/{prepay['id']}/record", json={'amount': float(prepay['plannedAmount']), 'paymentMethod': 'bank', 'transactionDate': now(), 'description': 'OPS-FIX-01F.1 предоплата клиента', 'idempotencyKey': ('OPSFIX01F1-PREPAY-' + STAMP).ljust(24, '0')}, timeout=40); expect(r.status_code == 201, f'prepay {r.status_code} {r.text[:400]}')
    pays2 = db('SELECT * FROM "ProjectPayment" WHERE "projectId"=%s', (pid,)); prepay2 = next(x for x in pays2 if x['id'] == prepay['id'])
    expect(str(prepay2['status']) == 'paid' and Decimal(str(prepay2['receivedAmount'])) == Decimal(str(prepay2['plannedAmount'])), f'prepay not paid {prepay2["status"]} {prepay2["receivedAmount"]}')
    FIX['prepayStatus'] = str(prepay2['status']); FIX['prepayReceived'] = str(prepay2['receivedAmount']); save()
    # new synthetic supplier via standard API
    if not FIX.get('supplierId'):
        sname = 'ООО «OPS-FIX-01F.1 Синтетический Поставщик» ' + STAMP
        r = SUP.post(BASE + '/api/counterparties', json={'name': sname, 'type': 'supplier', 'types': ['materials', 'universal'], 'email': f'opsfix01f1-{STAMP}@example.invalid', 'phone': '+7-000-000-01-01', 'contactPerson': 'Тест OPS-FIX-01F.1', 'address': 'Синтетический адрес OPS-FIX-01F.1', 'notes': 'OPS-FIX-01F.1 synthetic supplier'}, timeout=40); expect(r.status_code == 201, f'supplier {r.status_code} {r.text[:300]}'); FIX['supplierId'] = js(r)['data']['id']; FIX['supplierEmail'] = f'opsfix01f1-{STAMP}@example.invalid'; save()
    supplier = FIX['supplierId']
    # --------------------------------------------------------------- 1 BOM
    if not FIX.get('bomId'):
        names = [('ЛДСП OPSFIX01F1 ' + STAMP, 'OPSFIX01F1-LDSP-' + STAMP, 'Плитные материалы', 30, 'лист', 3500), ('МДФ OPSFIX01F1 ' + STAMP, 'OPSFIX01F1-MDF-' + STAMP, 'Плитные материалы', 10, 'лист', 4500), ('Комплекты фурнитуры OPSFIX01F1 ' + STAMP, 'OPSFIX01F1-HARD-' + STAMP, 'Фурнитура', 20, 'шт', 1200), ('Кромка OPSFIX01F1 ' + STAMP, 'OPSFIX01F1-EDGE-' + STAMP, 'Кромка', 200, 'м', 30)]
        items = [{'rowNumber': i + 1, 'name': n, 'article': a, 'category': c, 'quantity': q, 'unit': u, 'price': p, 'supplierId': supplier, 'isFromWarehouse': False, 'notes': 'OPS-FIX-01F.1 synthetic spec'} for i, (n, a, c, q, u, p) in enumerate(names)]
        r = MA.post(BASE + '/api/bom', json={'projectId': pid, 'items': items}, timeout=40); expect(r.status_code == 201, f'BOM create {r.status_code} {r.text[:500]}'); bd = js(r)['data']; FIX['bomId'] = bd['id']; FIX['bomItems'] = bd.get('items') or bd.get('BOMItem'); save()
    bid = FIX['bomId']; bom_items = FIX['bomItems']; expect(len(bom_items) == 4, f'BOM items {len(bom_items)}')
    # step9 RBAC: upload foreign file by manager-b, manager-a tries to attach to draft BOM ->404 unchanged
    if not FIX.get('foreignFileId'):
        r = MB.post(BASE + '/api/files', files={'file': ('opsfix01f1-foreign-owner-b.txt', ('OPS-FIX-01F.1 foreign-owned file ' + STAMP + '\n').encode(), 'text/plain')}, data={'entityType': 'bom', 'entityId': 'opsfix01f1-' + STAMP}, timeout=40); expect(r.status_code == 201, f'upload foreign {r.status_code} {r.text[:300]}'); FIX['foreignFileId'] = js(r)['data']['id']; save()
    before_bom = one('SELECT "sourceFileId","updatedAt",status FROM "BOM" WHERE id=%s', (bid,)); time.sleep(0.05)
    r = MA.patch(BASE + f'/api/bom/{bid}', json={'sourceFileId': FIX['foreignFileId']}, timeout=40); jr = js(r); after_bom = one('SELECT "sourceFileId","updatedAt",status FROM "BOM" WHERE id=%s', (bid,))
    check('9', 'Привязка чужого файла', r.status_code == 404 and before_bom == after_bom and after_bom['sourceFileId'] is None, f'manager-a PATCH sourceFileId(manager-b file)→HTTP{r.status_code}; BOM sourceFileId/updatedAt unchanged={before_bom==after_bom}; status={after_bom["status"]}', {'response': jr})
    if after_bom['status'] != 'locked':
        r = MA.post(BASE + f'/api/bom/{bid}/lock', timeout=40); expect(r.status_code == 200, f'lock {r.status_code} {r.text[:300]}')
    bom_state = one('SELECT status,"sourceFileId" FROM "BOM" WHERE id=%s', (bid,)); bom_count = one('SELECT count(*) AS n FROM "BOMItem" WHERE "bomId"=%s', (bid,))['n']
    check('1', 'Создание и блокировка BOM', bom_state['status'] == 'locked' and bom_count == 4 and bom_state['sourceFileId'] is None, f'BOM {bid} status=locked, items=4, total={sum(float(i["quantity"])*float(i["price"]) for i in bom_items):.2f}, sourceFileId=null')

    # ----------------------------------------------------------- 2 create PR
    line_items = [{'bomItemId': bi['id'], 'quantity': bi['quantity'], 'price': float(bi['price']), 'available': False, 'availableQty': 0, 'deliveryDays': 0} for bi in bom_items]
    key_main = FIX.get('mainKey') or ('OPSFIX01F1-PR-MAIN-' + STAMP)
    main_body = {'projectId': pid, 'supplierId': supplier, 'idempotencyKey': key_main, 'number': 'OPSFIX01F1-' + STAMP, 'emailTo': FIX['supplierEmail'], 'emailSubject': 'OPS-FIX-01F.1 закупка ' + STAMP, 'emailBody': 'Запрос поставщику OPS-FIX-01F.1', 'notes': 'OPS-FIX-01F.1 full e2e', 'items': line_items}
    if not FIX.get('prId'):
        r = SUP.post(BASE + '/api/purchase-requests', json=main_body, timeout=60); expect(r.status_code == 201, f'PR create {r.status_code} {r.text[:600]}'); pr = js(r)['data']; FIX['prId'] = pr['id']; FIX['prNumber'] = pr.get('number'); FIX['mainKey'] = key_main; save()
    rid = FIX['prId']; pr = one('SELECT id,number,status,"projectId","supplierId" FROM "PurchaseRequest" WHERE id=%s', (rid,)); pritems = db('SELECT id,"bomItemId",quantity,price,"itemStatus" FROM "PurchaseRequestItem" WHERE "requestId"=%s ORDER BY "bomItemId"', (rid,))
    total = sum(Decimal(str(x['quantity'])) * Decimal(str(x['price'])) for x in pritems); d = js(SUP.get(BASE + f'/api/purchase-requests/demand?bomId={bid}'))['data']; dsum = sum(x['reserved'] for x in d['items'])
    check('2', 'Создание закупочной заявки', pr is not None and len(pritems) == 4 and total == Decimal('180000.00') and not d['overAllocated'] and all(abs(x['remaining']) < 1e-9 and x['demand'] == x['reserved'] for x in d['items']), f'HTTP201 PR {rid} {pr["number"]} status={pr["status"]}; items=4 total={total}; demand all remaining0; reserved total={dsum}', {'demand': d})

    # ------------------------------------------- 3 duplicate and concurrent
    before_cnt = one('SELECT count(*) AS n FROM "PurchaseRequest" WHERE "projectId"=%s', (pid,))['n']
    seq = SUP.post(BASE + '/api/purchase-requests', json={**main_body, 'idempotencyKey': 'OPSFIX01F1-PR-DUP-' + STAMP, 'number': 'OPSFIX01F1-DUP-' + STAMP}, timeout=40)
    replay = SUP.post(BASE + '/api/purchase-requests', json=main_body, timeout=40)
    barrier = threading.Barrier(2)
    def racer(i):
        s2 = requests.Session(); s2.cookies.update(SUP.cookies); barrier.wait(); return s2.post(BASE + '/api/purchase-requests', json={**main_body, 'idempotencyKey': f'OPSFIX01F1-PR-RACE-{i}-' + STAMP, 'number': f'OPSFIX01F1-RACE-{i}-' + STAMP}, timeout=60)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex: races = list(ex.map(racer, [0, 1]))
    after_cnt = one('SELECT count(*) AS n FROM "PurchaseRequest" WHERE "projectId"=%s', (pid,))['n']; d2 = js(SUP.get(BASE + f'/api/purchase-requests/demand?bomId={bid}'))['data']
    check('3', 'Повторная и конкурентная заявка', seq.status_code == 409 and replay.status_code in (200, 201) and js(replay).get('data', {}).get('id') == rid and [x.status_code for x in races] == [409, 409] and before_cnt == after_cnt == 1 and all(x['remaining'] >= 0 for x in d2['items']) and not d2['overAllocated'], f'new-key repeat→{seq.status_code}; same-key replay→{replay.status_code} sameId={js(replay).get("data",{}).get("id")==rid}; concurrent fresh-key→{[x.status_code for x in races]}; PR count {before_cnt}->{after_cnt}; demand overAllocated={d2["overAllocated"]}')

    # ------------------------------------------------------------- 4 send PR
    if pr['status'] == 'draft':
        r = MA.post(BASE + f'/api/purchase-requests/{rid}/send', timeout=40); expect(r.status_code == 200, f'send {r.status_code} {r.text[:400]}')
    prsent = one('SELECT id,status,"sentAt","emailTo","emailSubject","emailBody" FROM "PurchaseRequest" WHERE id=%s', (rid,)); logs = db('SELECT id,"to","from",direction,"purchaseRequestId","sentAt" FROM "EmailLog" WHERE "purchaseRequestId"=%s', (rid,)); replay_send = MA.post(BASE + f'/api/purchase-requests/{rid}/send', timeout=40)
    check('4', 'Отправка заявки поставщику', prsent['status'] == 'sent' and prsent['sentAt'] is not None and len(logs) == 1 and logs[0]['direction'] == 'outbound' and logs[0]['to'] == FIX['supplierEmail'] and replay_send.status_code == 409, f'status={prsent["status"]} sentAt={prsent["sentAt"]}; outbound EmailLog=1 to={logs[0]["to"] if logs else None} from={logs[0]["from"] if logs else None}; repeated send→{replay_send.status_code}; реальная доставка не заявляется', {'emailLog': logs})

    # ------------------------------------------------------------ 5 invoice
    pm = one('SELECT id FROM "Project" WHERE id=%s', (pid,))
    inv_id = FIX.get('invoiceId')
    if not inv_id:
        invitems_payload = [{'name': bi['name'], 'quantity': bi['quantity'], 'price': float(bi['price'])} for bi in bom_items]
        invnum = 'OPSFIX01F1-INV-' + STAMP
        r = ACC.post(BASE + '/api/invoices', json={'projectId': pid, 'supplierId': supplier, 'purchaseRequestId': rid, 'invoiceNumber': invnum, 'totalAmount': 180000.0, 'dueDate': '2026-12-31', 'notes': 'OPS-FIX-01F.1 synthetic supplier invoice', 'items': invitems_payload}, timeout=40); expect(r.status_code == 201, f'invoice create {r.status_code} {r.text[:500]}'); inv_id = js(r)['data']['id']; FIX['invoiceId'] = inv_id; FIX['invoiceNumber'] = invnum; save()
    det = js(ACC.get(BASE + f'/api/invoices/{inv_id}', timeout=40)).get('data', {}); invitems = det.get('InvoiceItem') or det.get('items') or []; expect(len(invitems) == 4, f'invoice detail items {len(invitems)} keys {list(det)[:20]}')
    byname = {bi['name']: bi for bi in bom_items}
    if det.get('status') == 'received' or any(not x.get('isMatch') for x in invitems):
        for it in invitems:
            rr = ACC.post(BASE + f'/api/invoices/items/{it["id"]}/match', json={'bomItemId': byname[it['name']]['id']}, timeout=40); expect(rr.status_code == 200, f'match {it["name"]} {rr.status_code} {rr.text[:200]}')
        rr = ACC.post(BASE + f'/api/invoices/{inv_id}/recompute', timeout=40); expect(rr.status_code == 200, f'recompute {rr.status_code} {rr.text[:300]}')
    invrow = one('SELECT id,number,"invoiceNumber",status,"totalAmount","purchaseRequestId","projectId","supplierId","paidAt" FROM "Invoice" WHERE id=%s', (inv_id,)); invitems2 = db('SELECT name,quantity,price,"bomItemId","isMatch","totalPrice" FROM "InvoiceItem" WHERE "invoiceId"=%s ORDER BY name', (inv_id,)); itotal = sum(Decimal(str(x['quantity'])) * Decimal(str(x['price'])) for x in invitems2)
    check('5', 'Получение и сопоставление счёта', invrow['status'] == 'verified' and len(invitems2) == 4 and all(x['isMatch'] and x['bomItemId'] for x in invitems2) and itotal == Decimal('180000.00') and invrow['purchaseRequestId'] == rid, f'Invoice {inv_id} {invrow["number"]} status={invrow["status"]}, 4 items matched, total={itotal}, linked PR={invrow["purchaseRequestId"]==rid}', {'invoice': invrow, 'items': invitems2})

    # ----------------------------------------------------- 6 approve invoice
    if invrow['status'] != 'approved':
        r = SD.post(BASE + f'/api/invoices/{inv_id}/approve', timeout=40); expect(r.status_code == 200, f'approve invoice {r.status_code} {r.text[:400]}')
    invrow = one('SELECT id,status,"paidAt" FROM "Invoice" WHERE id=%s', (inv_id,)); check('6', 'Согласование счёта', invrow['status'] == 'approved', f'Invoice status={invrow["status"]} after director approve')

    # ------------------------------------------------------ 7 pay supplier
    txbefore = one('SELECT count(*) AS n FROM "Transaction" WHERE "projectId"=%s', (pid,))['n']; approval_id = FIX.get('approvalId')
    if not approval_id:
        r = ACC.post(BASE + '/api/approvals', json={'type': 'payment', 'entityId': inv_id, 'amount': 180000, 'comment': 'OPS-FIX-01F.1 synthetic invoice payment approval'}, timeout=40); expect(r.status_code == 201, f'approval create {r.status_code} {r.text[:400]}'); approval_id = js(r)['data']['id']; FIX['approvalId'] = approval_id; save()
    ap = one('SELECT id,status,type,"entityId",amount FROM "ApprovalRequest" WHERE id=%s', (approval_id,))
    if ap['status'] != 'approved':
        r = SD.post(BASE + f'/api/approvals/{approval_id}/decide', json={'decision': 'approved', 'comment': 'OPS-FIX-01F.1 payment approved for e2e'}, timeout=40); expect(r.status_code == 200, f'approval decide {r.status_code} {r.text[:400]}')
    if not one('SELECT id,"paidAt" FROM "Invoice" WHERE id=%s', (inv_id,)).get('paidAt'):
        mat = one('SELECT id,name FROM "Category" WHERE name=%s LIMIT 1', ('Материалы',)) or one('SELECT id,name FROM "Category" WHERE name ILIKE %s LIMIT 1', ('%Материал%',)); expect(mat is not None, 'materials category not found'); FIX['categoryId'] = mat['id']
        paykey = 'OPSFIX01F1-PAY-' + STAMP
        paybody = {'amount': 180000, 'date': now(), 'categoryId': mat['id'], 'description': 'OPS-FIX-01F.1 оплата поставщику по счёту ' + inv_id, 'idempotencyKey': paykey}
        r = ACC.post(BASE + f'/api/invoices/{inv_id}/pay', json=paybody, timeout=60); expect(r.status_code == 200, f'pay {r.status_code} {r.text[:500]}'); FIX['paymentKey'] = paykey; save()
    invpaid = one('SELECT id,status,"paidAt","totalAmount" FROM "Invoice" WHERE id=%s', (inv_id,)); tx = db('SELECT id,type,status,amount,"projectId","invoiceId",source,"createdBy","externalId" FROM "Transaction" WHERE "invoiceId"=%s ORDER BY "createdAt"', (inv_id,))
    # same-key replay must not add money; then a fresh-key payment must fail because invoice paid
    try:
        same = ACC.post(BASE + f'/api/invoices/{inv_id}/pay', json={'amount': 180000, 'date': now(), 'categoryId': FIX['categoryId'], 'description': 'OPS-FIX-01F.1 replay same key', 'idempotencyKey': FIX['paymentKey']}, timeout=40)
    except Exception: same = None
    dupkey = ACC.post(BASE + f'/api/invoices/{inv_id}/pay', json={'amount': 180000, 'date': now(), 'categoryId': FIX['categoryId'], 'idempotencyKey': 'OPSFIX01F1-PAY-DUPLICATE-' + STAMP}, timeout=40)
    tx2 = db('SELECT id,type,status,amount,source FROM "Transaction" WHERE "invoiceId"=%s ORDER BY "createdAt"', (inv_id,))
    txallafter = db('SELECT id,type,status,amount,source FROM "Transaction" WHERE "projectId"=%s ORDER BY "createdAt"', (pid,))
    ok7 = invpaid['status'] == 'approved' and invpaid['paidAt'] is not None and len(tx) == 1 and tx[0]['type'] == 'expense' and tx[0]['status'] == 'confirmed' and Decimal(str(tx[0]['amount'])) == Decimal('180000.00') and tx[0]['source'] == 'invoice_payment' and tx[0]['invoiceId'] == inv_id and tx[0]['projectId'] == pid and len(tx2) == 1 and dupkey.status_code == 409 and txbefore == 1 and len(txallafter) == 2 and sorted(x['type'] for x in txallafter) == ['expense', 'income']
    check('7', 'Оплата поставщику', ok7, f'Invoice paidAt={invpaid["paidAt"]}; ровно1 expense Transaction confirmed amount={tx[0]["amount"] if tx else None}, source={tx[0]["source"] if tx else None}, createdBy={tx[0]["createdBy"] if tx else None}; project transactions before={txbefore} (income prepay), after={len(txallafter)} (types={[x["type"] for x in txallafter]}); invoices with payment={len(tx)}; fresh-key repeat→{dupkey.status_code}; same-key replayHTTP={getattr(same,"status_code",None) if same is not None else "error"}', {'invoiceTransactions': tx, 'projectTransactionsAfter': txallafter})

    # ----------------------------------------------------- 8 finance oracle
    fr = ACC.get(BASE + f'/api/projects/{pid}/finances', timeout=40); fin = js(fr).get('data', {}); expected_prepay = Decimal(str(FIX['prepayReceived'])); expected_recv = Decimal(str(proj['contractAmount'])) - expected_prepay
    got = {k: fin.get(k) for k in ['received', 'spent', 'receivable', 'cashResult', 'payable', 'result']}; res = fin.get('result') or {}
    ok8 = fr.status_code == 200 and Decimal(str(fin.get('received'))) == expected_prepay and Decimal(str(fin.get('spent'))) == Decimal('180000') and Decimal(str(fin.get('receivable'))) == expected_recv and Decimal(str(fin.get('cashResult'))) == expected_prepay - Decimal('180000') and Decimal(str(fin.get('payable'))) == 0 and Decimal(str(res.get('profit'))) == expected_prepay - Decimal('180000') and int(res.get('margin')) == 49
    check('8', 'Проверка финансового оракула', ok8, f'HTTP{fr.status_code}; received={fin.get("received")} spent={fin.get("spent")} receivable={fin.get("receivable")} cashResult={fin.get("cashResult")} payable={fin.get("payable")} profit={res.get("profit")} margin={res.get("margin")}; expected received={expected_prepay}, spent=180000, receivable={expected_recv}, profit={expected_prepay-180000}', {'finance': got})

    # --------------------------------------------------- 10 final integrity
    pc = one('SELECT count(*) AS n FROM "BOM" WHERE "projectId"=%s', (pid,))['n']; bic = one('SELECT count(*) AS n FROM "BOMItem" WHERE "bomId"=%s', (bid,))['n']; prc = db('SELECT id,status FROM "PurchaseRequest" WHERE "projectId"=%s', (pid,)); pic = one("SELECT count(*) AS n FROM \"PurchaseRequestItem\" i JOIN \"PurchaseRequest\" r ON r.id=i.\"requestId\" WHERE r.\"projectId\"=%s", (pid,))['n']; prstat = db('SELECT status,count(*) AS n FROM "PurchaseRequestItem" i JOIN "PurchaseRequest" r ON r.id=i."requestId" WHERE r."projectId"=%s GROUP BY status', (pid,)); invc = db('SELECT id,status,"paidAt" FROM "Invoice" WHERE "projectId"=%s', (pid,)); iic = one('SELECT count(*) AS n FROM "InvoiceItem" ii JOIN "Invoice" i ON i.id=ii."invoiceId" WHERE i."projectId"=%s AND ii."isMatch"=true', (pid,))['n']; apc = db('SELECT id,status,type,amount FROM "ApprovalRequest" WHERE "entityId"=%s', (inv_id,)); txc = db('SELECT id,type,status,amount,source FROM "Transaction" WHERE "projectId"=%s ORDER BY "createdAt"', (pid,)); wic = one('SELECT count(*) AS n FROM "WarehouseItem" WHERE name LIKE %s', ('%OPSFIX01F1 ' + STAMP + '%',))['n']; wtc = one("SELECT count(*) AS n FROM \"WarehouseTransaction\" t WHERE t.\"projectId\"=%s", (pid,))['n']; wrc = one("SELECT count(*) AS n FROM \"WarehouseReservation\" r WHERE r.\"projectId\"=%s", (pid,))['n']; elc = one('SELECT count(*) AS n FROM "EmailLog" WHERE "projectId"=%s', (pid,))['n']; idem = one('SELECT count(*) AS n FROM "PurchaseRequestIdempotency" WHERE "projectId"=%s', (pid,))['n']; duppr = one('SELECT count(*) AS n FROM (SELECT "requestId","bomItemId",count(*) FROM "PurchaseRequestItem" WHERE "requestId"=%s GROUP BY 1,2 HAVING count(*)>1) d', (rid,))['n']
    orderedcnt = one("SELECT count(*) AS n FROM \"PurchaseRequestItem\" i JOIN \"PurchaseRequest\" r ON r.id=i.\"requestId\" WHERE r.\"projectId\"=%s AND i.\"itemStatus\"='ordered'", (pid,))['n']
    ok10 = pc == 1 and bic == 4 and len(prc) == 1 and prc[0]['status'] == 'sent' and pic == 4 and orderedcnt == 4 and len(invc) == 1 and invc[0]['status'] == 'approved' and invc[0]['paidAt'] is not None and iic == 4 and len(apc) == 1 and apc[0]['type'] == 'payment' and apc[0]['status'] == 'approved' and len(txc) == 2 and {x['type'] for x in txc} == {'income', 'expense'} and abs(sum(Decimal(str(x['amount'])) if x['type'] == 'income' else -Decimal(str(x['amount'])) for x in txc) - (expected_prepay - Decimal('180000'))) < Decimal('0.001') and wic == 0 and wtc == 0 and wrc == 0 and elc == 1 and idem == 1 and duppr == 0
    check('10', 'Итоговая проверка всех связанных записей', ok10, f'BOM1 items4; PR count1 status={prc[0]["status"] if prc else None}, request items4 ordered={orderedcnt}, duplicate lines={duppr}, idempotency rows={idem}; Invoice1 approved/paid, matched items={iic}; ApprovalRequest payment={len(apc)} approved; Transactions project={[(x["type"],x["status"],str(x["amount"]),x["source"]) for x in txc]}; WarehouseItem={wic} WarehouseTransaction={wtc} WarehouseReservation={wrc}; EmailLog={elc}', {'pr': prc, 'invoice': invc, 'approvals': apc, 'transactions': txc})

    print('SUMMARY', sum(1 for x in RESULTS if x['ok']), '/', len(RESULTS), flush=True)
except Exception as e:
    print('FATAL', repr(e), traceback.format_exc(), flush=True); check('FATAL', 'execution error', False, repr(e) + ' ' + traceback.format_exc().splitlines()[-2]); raise
finally:
    save()
    for nm, sess in zip(['admin', 'director', 'manager-a', 'manager-b', 'supply', 'accountant', 'technologist'], [AD, SD, MA, MB, SUP, ACC, TECH]):
        try: sess.post(BASE + '/api/auth/logout', timeout=10)
        except Exception: pass
