"""03C.1 only. Disposable local DB, synthetic open funded project, no mail."""
import os, json, uuid, hashlib, re, threading
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit
import psycopg2, requests

if not __debug__: raise RuntimeError("Enable assertions")
env=os.environ
dsn=env["OPS03C_DSN"]
u=urlsplit(dsn)
assert u.scheme in ("postgres","postgresql") and u.hostname=="127.0.0.1" and u.path=="/unified_crm_03c1_verify"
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
assert rows("select current_database()")==[("unified_crm_03c1_verify",)]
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
def create():
    key=str(uuid.uuid4())
    data=dict(title="C1-"+key,idempotencyKey=key,type="PLATE",materialMode="our_materials")
    p=request(a,"POST","/api/projects/"+project+"/productions",data,201).json()["data"]
    assert p["status"]=="planning" and len(p["ProductionStage"])==8
    return "/api/productions/"+p["id"],p

url,p=create()
def snapshot():
    return rows("""select to_jsonb(p)::text,
      (select jsonb_agg(to_jsonb(s) order by s.id)::text from "ProductionStage" s where s."productionId"=p.id)
      from "Production" p where p.id=%s""",(p["id"],))
def denied(method,path,body=None,code=409):
    before=snapshot()
    request(a,method,path,body,code)
    assert before==snapshot()
    print("UNCHANGED",hashlib.sha256(json.dumps(before).encode()).hexdigest(),flush=True)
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
for client in [a,b]:
    request(client,"POST","/api/auth/logout")
print(json.dumps(dict(result="PASS",production=p["id"],race=statuses,deletedDraft=d["id"],end=done["actualEndDate"])))
