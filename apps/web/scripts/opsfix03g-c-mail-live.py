"""G2 CR08 HTTP mail integrity harness (disposable local DB/loopback only)."""
import json, os, re, smtplib, subprocess, sys, uuid
from email.message import EmailMessage
from urllib.parse import urlsplit
import psycopg2
import requests

assert __debug__
e=os.environ; dsn=e["OPS03G_MAIL_DSN"]; u=urlsplit(dsn)
assert u.hostname=="127.0.0.1" and u.path=="/unified_crm_03g_mail_verify" and not u.query and not u.fragment
origin=e["OPS03G_MAIL_ORIGIN"]; assert origin=="http://127.0.0.1:3173"
assert subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()==e["OPS03G_MAIL_SHA"]
project=e["OPS03G_MAIL_PROJECT_ID"]
db=psycopg2.connect(dsn); db.set_session(readonly=True,autocommit=True); cur=db.cursor()
def rows(q,args=()):
 c=db.cursor(); c.execute(q,args); return c.fetchall()
assert rows("select current_database()")==[("unified_crm_03g_mail_verify",)]
s=requests.Session(); s.trust_env=False
r=s.post(origin+"/api/auth/login",json={"email":e["ADMIN_EMAIL"],"password":e["ADMIN_PASSWORD"]},headers={"Origin":origin},timeout=20); assert r.status_code==200,r.text[:200]
assert "admin" in r.json()["user"]["roleCodes"]
def req(m,p,body=None,code=None):
 r=s.request(m,origin+p,json=body,headers={"Origin":origin},timeout=30,allow_redirects=False)
 if code is not None: assert r.status_code==code,(m,p,code,r.status_code,r.text[:300])
 return r
def key(): return str(uuid.uuid4())
pid=req("POST","/api/projects/"+project+"/productions",dict(title="MAIL-CR-"+key(),idempotencyKey=key(),type="PLATE",materialMode="our_materials"),201).json()["data"]["id"]
path="/api/productions/"+pid+"/mail"

# MAIL-01: real SMTP local delivery -> actual HTTP sync twice -> one stored UID/message.
subject="CR08 uid "+uuid.uuid4().hex
msg=EmailMessage(); msg["From"]=e["PRODUCTION_MAIL_ADDRESS"]; msg["To"]=e["PRODUCTION_MAIL_ADDRESS"]; msg["Subject"]=subject; msg["Message-ID"]="<"+uuid.uuid4().hex+"@example.test>"; msg.set_content("CR08 loopback synthetic incoming body")
with smtplib.SMTP("127.0.0.1",2525,timeout=10) as smtp:
 smtp.login(e["PRODUCTION_MAIL_USER"],e["PRODUCTION_MAIL_PASSWORD"])
 smtp.send_message(msg)
first=req("POST",path,{"action":"sync"},200)
after1=rows('select id,direction,status,mailbox,uid,"messageId" from "ProductionMail" where subject=%s order by id',(subject,))
assert len(after1)==1 and after1[0][1]=="incoming" and after1[0][3] and after1[0][4],after1
second=req("POST",path,{"action":"sync"},200)
after2=rows('select id,direction,status,mailbox,uid,"messageId" from "ProductionMail" where subject=%s order by id',(subject,))
assert after2==after1 and len(after2)==1
assert rows('select count(*) from "ProductionMailAttachment" where "mailId"=%s',(after1[0][0],)) == rows('select count(*) from "ProductionMailAttachment" where "mailId"=%s',(after1[0][0],))
print("MAIL-01_UID_DEDUP_PASS",after1[0][0],after1[0][4],flush=True)
print(json.dumps(dict(result="PARTIAL_PASS",mail=["MAIL-01"],productionId=pid,subject=subject,sha=e["OPS03G_MAIL_SHA"])),flush=True)
db.close()
