"""03C.2. Test-only fault injection. Disposable local DB, synthetic open funded project, no mail."""
import os, json, uuid, hashlib, re, threading
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit
import psycopg2, requests

if not __debug__: raise RuntimeError("Enable assertions")
env=os.environ
dsn=env["OPS03C_DSN"]
u=urlsplit(dsn)
assert u.scheme in ("postgres","postgresql") and u.hostname=="127.0.0.1" and u.path=="/unified_crm_03c2_verify"
assert not u.query and not u.fragment
origin=env["OPS03C_ORIGIN"]
assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}",origin)
project=env["OPS03C_PROJECT_ID"]
assert re.fullmatch("[A-Za-z0-9_-]+",project)
db=psycopg2.connect(dsn)
db.set_session(readonly=True,autocommit=True)
def rows(query,args=()):
    with db.cursor() as c:
        c.execute(query,args)
        return c.fetchall()
assert rows("select current_database()")==[("unified_crm_03c2_verify",)]
print(json.dumps(dict(sha=env["OPS03C_SHA"],project=project,db=u.path)),flush=True)

def request(s,method,path,body=None,expected=200):
    r=s.request(method,origin+path,json=body,headers={"Origin":origin},timeout=25,allow_redirects=False)
    print(method,path,r.status_code,flush=True)
    if expected is not None:
        assert r.status_code==expected,(path,expected,r.status_code)
    return r
def login():
    s=requests.Session()
    s.trust_env=False
    r=request(s,"POST","/api/auth/login",dict(email=env["ADMIN_EMAIL"],password=env["ADMIN_PASSWORD"]))
    assert "admin" in r.json()["user"]["roleCodes"]
    digest=hashlib.sha256(s.cookies["pro_session"].encode()).hexdigest()
    assert rows('select count(*) from "RefreshToken" where token=%s and "revokedAt" is null',(digest,))==[(1,)]
    return s
a,b=login(),login()
actor=rows('select id from "User" where email=%s',(env["ADMIN_EMAIL"].strip().lower(),))[0][0]
def create():
    key=str(uuid.uuid4())
    data=dict(title="C2-"+key,idempotencyKey=key,type="PLATE",materialMode="our_materials")
    p=request(a,"POST","/api/projects/"+project+"/productions",data,201).json()["data"]
    replay=request(a,"POST","/api/projects/"+project+"/productions",data,201).json()["data"]
    assert replay["id"]==p["id"]
    audit=rows('select entity,"actorId","transactionId" from "ProductionHistory" where "productionId"=%s',(p["id"],))
    assert len(audit)==9 and sum(x[0]=="ProductionStage" for x in audit)==8
    assert {x[1] for x in audit}=={actor} and len({x[2] for x in audit})==1
    print("C2_CREATE_REPLAY",p["id"],len(audit),audit[0][2],flush=True)
    assert p["status"]=="planning" and len(p["ProductionStage"])==8
    return "/api/productions/"+p["id"],p

url,p=create()
def snapshot():
    return rows("""select to_jsonb(p)::text,
      (select jsonb_agg(to_jsonb(h) order by h.id)::text from "ProductionHistory" h where h."productionId"=p.id),
      (select jsonb_agg(to_jsonb(s) order by s.id)::text from "ProductionStage" s where s."productionId"=p.id)
      from "Production" p where p.id=%s""",(p["id"],))
def denied(method,path,body=None,code=409):
    before=snapshot()
    request(a,method,path,body,code)
    assert before==snapshot()
    print("UNCHANGED",hashlib.sha256(json.dumps(before).encode()).hexdigest(),flush=True)
# Only disposable clone. Inject a scoped constraint for this new production.
from psycopg2 import sql
write=psycopg2.connect(dsn)
def rejected(query,code):
    before=snapshot()
    try:
        with write.cursor() as c:
            c.execute(query,(p["id"],))
    except psycopg2.Error as exc:
        assert exc.pgcode=="23514" and code in str(exc),exc.pgcode
    else:
        raise AssertionError(code+" missing")
    finally:
        write.rollback()
    assert before==snapshot()
    print("C2_DENIED",code)
rejected('UPDATE "Production" SET progress=80 WHERE id=%s',"PRODUCTION_CONTEXT_REQUIRED")
rejected('UPDATE "ProductionStage" SET status=\'active\' WHERE "productionId"=%s',"PRODUCTION_CONTEXT_REQUIRED")
rejected('DELETE FROM "ProductionHistory" WHERE "productionId"=%s',"PRODUCTION_HISTORY_APPEND_ONLY")
rejected('UPDATE "ProductionHistory" SET action=action WHERE "productionId"=%s',"PRODUCTION_HISTORY_APPEND_ONLY")
check=sql.Identifier("ops03c2_"+uuid.uuid4().hex)
with write,write.cursor() as c:
    c.execute("SET LOCAL lock_timeout='3s'")
    c.execute(sql.SQL('ALTER TABLE "ProductionHistory" ADD CONSTRAINT {} CHECK ("productionId" IS DISTINCT FROM %s) NOT VALID').format(check),(p["id"],))
