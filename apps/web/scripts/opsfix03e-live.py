"""E4 partial live harness. Disposable local D8 clone only; no external mail."""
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
try:
    a=login("ADMIN","admin")
    w=login("OPS03E_W","storekeeper")
    w2=login("OPS03E_W","storekeeper")
    roles={role:login("OPS03E_"+short,role) for short,role in [("D","director"),("M","manager_designer"),("T","technologist"),("S","supply"),("I","installer"),("B","accountant")]}
    stock=e["OPS03E_STOCK_ID"]; bom=e["OPS03E_BOM_ITEM_ID"]; project=e["OPS03E_PROJECT_ID"]
    wp="/api/warehouse/"+stock+"/transactions"
    req(a,"POST",wp,dict(type="in",quantity=100,idempotencyKey=key()),201)
    req(a,"POST",wp,dict(type="reserve",quantity=1,notes="E4 independent manual reserve",idempotencyKey=key()),201)
    req(a,"POST","/api/purchase-requests",dict(projectId=project,supplierId=e["OPS03E_PARTNER_ID"],idempotencyKey=key(),items=[dict(bomItemId=bom,quantity=1,price=100,warehouseReservation=dict(warehouseItemId=stock,quantity=1))]),201)
    assert rows('SELECT quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE id=%s',(stock,))==[(100.0,2.0,98.0)]
    assert rows('SELECT source,remaining FROM "WarehouseReservation" WHERE "warehouseItemId"=%s ORDER BY source',(stock,))==[("manual",1.0),("purchase_request",1.0)]
    independent=rows('SELECT to_jsonb(t)::text FROM "WarehouseReservation" t WHERE "warehouseItemId"=%s AND "productionId" IS NULL ORDER BY id',(stock,))
    assert independent
    def create():
        pid=req(a,"POST","/api/projects/"+project+"/productions",dict(title="E4-"+key(),idempotencyKey=key(),type="PLATE",materialMode="our_materials"),201).json()["data"]["id"]
        path="/api/productions/"+pid
        req(a,"PUT",path+"/allocation",dict(bomItemId=bom,quantity=3))
        return pid,path
    def reserve():
        return dict(warehouseItemId=stock,bomItemId=bom,quantity=3,reason="E4 synthetic reserve",idempotencyKey=key())
    installer=roles["installer"]
    ip=e["OPS03E_PROJECT_ID_INSTALLER"]
    ipid=req(a,"POST","/api/projects/"+ip+"/productions",dict(title="E4 installer "+key(),idempotencyKey=key(),type="PLATE",materialMode="our_materials"),201).json()["data"]["id"]
    ipath="/api/productions/"+ipid
    req(installer,"GET",ipath)
    req(installer,"GET",ipath+"/stages")
    req(installer,"GET",ipath+"/readiness")
    req(installer,"GET",ipath+"/mail")
    before=snapshot()
    req(installer,"PATCH",ipath,dict(plannedEndDate="2027-02-01"),403)
    assert snapshot()==before
    audit_pid,audit_path=create()
    def history(pid):
        return rows('SELECT operation,"beforeQuantityMicros","afterQuantityMicros","actorId","createdAt" FROM "ProductionMaterialAllocationHistory" WHERE "productionId"=%s AND "bomItemId"=%s ORDER BY id',(pid,bom))
    req(a,"PUT",audit_path+"/allocation",dict(bomItemId=bom,quantity=2))
    h=history(audit_pid)
    assert [x[:3] for x in h]==[("CREATE",None,3000000),("UPDATE",3000000,2000000)]
    assert all(x[3]==e["ADMIN_ID"] and x[4] for x in h)
    assert req(a,"PUT",audit_path+"/allocation",dict(bomItemId=bom,quantity=2)).json()["data"]["replayed"] is True
    assert history(audit_pid)==h
    writer=psycopg2.connect(dsn)
    try:
        # Force audit append failure; allocation and audit must both roll back.
        probe=sql.Identifier("d_audit_probe_"+uuid.uuid4().hex)
        with writer,writer.cursor() as c:
            c.execute(sql.SQL('ALTER TABLE "ProductionMaterialAllocationHistory" ADD CONSTRAINT {} CHECK ("productionId" IS DISTINCT FROM %s OR "afterQuantityMicros"<>4000000) NOT VALID').format(probe),(audit_pid,))
        try:
            baseline=snapshot()
            req(a,"PUT",audit_path+"/allocation",dict(bomItemId=bom,quantity=4),500)
            assert snapshot()==baseline and history(audit_pid)==h
        finally:
            with writer,writer.cursor() as c:
                c.execute(sql.SQL('ALTER TABLE "ProductionMaterialAllocationHistory" DROP CONSTRAINT {}').format(probe))
        for statement in ('UPDATE "ProductionMaterialAllocationHistory" SET "actorId"=\'forged\' WHERE "productionId"=%s',
                          'DELETE FROM "ProductionMaterialAllocationHistory" WHERE "productionId"=%s',
                          'INSERT INTO "ProductionMaterialAllocationHistory" ("productionId","bomItemId","afterQuantityMicros","actorId",operation) SELECT "productionId","bomItemId",1,\'forged\',\'CREATE\' FROM "ProductionMaterialAllocation" WHERE "productionId"=%s',
                          'TRUNCATE "ProductionMaterialAllocationHistory"'):
            try:
                with writer,writer.cursor() as c:
                    c.execute(statement,(audit_pid,) if "%s" in statement else ())
                raise AssertionError("Audit mutation unexpectedly succeeded")
            except psycopg2.Error as exc:
                assert exc.pgcode=="23514" and "ALLOCATION_HISTORY_IMMUTABLE" in str(exc)
        assert history(audit_pid)==h
    finally: writer.close()
    req(a,"POST",audit_path+"/cancel",dict(reason="E4 audit retention",idempotencyKey=key()))
    assert history(audit_pid)==h
    print("E4_D8_AUDIT_ROLLBACK_IMMUTABLE_RETENTION_PASS")
    p,path=create()
    req(installer,"GET",path,code=404)
    print("E4_INSTALLER_OWN_READ_PASS")
    foreign=login("OPS03E_M2","manager_designer")
    manager=roles["manager_designer"]
    req(manager,"GET",path)
    collection="/api/projects/"+project+"/productions"
    assert p in {item["id"] for item in req(manager,"GET",collection).json()["data"]}
    req(foreign,"GET",collection,code=404)
    req(installer,"GET",collection,code=404)
    assert ipid in {item["id"] for item in req(installer,"GET","/api/projects/"+ip+"/productions").json()["data"]}
    print("E4_COLLECTION_SCOPE_PASS")
    req(foreign,"GET",path,code=404)
    req(foreign,"GET",path+"/stages",code=404)
    req(foreign,"GET",path+"/readiness",code=404)
    req(foreign,"GET",path+"/mail",code=404)
    req(manager,"GET",path+"/stages")
    req(manager,"GET",path+"/readiness")
    req(manager,"GET",path+"/mail")
    before=snapshot()
    req(manager,"PATCH",path,dict(plannedEndDate="2027-02-01",materialsReceived=True),403)
    req(manager,"PATCH",path,dict(actorId=e["ADMIN_ID"]),400)
    req(foreign,"PATCH",path,dict(plannedEndDate="2027-02-01"),404)
    assert snapshot()==before
    req(manager,"PATCH",path,dict(plannedEndDate="2027-02-01"))
    print("E4_OWNER_SCOPE_AND_ATOMIC_FIELDS_PASS")
    attachment="/api/productions/mail/attachments/"+e["OPS03E_ATTACHMENT_ID"]
    req(manager,"GET",attachment,code=404)
    before=snapshot()
    for role in ("manager_designer","technologist","installer","accountant"):
        req(roles[role],"POST",path+"/mail",dict(action="attach",mailId=e["OPS03E_MAIL_ID"]),403)
    assert snapshot()==before
    req(roles["supply"],"POST",path+"/mail",dict(action="attach",mailId=e["OPS03E_MAIL_ID"]))
    assert req(manager,"GET",attachment).content==b"E4 synthetic attachment"
    req(foreign,"GET",attachment,code=404)
    req(w,"GET",attachment,code=404)
    req(roles["accountant"],"GET",attachment,code=404)
    before=snapshot()
    req(roles["supply"],"POST",path+"/mail",dict(action="attach",mailId=e["OPS03E_MAIL_ID"]),409)
    assert snapshot()==before
    print("E4_MAIL_ATTACHMENT_SCOPE_PASS")
    supply=roles["supply"]
    mpid=req(a,"POST","/api/projects/"+project+"/productions",dict(title="E4 mail "+key(),idempotencyKey=key(),type="PLATE",materialMode="our_materials",partnerId=e["OPS03E_PARTNER_ID"]),201).json()["data"]["id"]
    mailpath="/api/productions/"+mpid+"/mail"
    mid=key()
    send=dict(action="send",requestId=mid,note="E4 loopback")
    before=snapshot()
    for role in ("manager_designer","technologist","installer","accountant"):
        req(roles[role],"POST",mailpath,send,403)
        req(roles[role],"POST",mailpath,dict(action="sync"),403)
    req(w,"POST",mailpath,send,403)
    assert snapshot()==before
    req(supply,"POST",mailpath,send,201)
    assert rows('SELECT status FROM "ProductionMail" WHERE id=%s',(mid,))==[("sent",)]
    before=snapshot()
    req(supply,"POST",mailpath,send)
    assert snapshot()==before
    req(supply,"POST",mailpath,dict(action="sync"))
    incoming=rows('SELECT id FROM "ProductionMail" WHERE "productionId"=%s AND direction=%s',(mpid,"incoming"))
    assert len(incoming)==1
    aid=rows('SELECT id FROM "ProductionMailAttachment" WHERE "mailId"=%s',(incoming[0][0],))[0][0]
    assert req(manager,"GET","/api/productions/mail/attachments/"+aid).content==b"E4 loopback attachment"
    req(foreign,"GET","/api/productions/mail/attachments/"+aid,code=404)
    before=snapshot()
    req(supply,"POST",mailpath,dict(action="sync"))
    assert snapshot()==before
    req(supply,"POST",mailpath,dict(action="confirm-date",date="2027-02-02"))
    assert rows('SELECT count(*) FROM "ProductionHistory" WHERE "entityId"=%s AND action=%s',(incoming[0][0],"mail-receive"))==[(1,)]
    print("E4_MAIL_LOOPBACK_AUTH_REPLAY_PASS")
    before=snapshot()
    req(w,"GET",path,code=403)
    req(w,"PUT",path+"/allocation",dict(bomItemId=bom,quantity=2),403)
    assert snapshot()==before
    for role in ("manager_designer","technologist","installer","accountant"):
        req(roles[role],"POST",path+"/reserve",reserve(),403)
        req(roles[role],"PUT",path+"/allocation",dict(bomItemId=bom,quantity=2),403)
    for role in ("manager_designer","technologist","supply","installer","accountant"):
        req(roles[role],"PATCH",path,dict(status="active"),403)
    assert snapshot()==before
    print("E4_ROLE_MUTATION_DENIAL_PASS")
    # Assigned technologist may execute, but cannot assign or edit structure.
    stages=req(a,"GET",path+"/stages").json()["data"]
    sp="/api/stages/"+stages[0]["id"]
    req(manager,"GET",sp)
    req(foreign,"GET",sp,code=404)
    req(installer,"GET",sp,code=404)
    print("E4_STAGE_DETAIL_SCOPE_PASS")
    tech=roles["technologist"]
    before=snapshot()
    req(tech,"PATCH",sp,dict(status="active"),403)
    assert snapshot()==before
    req(a,"PATCH",sp,dict(assigneeId=e["OPS03E_T_ID"]))
    before=snapshot()
    req(tech,"PATCH",sp,dict(status="active",assigneeId=e["ADMIN_ID"]),403)
    assert snapshot()==before
    req(tech,"PATCH",sp,dict(status="active"))
    req(tech,"PATCH",sp,dict(status="completed"))
    print("E4_ASSIGNED_TECHNOLOGIST_PASS")
    before=snapshot()
    req(w,"POST",path+"/reserve",{**reserve(),"bomItemId":e["OPS03E_BOM_ITEM_ID_FOREIGN"]},404)
    req(w,"POST",path+"/reserve",{**reserve(),"warehouseItemId":e["OPS03E_STOCK_ID_FOREIGN"]},409)
    req(a,"PUT",path+"/allocation",dict(bomItemId=e["OPS03E_BOM_ITEM_ID_FOREIGN"],quantity=1),404)
    assert snapshot()==before
    print("E4_FOREIGN_MATERIAL_DENIAL_PASS")
    cmd=reserve()
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,w,"POST",path+"/reserve",cmd,None)
        y=pool.submit(req,w2,"POST",path+"/reserve",cmd,None)
        results=[x.result(),y.result()]
    assert sorted(r.status_code for r in results)==[200,201]
    assert len({r.json()["reservationId"] for r in results})==1
    rid=results[0].json()["reservationId"]
    assert rows('SELECT count(*) FROM "WarehouseReservation" WHERE "productionId"=%s',(p,))==[(1,)]
    print("E4_CONCURRENT_RESERVE_KEY_PASS")
    before=snapshot()
    assert req(w,"POST",path+"/reserve",cmd).json()==dict(reservationId=rid,replayed=True)
    req(w,"POST",path+"/reserve",{**cmd,"quantity":2},409)
    assert snapshot()==before
    req(a,"PATCH",path,dict(status="active",materialsReceived=True))
    issue=dict(type="out",quantity=1,bomItemId=bom,productionId=p,idempotencyKey=key())
    wp="/api/warehouse/"+stock+"/transactions"
    req(w,"POST",wp,issue,201)
    before=snapshot()
    req(w,"POST",wp,issue,201)
    req(w,"POST",wp,{**issue,"quantity":2},409)
    assert snapshot()==before
    req(w,"POST",wp,{**issue,"idempotencyKey":key()},201)
    assert rows('SELECT remaining FROM "WarehouseReservation" WHERE id=%s',(rid,))==[(1.0,)]
    print("E4_W_ADDRESSED_REPLAY_PASS")
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,w2,"POST",wp,{**issue,"idempotencyKey":key()},None)
        y=pool.submit(req,a,"POST",path+"/cancel",dict(reason="E4 race",idempotencyKey=key()),None)
        assert x.result().status_code in (201,409)
        assert y.result().status_code==200
    assert rows('SELECT remaining FROM "WarehouseReservation" WHERE id=%s',(rid,))==[(0.0,)]
    assert rows('SELECT count(*) FROM "WarehouseItem" WHERE quantity<0 OR "reservedQty"<0 OR "availableQty"<0 OR abs(quantity-"reservedQty"-"availableQty")>=0.000001')==[(0,)]
    print("E4_W_CANCEL_RACE_PASS")
    p2,path2=create()
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,w,"POST",path2+"/reserve",reserve(),None)
        y=pool.submit(req,roles["director"],"POST",path2+"/cancel",dict(reason="E4 reserve race",idempotencyKey=key()),None)
        assert x.result().status_code in (201,409)
        assert y.result().status_code==200
    assert rows('SELECT count(*) FROM "WarehouseReservation" WHERE "productionId"=%s AND remaining>0',(p2,))==[(0,)]
    print("E4_W_RESERVE_CANCEL_RACE_PASS")
    assert rows('SELECT to_jsonb(t)::text FROM "WarehouseReservation" t WHERE "warehouseItemId"=%s AND "productionId" IS NULL ORDER BY id',(stock,))==independent
    print("E4_INDEPENDENT_MANUAL_RESERVE_PASS")
    print("E4_INDEPENDENT_PURCHASE_RESERVE_PASS")
    # Preserve the actual stale cookie, not an anonymous session.
    stale=requests.Session()
    stale.trust_env=False
    stale.cookies.update(w.cookies)
    req(w,"POST","/api/auth/logout")
    before=snapshot()
    req(stale,"POST",wp,issue,401)
    req(stale,"POST",path+"/reserve",cmd,401)
    assert snapshot()==before
    print("E4_REVOKED_SESSION_REPLAY_PASS")
    # Role mutation revokes every existing session for this synthetic user.
    req(a,"PATCH","/api/users/"+e["OPS03E_W_ID"],dict(roleCodes=["accountant"]))
    before=snapshot()
    req(w2,"POST",wp,issue,401)
    demoted=login("OPS03E_W","accountant")
    req(demoted,"POST",wp,issue,403)
    req(demoted,"POST",path+"/reserve",cmd,403)
    assert snapshot()==before
    print("E4_DEMOTED_ROLE_REPLAY_PASS")
    req(a,"PATCH","/api/users/"+e["OPS03E_W_ID"],dict(roleCodes=["storekeeper"]))
    w=login("OPS03E_W","storekeeper")
    p3,path3=create()
    cmd3=reserve()
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,w,"POST",path3+"/reserve",cmd3,None)
        y=pool.submit(req,a,"PATCH","/api/users/"+e["OPS03E_W_ID"],dict(roleCodes=["accountant"]),None)
        assert x.result().status_code in (201,401,403)
        assert y.result().status_code==200
    before=snapshot()
    req(w,"POST",path3+"/reserve",cmd3,401)
    demoted=login("OPS03E_W","accountant")
    req(demoted,"POST",path3+"/reserve",cmd3,403)
    assert snapshot()==before
    req(a,"POST",path3+"/cancel",dict(reason="E4 role race cleanup",idempotencyKey=key()))
    assert rows('SELECT count(*) FROM "WarehouseReservation" WHERE "productionId"=%s AND remaining>0',(p3,))==[(0,)]
    print("E4_ROLE_CHANGE_RACE_PASS")
    req(a,"PATCH","/api/users/"+e["OPS03E_W_ID"],dict(roleCodes=["storekeeper"]))
    w=login("OPS03E_W","storekeeper")
    p4,path4=create()
    req(w,"POST",path4+"/reserve",reserve(),201)
    req(a,"PATCH",path4,dict(status="active",materialsReceived=True))
    for stage in req(a,"GET",path4).json()["data"]["ProductionStage"]:
        if stage["code"] not in ("DOSTAVKA","MONTAZH"):
            sp="/api/stages/"+stage["id"]
            req(a,"PATCH",sp,dict(status="active"))
            req(a,"PATCH",sp,dict(status="completed"))
    issue4=dict(type="out",quantity=1,bomItemId=bom,productionId=p4,idempotencyKey=key())
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,w,"POST",wp,issue4,None)
        y=pool.submit(req,roles["director"],"PATCH",path4,dict(status="completed"),None)
        assert x.result().status_code in (201,409)
        assert y.result().status_code==200
    assert rows('SELECT count(*) FROM "WarehouseReservation" WHERE "productionId"=%s AND remaining>0',(p4,))==[(0,)]
    before=snapshot()
    req(w,"POST",wp,{**issue4,"idempotencyKey":key()},409)
    assert snapshot()==before
    assert rows('SELECT to_jsonb(t)::text FROM "WarehouseReservation" t WHERE "warehouseItemId"=%s AND "productionId" IS NULL ORDER BY id',(stock,))==independent
    assert rows('SELECT count(*) FROM "WarehouseItem" WHERE quantity<0 OR "reservedQty"<0 OR "availableQty"<0 OR abs(quantity-"reservedQty"-"availableQty")>=0.000001')==[(0,)]
    print("E4_W_COMPLETION_RACE_PASS")
    # Observe a real blocked API writer while an independent DB session holds
    # the same user-administration advisory lock used by role changes.
    lp,lpath=create()
    blocker=psycopg2.connect(dsn)
    try:
        with blocker.cursor() as c:
            c.execute("SELECT pg_backend_pid()")
            blocker_pid=c.fetchone()[0]
            c.execute("SELECT pg_advisory_xact_lock(hashtext('crm-user-administration'))")
        with ThreadPoolExecutor(1) as pool:
            future=pool.submit(req,w,"POST",lpath+"/reserve",reserve(),None)
            try:
                deadline=time.monotonic()+8
                evidence=[]
                while time.monotonic()<deadline:
                    evidence=rows("SELECT pid,wait_event_type,wait_event,pg_blocking_pids(pid) FROM pg_stat_activity WHERE datname=current_database() AND %s=ANY(pg_blocking_pids(pid))",(blocker_pid,))
                    if evidence: break
                    time.sleep(.1)
                assert evidence and any(x[1]=="Lock" for x in evidence), "No observed blocking edge"
                assert not future.done()
                print("E4_LOCK_EDGE",evidence,flush=True)
            finally:
                blocker.rollback()
            assert future.result().status_code==201
    finally:
        blocker.close()
    req(a,"POST",lpath+"/cancel",dict(reason="E4 lock probe cleanup",idempotencyKey=key()))
    print("E4_USER_ADMIN_LOCK_OBSERVED_PASS")
    # Exclusive financial-period lock must block a reservation before it
    # acquires the production row. Observe both the wait and row availability.
    fp,fpath=create()
    blocker=psycopg2.connect(dsn)
    probe=psycopg2.connect(dsn)
    try:
        with blocker.cursor() as c:
            c.execute("SELECT pg_backend_pid()")
            blocker_pid=c.fetchone()[0]
            c.execute("SELECT pg_advisory_xact_lock(19261216,45)")
        with ThreadPoolExecutor(1) as pool:
            future=pool.submit(req,w,"POST",fpath+"/reserve",reserve(),None)
            try:
                deadline=time.monotonic()+8
                evidence=[]
                while time.monotonic()<deadline:
                    evidence=rows("SELECT pid,wait_event_type,wait_event,pg_blocking_pids(pid) FROM pg_stat_activity WHERE datname=current_database() AND %s=ANY(pg_blocking_pids(pid))",(blocker_pid,))
                    if evidence: break
                    time.sleep(.1)
                assert evidence and not future.done()
                with probe.cursor() as c:
                    c.execute('SELECT id FROM "Production" WHERE id=%s FOR UPDATE NOWAIT',(fp,))
                    assert c.fetchone()==(fp,)
                print("E4_FINANCIAL_LOCK_EDGE",evidence,flush=True)
            finally:
                probe.rollback()
                blocker.rollback()
            assert future.result().status_code==201
    finally:
        probe.close()
        blocker.close()
    req(a,"POST",fpath+"/cancel",dict(reason="E4 financial lock probe cleanup",idempotencyKey=key()))
    print("E4_FINANCIAL_BEFORE_PRODUCTION_LOCK_PASS")
    # Observe the production -> BOM -> project -> stock chain using a
    # separate blocker for each target and NOWAIT on the next row.
    op,opath=create()
    bom_id=rows('SELECT "bomId" FROM "BOMItem" WHERE id=%s',(bom,))[0][0]
    chain=[("Production",op),("BOM",bom_id),("Project",project),("WarehouseItem",stock)]
    for index,(table,ident) in enumerate(chain):
        blocker=psycopg2.connect(dsn)
        probe=psycopg2.connect(dsn)
        try:
            with blocker.cursor() as c:
                c.execute("SELECT pg_backend_pid()")
                blocker_pid=c.fetchone()[0]
                c.execute(sql.SQL("SELECT id FROM {} WHERE id=%s FOR UPDATE").format(sql.Identifier(table)),(ident,))
            with ThreadPoolExecutor(1) as pool:
                future=pool.submit(req,w,"POST",opath+"/reserve",reserve(),None)
                try:
                    deadline=time.monotonic()+8
                    evidence=[]
                    while time.monotonic()<deadline:
                        evidence=rows("SELECT pid,wait_event_type,wait_event,pg_blocking_pids(pid) FROM pg_stat_activity WHERE datname=current_database() AND %s=ANY(pg_blocking_pids(pid))",(blocker_pid,))
                        if evidence: break
                        time.sleep(.1)
                    assert evidence and not future.done()
                    if index+1<len(chain):
                        nt,ni=chain[index+1]
                        with probe.cursor() as c:
                            c.execute(sql.SQL("SELECT id FROM {} WHERE id=%s FOR UPDATE NOWAIT").format(sql.Identifier(nt)),(ni,))
                            assert c.fetchone()==(ni,)
                    print("E4_OBJECT_LOCK_EDGE",table,evidence,flush=True)
                finally:
                    probe.rollback()
                    blocker.rollback()
                assert future.result().status_code==(201 if index==0 else 409)
        finally:
            probe.close()
            blocker.close()
    req(a,"POST",opath+"/cancel",dict(reason="E4 object lock probe cleanup",idempotencyKey=key()))
    print("E4_OBJECT_LOCK_ORDER_PASS")
    # Two distinct planning orders compete for the same BOM capacity.
    pa,ap=create()
    pb,bp=create()
    occupied=rows('SELECT coalesce(sum("occupiedMicros"),0) FROM crm_d_allocation_capacity WHERE "bomItemId"=%s AND "productionId" NOT IN (%s,%s)',(bom,pa,pb))[0][0]
    target=int((50000000-occupied)//1000000)-3
    assert target>3
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,a,"PUT",ap+"/allocation",dict(bomItemId=bom,quantity=target),None)
        y=pool.submit(req,roles["supply"],"PUT",bp+"/allocation",dict(bomItemId=bom,quantity=target),None)
        assert sorted([x.result().status_code,y.result().status_code])==[200,409]
    assert rows('SELECT sum("occupiedMicros")<=50000000 FROM crm_d_allocation_capacity WHERE "bomItemId"=%s',(bom,))==[(True,)]
    assert rows('SELECT count(*) FROM "ProductionMaterialAllocationHistory" WHERE "productionId" IN (%s,%s)',(pa,pb))==[(3,)]
    print("E4_ALLOCATION_CONTENTION_PASS")
finally:
    db.close()
