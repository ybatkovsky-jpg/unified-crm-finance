"""F validation live harness; separate fresh D8 clone, loopback only."""
import os, re, uuid, subprocess, time
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor
import requests, psycopg2
from psycopg2 import sql
assert __debug__
e=os.environ
dsn=e["OPS03E_DSN"]
u=urlsplit(dsn)
assert u.hostname=="127.0.0.1" and u.path=="/unified_crm_03e_verify" and not u.query and not u.fragment
origin=e["OPS03E_ORIGIN"]
assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}",origin)
assert subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()==e["OPS03E_SHA"]
db=psycopg2.connect(dsn)
db.set_session(readonly=True,autocommit=True)
def rows(q,args=()):
    with db.cursor() as c:
        c.execute(q,args)
        return c.fetchall()
assert rows("select current_database()")==[("unified_crm_03e_verify",)]
def req(s,m,p,b=None,code=200):
    r=s.request(m,origin+p,json=b,headers={"Origin":origin},timeout=30,allow_redirects=False)
    print(m,p,r.status_code,flush=True)
    if code is not None: assert r.status_code==code,(p,r.status_code,code)
    return r
def login(prefix,role):
    s=requests.Session()
    s.trust_env=False
    user=req(s,"POST","/api/auth/login",dict(email=e[prefix+"_EMAIL"],password=e[prefix+"_PASSWORD"])).json()["user"]
    assert set(user["roleCodes"])=={role}, "Use single-role synthetic accounts"
    return s
def key(): return str(uuid.uuid4())
def snapshot():
    return [rows('SELECT to_jsonb(t)::text FROM "'+t+'" t ORDER BY 1') for t in ("WarehouseItem","WarehouseTransaction","WarehouseReservation","WarehouseOperationIdempotency","Production","ProductionStage","ProductionHistory","ProductionCancellation","ProductionWorkflowOutbox","ProductionMaterialAllocation","ProductionMaterialAllocationHistory","ProductionMail","ProductionMailAttachment","PurchaseRequest","PurchaseRequestItem")]
# Real protocol roundtrip against the isolated local fixture only.
for name,value in {
    "PRODUCTION_MAIL_LOCAL_TEST":"1",
    "PRODUCTION_MAIL_SMTP_HOST":"127.0.0.1",
    "PRODUCTION_MAIL_IMAP_HOST":"127.0.0.1",
    "PRODUCTION_MAIL_SMTP_PORT":"2525",
    "PRODUCTION_MAIL_IMAP_PORT":"2993",
    "PRODUCTION_MAIL_ADDRESS":"factory@example.test",
    "PRODUCTION_MAIL_USER":"e4",
    "PRODUCTION_MAIL_PASSWORD":"e4-local-only",
}.items():
    assert e.get(name)==value, "Unsafe or missing loopback configuration: "+name
assert e["DATABASE_URL"]==dsn
assert origin=="http://127.0.0.1:3173"
def reject(session,method,path,body,code=400):
    before=snapshot()
    response=req(session,method,path,body,code)
    payload=response.json()
    message=payload.get("message") or payload.get("error")
    assert isinstance(message,str) and message.strip(), payload
    assert snapshot()==before, ("rejected mutation changed persisted state",path,body)
    print("F_DENIAL",code,message,flush=True)
def get(session,path):
    return req(session,"GET",path).json()["data"]