try:
    denied("PATCH",url,{"progress":23},500)
    print("C2_AUDIT_FAILURE_ROLLED_BACK")
finally:
    with write,write.cursor() as c:
        c.execute(sql.SQL('ALTER TABLE "ProductionHistory" DROP CONSTRAINT {}').format(check))
    write.close()
sentinel="PRIVATE-"+str(uuid.uuid4())
request(a,"PATCH",url,{"progress":23,"notes":sentinel,"attributes":{"probe":sentinel}})
audit=rows('select "beforeState","afterState","changedFields" from "ProductionHistory" where "productionId"=%s order by id desc limit 1',(p["id"],))[0]
assert audit[0]["progress"]==0 and audit[1]["progress"]==23
assert {"notes","attributes","progress"}<=set(audit[2]) and sentinel not in str(audit)
extra=request(a,"POST",url+"/stages",dict(code="EXTRA",name="Extra",order=12),201).json()["data"]
extraurl="/api/stages/"+extra["id"]
request(a,"PATCH",extraurl,dict(status="active"))
request(a,"DELETE",extraurl)
assert rows('select action from "ProductionHistory" where "entityId"=%s order by id',(extra["id"],))==[("stage-add",),("stage-update",),("stage-delete",)]
for status in ["completed","paused","cancelled"]:
    denied("PATCH",url,dict(status=status))
denied("PATCH",url,dict(status="fake"),400)
denied("PATCH",url,dict(progress=100))
request(a,"PATCH",url,dict(status="active",materialsReceived=True))
denied("DELETE",url)
denied("PATCH",url,dict(status="completed"))
stages={r["code"]:"/api/stages/"+r["id"] for r in p["ProductionStage"]}
denied("DELETE",stages["RASKROY"])
denied("PATCH",stages["RASKROY"],dict(code="OTHER"))
for code in ["ZAKAZ_MATERIALOV","POSTUPLENIE","RASKROY","POLIROVKA","KONTROL_KACHESTVA","UPAKOVKA"]:
    request(a,"PATCH",stages[code],dict(status="active"))
    if code=="UPAKOVKA":
        denied("PATCH",url,dict(status="completed"))
    request(a,"PATCH",stages[code],dict(status="completed"))
request(a,"PATCH",url,dict(status="paused"))
denied("PATCH",url,dict(status="completed"))
request(a,"PATCH",url,dict(status="active"))
denied("PATCH",url,dict(status="completed",notes="late"))
gate=threading.Barrier(2)
def race(s):
    gate.wait(timeout=5)
    return request(s,"PATCH",url,dict(status="completed"),None).status_code
with ThreadPoolExecutor(2) as pool:
    statuses=sorted(pool.map(race,[a,b]))
assert statuses==[200,409],statuses
assert rows("""select count(*) from "ProductionHistory" where "entityId"=%s and "beforeState"->>'status'='active' and "afterState"->>'status'='completed'""",(p["id"],))==[(1,)]
done=request(a,"GET",url).json()["data"]
assert done["status"]=="completed" and done["progress"]==100 and done["actualEndDate"]
assert sorted(s["code"] for s in done["ProductionStage"] if s["status"]!="completed")==["DOSTAVKA","MONTAZH"]
for body in [{"status":"active"},{"status":"completed"},{"materialMode":"partner_materials"},
             {"type":"COUNTERTOP","plannedEndDate":"2099-01-02"},{"notes":"late"},
             {"progress":100},{"partnerId":None},{"attributes":{"x":1}},{"materialsReceived":True}]:
    denied("PATCH",url,body)
denied("DELETE",url)
denied("POST",url+"/mail",dict(action="confirm-date",date="2099-05-01"))
denied("POST",url+"/stages",dict(code="late",name="Late",order=8))
denied("PATCH",stages["DOSTAVKA"],dict(status="active"))
denied("DELETE",stages["MONTAZH"])
assert request(a,"GET",url).json()["data"]==done
draft,d=create()
request(a,"DELETE",draft)
request(a,"GET",draft,None,404)
assert rows('select "deletedAt" is not null from "Production" where id=%s',(d["id"],))==[(True,)]
assert rows("""select count(*) from "ProductionHistory" where "entityId"=%s and action='delete' and "afterState"->>'deletedAt' is not null""",(d["id"],))==[(1,)]
print("C2_EVENTS",rows('select action,count(*) from "ProductionHistory" where "productionId"=%s group by action order by action',(p["id"],)))
for client in [a,b]:
    request(client,"POST","/api/auth/logout")
print(json.dumps(dict(result="PASS",production=p["id"],race=statuses,deletedDraft=d["id"],end=done["actualEndDate"])))
