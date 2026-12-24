"""G2 C residual current-contract checks. Disposable local DB only."""
import hashlib, json, os, re, subprocess, sys, threading, uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit
import psycopg2
from psycopg2 import sql
import requests

assert __debug__
e=os.environ; dsn=e["OPS03G_C_DSN"]; u=urlsplit(dsn)
assert u.hostname=="127.0.0.1" and u.path=="/unified_crm_03g_c_verify" and not u.query and not u.fragment
origin=e["OPS03G_C_ORIGIN"]; assert origin=="http://127.0.0.1:3173"
assert subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()==e["OPS03G_C_SHA"]
project=e["OPS03G_C_PROJECT_ID"]
db=psycopg2.connect(dsn); db.autocommit=True; cur=db.cursor()
def rows(q,args=()):
 c=db.cursor(); c.execute(q,args); return c.fetchall()
assert rows("select current_database()")==[("unified_crm_03g_c_verify",)]
def req(s,m,p,b=None,code=None):
 r=s.request(m,origin+p,json=b,headers={"Origin":origin},timeout=30,allow_redirects=False)
 if code is not None: assert r.status_code==code,(m,p,code,r.status_code,r.text[:300])
 return r
a=requests.Session(); a.trust_env=False
r=req(a,"POST","/api/auth/login",dict(email=e["ADMIN_EMAIL"],password=e["ADMIN_PASSWORD"]),200)
actor=r.json()["user"]["id"]; assert "admin" in r.json()["user"]["roleCodes"]
base="/api/projects/"+project+"/productions"
def cmd():
 key=str(uuid.uuid4()); return dict(title="CR-"+key,idempotencyKey=key,type="PLATE",materialMode="our_materials")
def create():
 body=cmd(); p=req(a,"POST",base,body,201).json()["data"]; assert p["status"]=="planning" and len(p["ProductionStage"])==8; return "/api/productions/"+p["id"],p,body
def snap(pid):
 return [rows('select to_jsonb(t)::text from "'+t+'" t where '+col+'=%s order by id',(pid,)) for t,col in [("Production",'"id"'),("ProductionStage",'"productionId"'),("ProductionHistory",'"productionId"'),("ProductionWorkflowOutbox",'"productionId"')]]
def unchanged(method,url,body,code,pid):
 before=snap(pid); req(a,method,url,body,code); after=snap(pid); assert before==after,(url,code); print("CR_UNCHANGED",hashlib.sha256(json.dumps(before).encode()).hexdigest()[:16],flush=True)

# CR-01 current lifecycle validation, including snapshot after cancelled400.
url,p,_=create()
for body,code in [({"status":"cancelled"},400),({"status":"fake"},400),({"status":"paused"},409),({"status":"completed"},409),({"progress":100},409)]:
 unchanged("PATCH",url,body,code,p["id"])
print("CR01_LIFECYCLE_VALIDATION_PASS",flush=True)

# CR-03 mandatory stages protected from delete/rename/recreate.
stages={x["code"]:"/api/stages/"+x["id"] for x in p["ProductionStage"]}
for method,target,body,code in [("DELETE",stages["RASKROY"],None,409),("PATCH",stages["RASKROY"],{"code":"OTHER"},409),("POST",url+"/stages",{"code":"RASKROY","name":"Duplicate","order":50},409)]:
 unchanged(method,target,body,code,p["id"])
print("CR03_STAGE_PROTECTION_PASS",flush=True)

# CR-04 eligible planning draft delete then GET404.
draft,dp,_=create(); deletion=req(a,"DELETE",draft); assert deletion.status_code in (200,204),deletion.text[:200]
assert req(a,"GET",draft,None).status_code==404
assert rows('select "deletedAt" is not null from "Production" where id=%s',(dp["id"],))==[(True,)]
print("CR04_DRAFT_DELETE_PASS",flush=True)

# CR-06 production history exactly nine creates, same actor/txid; replay has no extra audit.
hp,hpprod,hpbody=create()
audit=rows('select entity,"actorId","transactionId",action from "ProductionHistory" where "productionId"=%s',(hpprod["id"],))
assert len(audit)==9 and sum(x[0]=="ProductionStage" for x in audit)==8,(len(audit),audit)
assert {x[1] for x in audit}=={actor} and len({x[2] for x in audit})==1 and all(x[3]=="create" for x in audit),audit
rep=req(a,"POST",base,hpbody,201); assert rep.json()["data"]["id"]==hpprod["id"]
assert rows('select count(*) from "ProductionHistory" where "productionId"=%s',(hpprod["id"],))==[(9,)]
print("CR06_PRODUCTION_HISTORY_PASS",9,audit[0][2],flush=True)

# CR-07 contextless DML forbidden and audit failure rolls back entire progress mutation.
write=psycopg2.connect(dsn)
def rejected(query,code):
 before=snap(hpprod["id"])
 try:
  with write.cursor() as c: c.execute(query,(hpprod["id"],))
 except psycopg2.Error as exc:
  assert exc.pgcode=="23514" and code in str(exc),(exc.pgcode,str(exc)[:200])
 else: raise AssertionError(code+" missing")
 finally: write.rollback()
 assert before==snap(hpprod["id"])
 print("CR07_DENIED",code,flush=True)
