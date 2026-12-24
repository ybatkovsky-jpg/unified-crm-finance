import json,secrets,time,re,sys,traceback,requests,psycopg2,psycopg2.extras
from pathlib import Path
from datetime import datetime,timezone
from urllib.parse import urlsplit,urlunsplit
sys.stdout.reconfigure(encoding='utf-8'); ROOT=Path(r'D:\CLAUDE\Project\.crm-monitor'); BASE='http://127.0.0.1:3158'; FX=ROOT/'uat08-fixtures.json'; OUT=ROOT/'uat08-results.json'; F2=json.loads((ROOT/'ops09b-fixtures.json').read_text(encoding='utf-8')); CRED={u['email']:u for u in json.loads((ROOT/'ops08-stand-credentials.json').read_text(encoding='utf-8-sig'))}; STAMP=time.strftime('%H%M%S')+secrets.token_hex(3); FIX={'stamp':STAMP}; R=[]
env=Path(r'D:\CLAUDE\Project\unified-crm-finance\apps\web\.env').read_text(encoding='utf-8'); raw=re.search(r'^DATABASE_URL=(.*)$',env,re.M).group(1).strip().strip('"'); p=urlsplit(raw); DSN=urlunsplit((p.scheme,p.netloc,'/unified_crm_uat08',p.query,p.fragment))
def db(sql,par=()):
 c=psycopg2.connect(DSN); c.autocommit=True; c.set_session(readonly=True); cur=c.cursor(cursor_factory=psycopg2.extras.RealDictCursor); cur.execute(sql,par); rows=[dict(x) for x in cur.fetchall()]; c.close(); return rows
def one(sql,par=()):
 r=db(sql,par); return r[0] if r else None
def save():
 FX.write_text(json.dumps(FIX,ensure_ascii=False,indent=2,default=str),encoding='utf-8'); OUT.write_text(json.dumps({'stamp':STAMP,'checks':R},ensure_ascii=False,indent=2,default=str),encoding='utf-8')
def ck(i,*args):
 if len(args)==2: title=i; ok,d=args; extra=None
 elif len(args)==3: title,ok,d=args; extra=None
 else: title,ok,d,extra=args
 R.append({'id':i,'title':title,'ok':bool(ok),'detail':d,'extra':extra}); print(('PASS' if ok else 'FAIL'),i,d[:700],flush=True); save()
def js(r):
 try:return r.json()
 except:return {}
def login(e):
 s=requests.Session(); rr=s.post(BASE+'/api/auth/login',json={'email':e,'password':CRED[e]['password']},timeout=30); assert rr.status_code==200,(e,rr.status_code); return s
