"""Run only on disposable C4 clone with explicitly prepared synthetic stock/BOM fixture."""
import os,re,uuid,subprocess,json
from urllib.parse import urlsplit
import psycopg2,requests
from psycopg2 import sql
from concurrent.futures import ThreadPoolExecutor
assert __debug__
e=os.environ
dsn=e["OPS03C_DSN"]; u=urlsplit(dsn)
assert u.hostname=="127.0.0.1" and u.path=="/unified_crm_03d_verify" and not u.query and not u.fragment
origin=e["OPS03C_ORIGIN"]
assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}",origin)
assert subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()==e["OPS03C_SHA"]
db=psycopg2.connect(dsn); db.set_session(readonly=True,autocommit=True)
def rows(q,args=()):
    with db.cursor() as c:
        c.execute(q,args); return c.fetchall()
assert rows("select current_database()")==[("unified_crm_03d_verify",)]
def req(s,m,p,b=None,code=200):
    r=s.request(m,origin+p,json=b,headers={"Origin":origin},timeout=30,allow_redirects=False)
    print(m,p,r.status_code,flush=True)
    if code is not None: assert r.status_code==code,(p,r.status_code,code)
    return r
def login():
    s=requests.Session(); s.trust_env=False
    assert "admin" in req(s,"POST","/api/auth/login",dict(email=e["ADMIN_EMAIL"],password=e["ADMIN_PASSWORD"])).json()["user"]["roleCodes"]
    return s
a=login(); b=login()
stock=e["OPS03C4_STOCK_ID"]; bom=e["OPS03C4_BOM_ITEM_ID"]; project=e["OPS03C_PROJECT_ID"]
def key(): return str(uuid.uuid4())
def create():
    return req(a,"POST","/api/projects/"+project+"/productions",dict(title="C4-"+key(),idempotencyKey=key(),type="PLATE",materialMode="our_materials"),201).json()["data"]["id"]
def allocate(pid,quantity):
    return req(a,"PUT","/api/productions/"+pid+"/allocation",dict(bomItemId=bom,quantity=quantity)).json()["data"]
def occupied(pid):
    return rows('SELECT "occupiedMicros" FROM crm_d_allocation_capacity WHERE "productionId"=%s AND "bomItemId"=%s',(pid,bom))[0][0]
def reserve(pid,quantity=2):
    return dict(warehouseItemId=stock,bomItemId=bom,quantity=quantity,reason="C4 synthetic allocation",idempotencyKey=key())
def snapshot():
    return [rows('SELECT to_jsonb(t)::text FROM "'+t+'" t ORDER BY 1') for t in ("WarehouseItem","WarehouseTransaction","WarehouseReservation","Production","ProductionCancellation","ProductionHistory","ProductionWorkflowOutbox","ProductionMaterialAllocation","ProductionMaterialAllocationHistory")]
def balance():
    return rows('SELECT quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE id=%s',(stock,))[0]
def remaining(r):
    return rows('SELECT remaining FROM "WarehouseReservation" WHERE id=%s',(r,))[0][0]
def foreign_snapshot(pid):
    return rows('SELECT to_jsonb(t)::text FROM "WarehouseReservation" t WHERE "warehouseItemId"=%s AND "productionId" IS DISTINCT FROM %s ORDER BY id',(stock,pid))
