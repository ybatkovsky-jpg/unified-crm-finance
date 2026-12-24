"""Disposable local clone only. SQL read-only; API writes synthetic orders."""
import os, re, json, uuid, subprocess, threading
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor
import psycopg2, requests
assert __debug__
e=os.environ
dsn=e["OPS03C_DSN"]; u=urlsplit(dsn)
assert u.scheme in ("postgres","postgresql") and u.hostname=="127.0.0.1" and u.path=="/unified_crm_03c3_verify" and not u.query and not u.fragment
origin=e["OPS03C_ORIGIN"]
assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}",origin)
assert subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()==e["OPS03C_SHA"]
project=e["OPS03C_PROJECT_ID"]
assert re.fullmatch(r"[A-Za-z0-9_-]+",project)
db=psycopg2.connect(dsn); db.set_session(readonly=True,autocommit=True)
def rows(q,args=()):
    with db.cursor() as c:
        c.execute(q,args); return c.fetchall()
assert rows("select current_database()")==[("unified_crm_03c3_verify",)]
def req(s,m,p,b=None,code=200):
    r=s.request(m,origin+p,json=b,headers={"Origin":origin},timeout=30,allow_redirects=False)
    print(m,p,r.status_code,flush=True)
    if code is not None: assert r.status_code==code,(p,r.status_code,code)
    return r
def login(prefix,role):
    s=requests.Session(); s.trust_env=False
    user=req(s,"POST","/api/auth/login",dict(email=e[prefix+"_EMAIL"],password=e[prefix+"_PASSWORD"])).json()["user"]
    assert role in user["roleCodes"]
    if role not in ("admin","director"): assert not set(user["roleCodes"]) & {"admin","director"}
    return s
a=login("ADMIN","admin"); b=login("ADMIN","admin"); d=login("DIRECTOR","director"); n=login("MANAGER","manager_designer")
def create():
    key=str(uuid.uuid4())
    return req(a,"POST","/api/projects/"+project+"/productions",dict(title="C3-"+key,idempotencyKey=key,type="PLATE",materialMode="our_materials"),201).json()["data"]
def url(p): return "/api/productions/"+p["id"]
def command(): return dict(reason="Synthetic cancellation",idempotencyKey=str(uuid.uuid4()))
def warehouse():
    return [rows('SELECT to_jsonb(t)::text FROM "'+table+'" t ORDER BY id') for table in ("WarehouseItem","WarehouseTransaction","WarehouseReservation")]
def audit(p):
    return rows('SELECT "actorId","beforeState","afterState","changedFields" FROM "ProductionHistory" WHERE "productionId"=%s AND action=\'cancel\'',(p["id"],))
def verify(p,c,old):
    pid=p["id"]
    assert rows('SELECT status,reason,"previousStatus","idempotencyKey" FROM "Production" p JOIN "ProductionCancellation" c ON p.id=c."productionId" WHERE p.id=%s',(pid,))==[("cancelled",c["reason"],old,c["idempotencyKey"])]
    h=audit(p); assert len(h)==1 and h[0][1]["status"]==old and h[0][2]["status"]=="cancelled" and h[0][3]==["status"]
    assert rows('SELECT "actorId" FROM "ProductionCancellation" WHERE "productionId"=%s',(pid,))==[(h[0][0],)]
    assert rows('SELECT count(*) FROM "ProductionWorkflowOutbox" WHERE "productionId"=%s AND operation=\'production:cancelled\'',(pid,))==[(1,)]
def race(f,g):
    gate=threading.Barrier(2)
    def run(fn): gate.wait(timeout=5); return fn()
    with ThreadPoolExecutor(2) as pool:
        x=pool.submit(run,f); y=pool.submit(run,g); return x.result(),y.result()