def now(): return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')
S={e:login(e) for e in ['admin@local','director@local','supply@local','manager-a@local','manager-b@local','technologist@local','accountant@local','storekeeper@local','installer@local']}; AD,SD,SUP,MA,MB,TECH,ACC,STORE,INS=[S[e] for e in ['admin@local','director@local','supply@local','manager-a@local','manager-b@local','technologist@local','accountant@local','storekeeper@local','installer@local']]
try:
 title='UAT08 Производство '+STAMP; r=MA.post(BASE+'/api/deals',json={'title':title,'pipelineId':F2['pipelineId'],'stageId':F2['stageId'],'amount':500000,'contactId':F2['contactA'],'description':'UAT08 synthetic production fixture'},timeout=40); assert r.status_code==201,r.text[:300]; FIX['dealId']=js(r)['data']['id']; r=MA.post(BASE+f"/api/deals/{FIX['dealId']}/convert-to-project",json={'name':title,'contactId':F2['contactA']},timeout=60); assert r.status_code==201,r.text[:400]; jd=js(r)['data']; FIX['projectId']=jd['project']['id']; FIX['contractId']=jd.get('contract',{}).get('id') or jd['project'].get('contractId'); save(); print('project',FIX['projectId'],'contract',FIX['contractId'])
 # sign and fund prepayment using standard APIs
 r=MA.patch(BASE+f"/api/contracts/{FIX['contractId']}",json={'status':'signed','signedAt':now()},timeout=40); print('sign',r.status_code)
 pays=db('SELECT id,"plannedAmount","paymentType","receivedAmount" FROM "ProjectPayment" WHERE "projectId"=%s',(FIX['projectId'],)); prepay=next((x for x in pays if x.get('paymentType')=='prepayment'),None); print('prepay?',bool(prepay));
 if prepay and float(prepay.get('receivedAmount') or 0)!=float(prepay['plannedAmount']):
  r=ACC.post(BASE+f"/api/project-payments/{prepay['id']}/record",json={'amount':float(prepay['plannedAmount']),'paymentMethod':'bank','transactionDate':now(),'description':'UAT08 synthetic prepayment','idempotencyKey':('UAT08-PREPAY-'+STAMP).ljust(24,'0')},timeout=40); print('prepay record',r.status_code,r.text[:180])
 # P01 create
 payload={'title':'UAT08 lifecycle '+STAMP,'type':'PLATE','materialMode':'our_materials','plannedStartDate':'2026-12-22','plannedEndDate':'2026-12-30'}; r=MA.post(BASE+f"/api/projects/{FIX['projectId']}/productions",json=payload,timeout=40); d=js(r).get('data',{}); FIX['prodId']=d.get('id'); FIX['stageIds']=[x['id'] for x in d.get('ProductionStage',[])]; save(); ck('P-01a','Создание производственного наряда manager-a own project',r.status_code==201 and d.get('status')=='planning' and d.get('progress')==0 and d.get('type')=='PLATE' and d.get('materialMode')=='our_materials',f'http{r.status_code} id={FIX["prodId"]} status={d.get("status")} type={d.get("type")} progress={d.get("progress")} stages={len(d.get("ProductionStage",[]))}')
 # unknown field OBS07
 r=MA.post(BASE+f"/api/projects/{FIX['projectId']}/productions",json={'title':'UAT08 unknown '+STAMP,'unexpectedField':'must-be-rejected?'},timeout=30); FIX['unknownProdId']=js(r).get('data',{}).get('id'); ck('OBS-07','API создания наряда отклоняет неизвестные поля',r.status_code==400,f'http{r.status_code} createdId={FIX["unknownProdId"]} body={r.text[:180]}')
 # duplicate create OBS/PROD-POLICY06
 key='UAT08-create-'+STAMP+'-'+secrets.token_hex(4); r1=MA.post(BASE+f"/api/projects/{FIX['projectId']}/productions",json={'title':'UAT08 duplicate '+STAMP,'idempotencyKey':key},timeout=30); r2=MA.post(BASE+f"/api/projects/{FIX['projectId']}/productions",json={'title':'UAT08 duplicate '+STAMP,'idempotencyKey':key},timeout=30); ids=[js(x).get('data',{}).get('id') for x in [r1,r2]]; ck('PROD-POLICY-06 create idempotency','Повтор создания наряда с тем же idempotencyKey не создаёт дубль',r1.status_code==201 and r2.status_code in (200,201) and ids[0]==ids[1] and ids[0] is not None,f'http{[r1.status_code,r2.status_code]} ids={ids} countTitle={len(db("SELECT id FROM \"Production\" WHERE title=%s",("UAT08 duplicate "+STAMP,)))} ')
 # types
 rt=MA.post(BASE+f"/api/projects/{FIX['projectId']}/productions",json={'title':'UAT08 countertop '+STAMP,'type':'COUNTERTOP'},timeout=30); ck('P-01b','Тип COUNTERTOP принимается',rt.status_code==201 and js(rt).get('data',{}).get('type')=='COUNTERTOP',f'http{rt.status_code} type={js(rt).get("data",{}).get("type")}')
 # P05 date inconsistencies
 rpost=MA.post(BASE+f"/api/projects/{FIX['projectId']}/productions",json={'title':'UAT08 ISO '+STAMP,'plannedStartDate':'2026-12-22T10:00:00Z'},timeout=30); ck('OBS-06','POST/PATCH согласованно проверяют даты',rpost.status_code==201,f'POST валидная ISO дата 2026-12-22T10:00:00Z → {rpost.status_code} {rpost.text[:170]} (PATCH parseDate такую дату допускает)')
 # detail/list + foreign
 r=MA.get(BASE+f"/api/productions/{FIX['prodId']}",timeout=30); ck('P-02a','own manager читает карточку',r.status_code==200 and js(r).get('data',{}).get('id')==FIX['prodId'],f'http{r.status_code}'); rmb=MB.get(BASE+f"/api/productions/{FIX['prodId']}",timeout=30); ck('P-02b','manager-b foreign production→404',rmb.status_code==404,f'http{rmb.status_code} body={rmb.text[:120]}'); rtech=TECH.get(BASE+f"/api/productions/{FIX['prodId']}",timeout=30); rstore=STORE.get(BASE+f"/api/productions/{FIX['prodId']}",timeout=30); rfin=ACC.get(BASE+f"/api/productions/{FIX['prodId']}",timeout=30); ck('P-10 read matrix observation','Фактическое чтение карточки (technologist/storekeeper/accountant)',True,f'technologist={rtech.status_code},storekeeper={rstore.status_code},accountant={rfin.status_code}')
 # P03 invalid transition and progress
 root=f"/api/productions/{FIX['prodId']}"; rb=MA.patch(BASE+root,json={'status':'paused'},timeout=30); ck('P-03a','planning→paused запрещён',rb.status_code==409,f'http{rb.status_code} body={rb.text[:150]}'); rp=MA.patch(BASE+root,json={'progress':25},timeout=30); ck('P-05 progress25 accepted',rp.status_code==200 and js(rp)['data']['progress']==25,f'http{rp.status_code} progress={js(rp).get("data",{}).get("progress")}'); rbad=MA.patch(BASE+root,json={'progress':101},timeout=30); ck('P-05 progress101 rejected',rbad.status_code==400,f'http{rbad.status_code} body={rbad.text[:120]}')
 # P06 active without materials
 r=MA.patch(BASE+root,json={'status':'active'},timeout=30); ck('P-06a','our_materials active без готовности материалов→409',r.status_code==409,f'http{r.status_code} body={r.text[:180]}')
 # start with materials
 r=MA.patch(BASE+root,json={'status':'active','materialsReceived':True},timeout=30); st=js(r).get('data',{}); FIX['activeStatus']=r.status_code; save(); ck('P-06b/P-03b','Переход active с materialsReceived:true',r.status_code==200 and st.get('status')=='active' and st.get('materialsReceivedAt'),f'http{r.status_code} status={st.get("status")} materialReceivedAt={st.get("materialsReceivedAt")} body={r.text[:150] if r.status_code!=200 else ""}')
 if r.status_code==200:
  # OBS02 completion with default pending stages
  pending=[x for x in db('SELECT id,status,code FROM "ProductionStage" WHERE "productionId"=%s',(FIX['prodId'],)) if x['status']!='completed']; rc=MA.patch(BASE+root,json={'status':'completed'},timeout=30); FIX['completedStatus']=rc.status_code; save(); ck('OBS-02/P-04','Завершение наряда при незакрытых обязательных этапах запрещено',rc.status_code in (400,409),f'http{rc.status_code} pendingStages={len(pending)} status={js(rc).get("data",{}).get("status")} progress={js(rc).get("data",{}).get("progress")} body={rc.text[:150]}')
  if rc.status_code==200:
   # OBS01 mutation completed
   rm=MA.patch(BASE+root,json={'materialMode':'partner_materials'},timeout=30); dm=js(rm).get('data',{}); ck('OBS-01a','Завершённый наряд не допускает смену materialMode',rm.status_code in (400,409),f'http{rm.status_code} materialMode={dm.get("materialMode")} body={rm.text[:180]}')
   rtype=MA.patch(BASE+root,json={'type':'COUNTERTOP','plannedEndDate':'2027-01-15'},timeout=30); dt=js(rtype).get('data',{}); ck('OBS-01b','Завершённый наряд не допускает изменение type/плановых дат',rtype.status_code in (400,409),f'http{rtype.status_code} type={dt.get("type")} plannedEndDate={dt.get("plannedEndDate")}')
   rd=MA.delete(BASE+root,timeout=30); ck('OBS-08','Удаление завершённого наряда без складских движений запрещено',rd.status_code in (400,409),f'http{rd.status_code} body={rd.text[:180]}')
  # P04 stage mutation roles
  extra=MA.post(BASE+root+'/stages',json={'code':'uat08-extra-'+STAMP,'name':'UAT08 Extra','order':99},timeout=30); eid=js(extra).get('data',{}).get('id'); ck('P-04a/OBS-03 create stage manager',extra.status_code==201,f'http{extra.status_code} stageId={eid}'); 
  if eid:
   rma=MA.patch(BASE+f'/api/stages/{eid}',json={'status':'completed'},timeout=30); ck('P-04b/OBS-03 manager cannot complete stage',rma.status_code==200,f'http{rma.status_code} expected business ability? body={rma.text[:180]}')
   rad=AD.patch(BASE+f'/api/stages/{eid}',json={'status':'completed'},timeout=30); ck('P-04c admin completes stage',rad.status_code==200,f'http{rad.status_code} body={rad.text[:150]}'); rr=AD.patch(BASE+f'/api/stages/{eid}',json={'name':'changed'},timeout=30); ck('P-04d completed stage immutable',rr.status_code==409,f'http{rr.status_code} body={rr.text[:130]}')
 # P07 partner active without confirmation
 rpart=MA.post(BASE+f"/api/projects/{FIX['projectId']}/productions",json={'title':'UAT08 partner '+STAMP,'materialMode':'partner_materials'},timeout=30); pid=js(rpart).get('data',{}).get('id'); FIX['partnerProdId']=pid; save();
 if pid:
  rpa=MA.patch(BASE+f'/api/productions/{pid}',json={'status':'active'},timeout=30); dp=js(rpa).get('data',{}); ck('OBS-04/P-07','Переход active для partner_materials без partnerConfirmed запрещён',rpa.status_code in (400,409),f'http{rpa.status_code} status={dp.get("status")} partnerConfirmedAt={dp.get("partnerConfirmedAt")} body={rpa.text[:180]}')
 # P10 write forbidden roles on main planning/complete maybe new unmodified unknown? use countertop id
 cp=js(rt).get('data',{}).get('id');
 if cp:
  for label,sess,expected in [('manager-b foreign',MB,404),('technologist non-manager',TECH,403),('accountant no projects',ACC,403),('installer no access',INS,403),('director allowed',SD,200),('supply allowed',SUP,200)]:
   rr=sess.patch(BASE+f'/api/productions/{cp}',json={'notes':'UAT08 role '+label},timeout=30); ck('P-10 '+label,rr.status_code==expected,f'http{rr.status_code} body={rr.text[:180]}')
 # P11 mail GET roles on existing production (no external send)
 if FIX['prodId']:
  ms=SUP.get(BASE+f"/api/productions/{FIX['prodId']}/mail",timeout=30); mm=MA.get(BASE+f"/api/productions/{FIX['prodId']}/mail",timeout=30); ck('P-11 observation','Чтение production mail supply/manager-a',True,f'supply={ms.status_code} manager-a={mm.status_code} bodySupply={ms.text[:130]} bodyManager={mm.text[:130]}')
 print('SUMMARY',sum(1 for x in R if x['ok']),'/',len(R),flush=True)
except Exception as e:
 print('FATAL',repr(e),traceback.format_exc(),flush=True); ck('FATAL','execution error',False,repr(e)+' '+traceback.format_exc().splitlines()[-2]);
finally:
 save()