try:
    sources=rows('SELECT DISTINCT source FROM "WarehouseReservation" WHERE "warehouseItemId"=%s AND remaining>0',(stock,))
    assert {"manual","purchase_request"} <= {x[0] for x in sources}, "Prepare nonempty manual and purchase reservations first"
    p=create(); other=create()
    cmd=reserve(p,3); path="/api/productions/"+p
    req(a,"POST",path+"/reserve",cmd,409)
    req(a,"PATCH",path,dict(status="active",materialsReceived=True),409)
    def history(pid):
        return rows('SELECT operation,"beforeQuantityMicros","afterQuantityMicros","actorId","createdAt" FROM "ProductionMaterialAllocationHistory" WHERE "productionId"=%s AND "bomItemId"=%s ORDER BY id',(pid,bom))
    allocate(p,2); allocate(p,3); allocate(other,2)
    h=history(p)
    assert [x[:3] for x in h]==[("CREATE",None,2000000),("UPDATE",2000000,3000000)]
    assert all(x[3] and x[4] for x in h)
    assert allocate(p,3)["replayed"] is True and history(p)==h
    writer=psycopg2.connect(dsn)
    try:
        # Force audit append failure; allocation and audit must both roll back.
        probe=sql.Identifier("d_audit_probe_"+uuid.uuid4().hex)
        with writer,writer.cursor() as c:
            c.execute(sql.SQL('ALTER TABLE "ProductionMaterialAllocationHistory" ADD CONSTRAINT {} CHECK ("productionId" IS DISTINCT FROM %s OR "afterQuantityMicros"<>4000000) NOT VALID').format(probe),(p,))
        try:
            baseline=snapshot()
            req(a,"PUT",path+"/allocation",dict(bomItemId=bom,quantity=4),500)
            assert snapshot()==baseline and history(p)==h
        finally:
            with writer,writer.cursor() as c:
                c.execute(sql.SQL('ALTER TABLE "ProductionMaterialAllocationHistory" DROP CONSTRAINT {}').format(probe))
        for statement in ('UPDATE "ProductionMaterialAllocationHistory" SET "actorId"=\'forged\' WHERE "productionId"=%s',
                          'DELETE FROM "ProductionMaterialAllocationHistory" WHERE "productionId"=%s',
                          'INSERT INTO "ProductionMaterialAllocationHistory" ("productionId","bomItemId","afterQuantityMicros","actorId",operation) SELECT "productionId","bomItemId",1,\'forged\',\'CREATE\' FROM "ProductionMaterialAllocation" WHERE "productionId"=%s',
                          'TRUNCATE "ProductionMaterialAllocationHistory"'):
            try:
                with writer,writer.cursor() as c:
                    c.execute(statement,(p,) if "%s" in statement else ())
                raise AssertionError("Audit mutation unexpectedly succeeded")
            except psycopg2.Error as exc:
                assert exc.pgcode=="23514" and "ALLOCATION_HISTORY_IMMUTABLE" in str(exc)
        assert history(p)==h
    finally: writer.close()
    print("D_AUDIT_CREATE_UPDATE_REPLAY_ROLLBACK_IMMUTABLE_PASS")
    req(a,"PATCH",path,dict(status="active",materialsReceived=True),409)
    own=req(a,"POST",path+"/reserve",cmd,201).json()["reservationId"]
    assert req(a,"POST",path+"/reserve",cmd).json()==dict(reservationId=own,replayed=True)
    req(a,"POST",path+"/reserve",{**cmd,"quantity":4},409)
    foreign=req(a,"POST","/api/productions/"+other+"/reserve",reserve(other),201).json()["reservationId"]
    req(a,"PATCH",path,dict(status="active",materialsReceived=True))
    req(a,"POST","/api/warehouse/"+stock+"/transactions",dict(type="out",quantity=1,bomItemId=bom,productionId=p,idempotencyKey=key()),201)
    assert remaining(own)==2 and remaining(foreign)==2
    before=balance(); untouched=foreign_snapshot(p)
    out=rows('SELECT to_jsonb(t)::text FROM "WarehouseTransaction" t WHERE "warehouseItemId"=%s AND type=\'out\' ORDER BY id',(stock,))
    cancel=dict(reason="C4 synthetic cancellation",idempotencyKey=key())
    baseline=snapshot()
    constraint=sql.Identifier("c4_probe_"+uuid.uuid4().hex)
    writer=psycopg2.connect(dsn)
    try:
        with writer,writer.cursor() as c:
            c.execute("SET LOCAL lock_timeout='3s'")
            c.execute(sql.SQL('ALTER TABLE "ProductionWorkflowOutbox" ADD CONSTRAINT {} CHECK ("productionId" IS DISTINCT FROM %s OR operation <> %s) NOT VALID').format(constraint),(p,"production:cancelled"))
        try:
            req(a,"POST",path+"/cancel",cancel,500)
            assert snapshot()==baseline
            print("C4_ROLLBACK_PASS")
        finally:
            with writer,writer.cursor() as c:
                c.execute(sql.SQL('ALTER TABLE "ProductionWorkflowOutbox" DROP CONSTRAINT {}').format(constraint))
    finally: writer.close()
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,a,"POST",path+"/cancel",cancel)
        y=pool.submit(req,b,"POST",path+"/cancel",cancel)
        assert sorted([x.result().json()["replayed"],y.result().json()["replayed"]])==[False,True]
    assert remaining(own)==0 and foreign_snapshot(p)==untouched
    assert occupied(p)==1000000 and history(p)==h
    assert balance()==(before[0],before[1]-2,before[2]+2)
    assert rows('SELECT to_jsonb(t)::text FROM "WarehouseTransaction" t WHERE "warehouseItemId"=%s AND type=\'out\' ORDER BY id',(stock,))==out
    assert rows('SELECT quantity FROM "WarehouseTransaction" WHERE "reservationId"=%s AND type=\'release\' ORDER BY quantity',(own,))==[(1.0,),(2.0,)]
    assert rows('SELECT count(*) FROM "WarehouseItem" WHERE quantity<0 OR "reservedQty"<0 OR "availableQty"<0 OR abs(quantity-"reservedQty"-"availableQty")>=0.000001')==[(0,)]
    # Reserve versus cancel: either allocation commits first and is released,
    # or cancellation wins and the allocation is rejected.
    p2=create(); path2="/api/productions/"+p2
    allocate(p2,1)
    c2=dict(reason="C4 reserve race",idempotencyKey=key())
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,a,"POST",path2+"/reserve",reserve(p2,1),None)
        y=pool.submit(req,b,"POST",path2+"/cancel",c2,None)
        assert x.result().status_code in (201,409)
        assert y.result().status_code==200
    assert rows('SELECT count(*) FROM "WarehouseReservation" WHERE "productionId"=%s AND remaining>0',(p2,))==[(0,)]
    # Issue versus cancel: cancellation must never leave an owned balance.
    p3=create(); path3="/api/productions/"+p3
    allocate(p3,2)
    r3=req(a,"POST",path3+"/reserve",reserve(p3,2),201).json()["reservationId"]
    req(a,"PATCH",path3,dict(status="active",materialsReceived=True))
    c3=dict(reason="C4 issue race",idempotencyKey=key())
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,a,"POST","/api/warehouse/"+stock+"/transactions",dict(type="out",quantity=1,bomItemId=bom,productionId=p3,idempotencyKey=key()),None)
        y=pool.submit(req,b,"POST",path3+"/cancel",c3,None)
        assert x.result().status_code in (201,409)
        assert y.result().status_code==200
    assert remaining(r3)==0 and remaining(foreign)==2
    assert rows('SELECT count(*) FROM "WarehouseItem" WHERE quantity<0 OR "reservedQty"<0 OR "availableQty"<0 OR abs(quantity-"reservedQty"-"availableQty")>=0.000001')==[(0,)]
    print("C4_RACES_PASS")
    p4=create(); path4="/api/productions/"+p4
    allocate(p4,2)
    r4=req(a,"POST",path4+"/reserve",reserve(p4,2),201).json()["reservationId"]
    req(a,"DELETE",path4,None,409)
    req(a,"PATCH",path4,dict(materialMode="partner_materials"),409)
    req(a,"PATCH",path4,dict(status="active",materialsReceived=True))
    for stage in req(a,"GET",path4).json()["data"]["ProductionStage"]:
        if stage["code"] not in ("DOSTAVKA","MONTAZH"):
            sp="/api/stages/"+stage["id"]
            req(a,"PATCH",sp,dict(status="active"))
            req(a,"PATCH",sp,dict(status="completed"))
    before4=balance(); others4=foreign_snapshot(p4); h4=history(p4)
    assert len(h4)==1 and h4[0][:3]==("CREATE",None,2000000)
    req(a,"PATCH",path4,dict(status="completed"))
    assert remaining(r4)==0 and foreign_snapshot(p4)==others4
    assert occupied(p4)==0 and history(p4)==h4
    print("D_AUDIT_TERMINAL_RETENTION_PASS")
    draft=create(); allocate(draft,1)
    req(a,"DELETE","/api/productions/"+draft)
    assert occupied(draft)==0
    print("D_ALLOCATION_LIFECYCLE_PASS")
    assert balance()==(before4[0],before4[1]-2,before4[2]+2)
    req(a,"POST",path4+"/reserve",reserve(p4,1),409)
    print("C4_COMPLETION_PASS")
    partner=e["OPS03D_PARTNER_ID"]
    pp=req(a,"POST","/api/projects/"+project+"/productions",dict(title="D partner "+key(),idempotencyKey=key(),type="PLATE",materialMode="partner_materials",partnerId=partner),201).json()["data"]["id"]
    pp="/api/productions/"+pp
    req(a,"PATCH",pp,dict(status="active"),409)
    req(a,"PATCH",pp,dict(materialsReceived=True),409)
    req(a,"PATCH",pp,dict(partnerMaterialsConfirmed=True,status="active"),400)
    first=req(a,"PATCH",pp,dict(partnerMaterialsConfirmed=True)).json()["data"]
    second=req(a,"PATCH",pp,dict(partnerMaterialsConfirmed=True)).json()["data"]
    assert first["partnerMaterialsConfirmedAt"] and first["partnerMaterialsConfirmedAt"]==second["partnerMaterialsConfirmedAt"]
    req(a,"PATCH",pp,dict(materialMode="our_materials"),409)
    req(a,"PATCH",pp,dict(status="active"))
    print("D_PARTNER_PASS")
    racepid=create(); racepath="/api/productions/"+racepid
    allocate(racepid,2)
    req(a,"POST",racepath+"/reserve",reserve(racepid,1),201)
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(req,a,"POST",racepath+"/reserve",reserve(racepid,1),None)
        y=pool.submit(req,b,"PATCH",racepath,dict(status="active",materialsReceived=True),None)
        assert x.result().status_code==201
        assert y.result().status_code in (200,409)
    if y.result().status_code==409: req(a,"PATCH",racepath,dict(status="active",materialsReceived=True))
    assert req(a,"GET",racepath+"/readiness").json()["data"]["productionFullyCovered"] is True
    print("D_ACTIVATION_RACE_PASS")
    # Competing allocations for the entire remaining capacity: exactly one wins.
    free=rows('SELECT round(i.quantity::numeric*1000000)-coalesce((SELECT sum("occupiedMicros") FROM crm_d_allocation_capacity WHERE "bomItemId"=i.id),0) FROM "BOMItem" i WHERE i.id=%s',(bom,))[0][0]
    assert free>0
    q=float(free/1000000)
    xpid=create(); ypid=create()
    import threading
    gate=threading.Barrier(2)
    def competing(client,pid):
        gate.wait(timeout=10)
        return req(client,"PUT","/api/productions/"+pid+"/allocation",dict(bomItemId=bom,quantity=q),None).status_code
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(competing,a,xpid); y=pool.submit(competing,b,ypid)
        assert sorted([x.result(),y.result()])==[200,409]
    assert sorted([len(history(xpid)),len(history(ypid))])==[0,1]
    for pid in (xpid,ypid): req(a,"DELETE","/api/productions/"+pid)
    assert sorted([len(history(xpid)),len(history(ypid))])==[0,1]
    print("D_ALLOCATION_RACE_PASS")
    editpid=create(); allocate(editpid,1)
    editpath="/api/productions/"+editpid+"/allocation"
    gate=threading.Barrier(2)
    def edit(client,q):
        gate.wait(timeout=10)
        return req(client,"PUT",editpath,dict(bomItemId=bom,quantity=q)).json()["data"]
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(edit,a,2); y=pool.submit(edit,b,3)
        assert not x.result()["replayed"] and not y.result()["replayed"]
    chain=history(editpid)
    assert len(chain)==3 and chain[0][:3]==("CREATE",None,1000000)
    assert all(chain[i][0]=="UPDATE" and chain[i][1]==chain[i-1][2] for i in (1,2))
    assert {chain[1][2],chain[2][2]}=={2000000,3000000}
    assert occupied(editpid)==chain[-1][2]
    req(a,"DELETE","/api/productions/"+editpid)
    assert history(editpid)==chain and occupied(editpid)==0
    print("D_AUDIT_CONCURRENT_UPDATE_PASS")
    print(json.dumps(dict(result="C4_NONEMPTY_PASS",sha=e["OPS03C_SHA"],before=before,after=balance())))
finally:
    for s in (a,b): req(s,"POST","/api/auth/logout")
    db.close()