try:
    before=warehouse()
    # Inject a failure at the final transactional write, only for a fresh test ID.
    from psycopg2 import sql
    p=create(); path=url(p); c=command()
    def snapshot():
        return [rows(q,(p["id"],)) for q in (
            'SELECT to_jsonb(t)::text FROM "Production" t WHERE id=%s',
            'SELECT to_jsonb(t)::text FROM "ProductionStage" t WHERE "productionId"=%s ORDER BY id',
            'SELECT to_jsonb(t)::text FROM "ProductionHistory" t WHERE "productionId"=%s ORDER BY id',
            'SELECT to_jsonb(t)::text FROM "ProductionCancellation" t WHERE "productionId"=%s',
            'SELECT id,operation FROM "ProductionWorkflowOutbox" WHERE "productionId"=%s ORDER BY id')]
    baseline=snapshot()
    constraint=sql.Identifier("c3_probe_"+uuid.uuid4().hex)
    writer=psycopg2.connect(dsn)
    try:
        with writer,writer.cursor() as cur:
            cur.execute("SET LOCAL lock_timeout='3s'")
            cur.execute(sql.SQL('ALTER TABLE "ProductionWorkflowOutbox" ADD CONSTRAINT {} CHECK ("productionId" IS DISTINCT FROM %s OR operation <> %s) NOT VALID').format(constraint),(p["id"],"production:cancelled"))
        try:
            req(a,"POST",path+"/cancel",c,500)
            assert snapshot()==baseline and warehouse()==before
            print("C3_ROLLBACK_PASS",flush=True)
        finally:
            with writer,writer.cursor() as cur:
                cur.execute("SET LOCAL lock_timeout='3s'")
                cur.execute(sql.SQL('ALTER TABLE "ProductionWorkflowOutbox" DROP CONSTRAINT {}').format(constraint))
    finally:
        writer.close()
    req(a,"POST",path+"/cancel",c)
    verify(p,c,"planning")
    for old in ("planning","active","paused"):
        p=create(); path=url(p); c=command()
        if old!="planning": req(a,"PATCH",path,dict(status="active",materialsReceived=True))
        if old=="paused": req(a,"PATCH",path,dict(status="paused"))
        req(n,"POST",path+"/cancel",c,403)
        req(a,"POST",path+"/cancel",{**c,"reason":" "},400)
        req(a,"PATCH",path,dict(status="cancelled"),409)
        assert not audit(p)
        client=d if old=="paused" else a
        first=req(client,"POST",path+"/cancel",c).json(); assert first["replayed"] is False
        replay=req(client,"POST",path+"/cancel",c).json(); assert replay["replayed"] is True
        req(client,"POST",path+"/cancel",{**c,"reason":"Changed"},409)
        req(a,"PATCH",path,dict(status="active"),409); req(a,"DELETE",path,None,409)
        verify(p,c,old)
    p=create(); path=url(p); c=command()
    x,y=race(lambda:req(a,"POST",path+"/cancel",c,None),lambda:req(b,"POST",path+"/cancel",c,None))
    assert x.status_code==y.status_code==200 and sorted([x.json()["replayed"],y.json()["replayed"]])==[False,True]
    verify(p,c,"planning")
    p=create(); path=url(p); c=command()
    req(a,"PATCH",path,dict(status="active",materialsReceived=True))
    for stage in p["ProductionStage"]:
        if stage["code"] not in ("DOSTAVKA","MONTAZH"):
            sp="/api/stages/"+stage["id"]; req(a,"PATCH",sp,dict(status="active")); req(a,"PATCH",sp,dict(status="completed"))
    x,y=race(lambda:req(a,"PATCH",path,dict(status="completed"),None),lambda:req(b,"POST",path+"/cancel",c,None))
    assert sorted([x.status_code,y.status_code])==[200,409]
    if y.status_code==200: verify(p,c,"active")
    else:
        assert not audit(p)
        assert req(a,"GET",path).json()["data"]["status"]=="completed"
        req(a,"POST",path+"/cancel",c,409)
    assert warehouse()==before,"Warehouse state changed"
    print(json.dumps(dict(result="PASS",sha=e["OPS03C_SHA"],race=[x.status_code,y.status_code],warehouseRows=[len(x) for x in before])))
finally:
    for s in (a,b,d,n): req(s,"POST","/api/auth/logout")
    db.close()