rejected('UPDATE "Production" SET progress=80 WHERE id=%s',"PRODUCTION_CONTEXT_REQUIRED")
rejected('UPDATE "ProductionStage" SET status=\'active\' WHERE "productionId"=%s',"PRODUCTION_CONTEXT_REQUIRED")
rejected('DELETE FROM "ProductionHistory" WHERE "productionId"=%s',"PRODUCTION_HISTORY_APPEND_ONLY")
rejected('UPDATE "ProductionHistory" SET action=action WHERE "productionId"=%s',"PRODUCTION_HISTORY_APPEND_ONLY")
check=sql.Identifier("g2cr07_"+uuid.uuid4().hex)
with write,write.cursor() as c:
 c.execute("SET LOCAL lock_timeout='3s'")
 c.execute(sql.SQL('ALTER TABLE "ProductionHistory" ADD CONSTRAINT {} CHECK ("productionId" IS DISTINCT FROM %s) NOT VALID').format(check),(hpprod["id"],))
try:
 unchanged("PATCH",hp,{"progress":23},500,hpprod["id"])
 print("CR07_PRODUCTION_AUDIT_ROLLBACK_PASS",flush=True)
finally:
 with write,write.cursor() as c: c.execute(sql.SQL("ALTER TABLE \"ProductionHistory\" DROP CONSTRAINT {}").format(check))
write.close()

# CR-09 legal cancellation, durable replay identical, immutable metadata/terminal.
cp,cprod,_=create(); cbody={"reason":"G2 CR synthetic cancellation","idempotencyKey":str(uuid.uuid4())}
c1=req(a,"POST",cp+"/cancel",cbody,200); row1=rows('select status from "Production" where id=%s',(cprod["id"],))+rows('select "actorId",reason,"previousStatus","createdAt" from "ProductionCancellation" where "productionId"=%s',(cprod["id"],)); assert row1[0]==("cancelled",) and row1[1][0]==actor and row1[1][1]==cbody["reason"] and row1[1][2]=="planning" and row1[1][3],row1
c2=req(a,"POST",cp+"/cancel",cbody,200); row2=rows('select status from "Production" where id=%s',(cprod["id"],))+rows('select "actorId",reason,"previousStatus","createdAt" from "ProductionCancellation" where "productionId"=%s',(cprod["id"],)); assert row2==row1
before=snap(cprod["id"]); req(a,"PATCH",cp,{"notes":"must not change"},409); req(a,"PATCH",cp,{"status":"active"},409); req(a,"DELETE",cp,None,409); assert snap(cprod["id"])==before
print("CR09_CANCELLATION_PASS",c1.status_code,c2.status_code,flush=True)

# CR-02 quantitative readiness -> active -> mandatory stages -> completion.
bom=e["OPS03G_C_BOM_ITEM_ID"]; stock=e["OPS03G_C_STOCK_ID"]
rp,rprod,_=create()
req(a,"POST","/api/warehouse/"+stock+"/transactions",dict(type="in",quantity=20,idempotencyKey=str(uuid.uuid4())),201)
req(a,"PUT",rp+"/allocation",dict(bomItemId=bom,quantity=3),200)
assert req(a,"GET",rp+"/readiness",None).json()["data"]["productionFullyCovered"] is False
unchanged("PATCH",rp,{"status":"active"},409,rprod["id"])
req(a,"POST",rp+"/reserve",dict(warehouseItemId=stock,bomItemId=bom,quantity=3,reason="G2 CR positive",idempotencyKey=str(uuid.uuid4())),201)
assert req(a,"GET",rp+"/readiness",None).json()["data"]["productionFullyCovered"] is True
req(a,"PATCH",rp,{"status":"active","materialsReceived":True},200)
stages={x["code"]:"/api/stages/"+x["id"] for x in rprod["ProductionStage"]}
req(a,"PATCH",rp,{"status":"completed"},409)
for code in ["ZAKAZ_MATERIALOV","POSTUPLENIE","RASKROY","POLIROVKA","KONTROL_KACHESTVA","UPAKOVKA"]:
 req(a,"PATCH",stages[code],{"status":"active"},200)
 if code=="UPAKOVKA":
  req(a,"PATCH",rp,{"status":"completed"},409)
 req(a,"PATCH",stages[code],{"status":"completed"},200)
second=requests.Session(); second.trust_env=False
req(second,"POST","/api/auth/login",dict(email=e["ADMIN_EMAIL"],password=e["ADMIN_PASSWORD"]),200)
gate=threading.Barrier(2)
def finish(session_obj):
 gate.wait(timeout=5)
 return req(session_obj,"PATCH",rp,{"status":"completed"}).status_code
with ThreadPoolExecutor(max_workers=2) as pool:
 statuses=sorted(pool.map(finish,[a,second]))
assert statuses==[200,409],statuses
print("CR02_CONCURRENT_COMPLETION_PASS",statuses,flush=True)
done=req(a,"GET",rp,None).json()["data"]
assert done["status"]=="completed" and done["progress"]==100 and done["actualEndDate"],(done["status"],done["progress"],done["actualEndDate"])
print("CR02_LIFECYCLE_POSITIVE_PASS",flush=True)

# CR-05 completed production terminal immutability, full snapshots unchanged.
for body in [{"status":"active"},{"status":"completed"},{"materialMode":"partner_materials"},{"type":"COUNTERTOP"},{"notes":"late"},{"progress":100},{"partnerId":None},{"attributes":{"x":1}},{"materialsReceived":True}]:
 unchanged("PATCH",rp,body,409,rprod["id"])
unchanged("DELETE",rp,None,409,rprod["id"])
unchanged("PATCH",stages["DOSTAVKA"],{"status":"active"},409,rprod["id"])
unchanged("DELETE",stages["MONTAZH"],None,409,rprod["id"])
assert req(a,"GET",rp,None).json()["data"]==done
print("CR05_COMPLETED_TERMINAL_PASS",flush=True)
print(json.dumps(dict(result="PASS",cr=["CR01","CR02","CR03","CR04","CR05","CR06","CR07","CR09"],sha=e["OPS03G_C_SHA"])),flush=True)
db.close()