try:
    a=login("ADMIN","admin")
    m=login("OPS03E_M","manager_designer")
    supply=login("OPS03E_S","supply")
    collection="/api/projects/"+e["OPS03E_PROJECT_ID"]+"/productions"
    base=dict(title="F validation "+key(),type="PLATE",materialMode="our_materials",partnerId=e["OPS03E_PARTNER_ID"],idempotencyKey=key())
    invalid=["2026-02-29","1900-02-29","2028-04-31","2028-13-01","2028-01-01T00:00:00Z","2028-01-01T00:00:00+10:00",42,True,{},[]]
    for value in invalid:
        reject(a,"POST",collection,dict(base,plannedEndDate=value))
    reject(a,"POST",collection,dict(base,plannedStartDate="2028-03-01",plannedEndDate="2028-02-29"))
    command=dict(base,plannedStartDate="2028-02-01",plannedEndDate="2028-02-29")
    pid=req(a,"POST",collection,command,201).json()["data"]["id"]
    path="/api/productions/"+pid
    assert get(a,path)["plannedEndDate"]=="2028-02-29T00:00:00.000Z"
    before=snapshot()
    replay=req(a,"POST",collection,command,code=None)
    assert replay.status_code in (200,201) and replay.json()["data"]["id"]==pid
    assert snapshot()==before
    for value in invalid:
        reject(a,"PATCH",path,dict(plannedEndDate=value))
    reject(a,"PATCH",path,dict(plannedEndDate="2028-01-31"))
    req(m,"PATCH",path,dict(plannedEndDate="2028-03-01"))
    assert get(a,path)["plannedEndDate"]=="2028-03-01T00:00:00.000Z"
    req(m,"PATCH",path,dict(plannedEndDate=None))
    assert get(a,path)["plannedEndDate"] is None
    req(m,"PATCH",path,dict(plannedEndDate=""))
    assert get(a,path)["plannedEndDate"] is None
    print("F_DATE_CREATE_PATCH_REPLAY_PASS")
    for partner in [" ", "missing-"+key()]:
        reject(a,"POST",collection,dict(base,partnerId=partner,idempotencyKey=key()))
    print("F_CREATE_PARTNER_REFERENCE_PASS")
    for body in [{},{"notes":"valid","id":"spoof"},{"notes":"valid","attributes":[]},{"notes":"valid","attributes":None},{"notes":"valid","status":None},{"notes":"valid","partnerId":" "},{"notes":"valid","partnerId":"missing-"+key()},{"progress":101},{"progress":-1},{"progress":"12"}]:
        reject(a,"PATCH",path,body)
    req(a,"PATCH",path,dict(progress=12.5))
    assert get(a,path)["progress"]==12.5
    print("F_FIELDS_PRODUCTION_ATOMIC_PASS")
    mail=path+"/mail"
    req(supply,"POST",mail,dict(action="send",requestId=key(),note="F synthetic"),201)
    req(supply,"POST",mail,dict(action="sync"))
    assert any(x["direction"]=="incoming" for x in get(a,mail)["messages"])
    for value in invalid+[None,"","2028-01-31"]:
        reject(supply,"POST",mail,dict(action="confirm-date",date=value))
    req(supply,"POST",mail,dict(action="confirm-date",date="2028-02-29"))
    assert get(a,path)["plannedEndDate"]=="2028-02-29T00:00:00.000Z"
    print("F_DATE_MAIL_PARITY_PASS")
    stage=get(a,path+"/stages")[0]
    sp="/api/stages/"+stage["id"]
    for body in [{},{"status":None},{"status":""},{"status":False},{"status":"completed","completedAt":""},{"status":"completed","startDate":"2028-03-01","completedAt":"2028-02-29"},{"status":"active","completedAt":"2028-02-29"},{"notes":"valid","id":"spoof"}]:
        reject(a,"PATCH",sp,body)
    req(a,"PATCH",sp,dict(status="active"))
    req(a,"PATCH",sp,dict(status="completed"))
    saved=get(a,sp)
    assert saved["status"]=="completed" and saved["completedAt"]
    print("F_FIELDS_STAGE_ATOMIC_PASS")
    reject(m,"PATCH",path,dict(plannedEndDate="2028-03-02",materialsReceived=True),403)
    print("F_E_AUTH_ATOMIC_PASS")
    for value in [0,-1,0.0000001,1e12,"1",True,None,{}]:
        reject(a,"PUT",path+"/allocation",dict(bomItemId=e["OPS03E_BOM_ITEM_ID"],quantity=value))
        reject(a,"POST",path+"/reserve",dict(bomItemId=e["OPS03E_BOM_ITEM_ID"],warehouseItemId=e["OPS03E_STOCK_ID"],quantity=value,reason="F quantity",idempotencyKey=key()))
        reject(a,"POST","/api/warehouse/"+e["OPS03E_STOCK_ID"]+"/transactions",dict(type="in",quantity=value,idempotencyKey=key()))
    print("F_QUANTITY_BOUNDARIES_PASS")
    # F: idempotent replay after counterparty soft-delete.
    # Run last because the seeded partner is used by earlier scenarios.
    partner_id = base["partnerId"]
    def partner_state():
        return rows(
            'SELECT to_jsonb(t)::text FROM "Counterparty" t ORDER BY 1'
        )
    assert rows(
        'SELECT "deletedAt" FROM "Counterparty" WHERE id=%s',
        (partner_id,),
    ) == [(None,)]
    deleted_command = dict(
        base,
        title="F deleted partner replay " + key(),
        idempotencyKey=key(),
    )
    deleted_pid = req(
        a, "POST", collection, deleted_command, 201
    ).json()["data"]["id"]
    before = snapshot()
    partners_before = partner_state()
    # Exact replay before deletion.
    replay = req(
        a, "POST", collection, deleted_command, code=None
    )
    assert replay.status_code in (200, 201)
    assert replay.json()["data"]["id"] == deleted_pid
    assert snapshot() == before
    assert partner_state() == partners_before
    # Independent API soft-delete using ADMIN session.
    req(a, "DELETE", "/api/counterparties/" + partner_id)
    deleted = rows(
        'SELECT "deletedAt" FROM "Counterparty" WHERE id=%s',
        (partner_id,),
    )
    assert len(deleted) == 1
    assert deleted[0][0] is not None
    assert snapshot() == before
    partners_deleted = partner_state()
    # Exact replay must succeed even after partner deletion.
    replay = req(
        a, "POST", collection, deleted_command, code=None
    )
    assert replay.status_code in (200, 201)
    assert replay.json()["data"]["id"] == deleted_pid
    assert snapshot() == before
    assert partner_state() == partners_deleted
    # New command referencing a deleted partner must fail.
    reject(
        a,
        "POST",
        collection,
        dict(deleted_command, idempotencyKey=key()),
        400,
    )
    assert snapshot() == before
    assert partner_state() == partners_deleted
    print("F_DELETED_PARTNER_REPLAY_PASS")
    print("F_LIVE_PASS")
finally:
    db.close()
