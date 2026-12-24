import json,re,sys,threading,concurrent.futures,time,traceback
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit
import psycopg2,psycopg2.extras,requests
ROOT=Path(r'D:\CLAUDE\Project\.crm-monitor'); BASE='http://127.0.0.1:3152'; DB='unified_crm_uat07'; FX=ROOT/'uat07-fixtures.json'; OUT=ROOT/'uat07-results.json'; FIX=json.loads(FX.read_text(encoding='utf-8')); RES=json.loads(OUT.read_text(encoding='utf-8')); R=RES.get('checks',[]); CRED={u['email']:u for u in json.loads((ROOT/'ops08-stand-credentials.json').read_text(encoding='utf-8-sig'))}; RAW=__import__('re').search(r'^DATABASE_URL=(.*)$',Path(r'D:\CLAUDE\Project\unified-crm-finance\apps\web\.env').read_text(encoding='utf-8'),re.M).group(1).strip().strip('"'); p=urlsplit(RAW); DSN=urlunsplit((p.scheme,p.netloc,'/'+DB,p.query,p.fragment)); STAMP=FIX['stamp']
def db(sql,par=()):
 c=psycopg2.connect(DSN); c.autocommit=True; c.set_session(readonly=True); cur=c.cursor(cursor_factory=psycopg2.extras.RealDictCursor); cur.execute(sql,par); rows=[dict(x) for x in cur.fetchall()]; c.close(); return rows
def one(sql,par=()):
 r=db(sql,par); return r[0] if r else None
def save():
 FX.write_text(json.dumps(FIX,ensure_ascii=False,indent=2,default=str),encoding='utf-8'); OUT.write_text(json.dumps(RES,ensure_ascii=False,indent=2,default=str),encoding='utf-8')
def ck(sid,title,ok,detail,extra=None):
 R.append({'id':sid,'title':title,'ok':bool(ok),'detail':detail,'extra':extra}); RES['checks']=R; print(('PASS' if ok else 'FAIL'),sid,detail[:700],flush=True); save()
def js(r):
 try:return r.json()
 except:return {}
def login(e):
 s=requests.Session(); r=s.post(BASE+'/api/auth/login',json={'email':e,'password':CRED[e]['password']},timeout=30); assert r.status_code==200; return s
def state(wid):
 return {'item':one('SELECT id,name,article,quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE id=%s',(wid,)),'tx':db('SELECT id,type,quantity,"bomItemId","projectId","reservationId","purchaseRequestItemId" FROM "WarehouseTransaction" WHERE "warehouseItemId"=%s ORDER BY "createdAt"',(wid,)),'reservations':db('SELECT id,"projectId","bomItemId",quantity,remaining,"purchaseRequestItemId" FROM "WarehouseReservation" WHERE "warehouseItemId"=%s ORDER BY "createdAt"',(wid,))}
def stock(s,label,art,qty):
 nm='UAT07 '+label+' '+STAMP
 if FIX['items'].get(label): return FIX['items'][label]
 r=s.post(BASE+'/api/warehouse',json={'name':nm,'article':'UAT07-'+art+'-'+STAMP,'quantity':qty,'unit':'шт'},timeout=30); assert r.status_code==201,(r.status_code,r.text[:200]); FIX['items'][label]=js(r)['data']['id']; save(); return FIX['items'][label]
S={e:login(e) for e in ['admin@local','director@local','manager-a@local','manager-b@local','supply@local','accountant@local','storekeeper@local','technologist@local','installer@local']}; AD,SD,MA,MB,SUP,ACC,STORE,TECH,INS=[S[e] for e in ['admin@local','director@local','manager-a@local','manager-b@local','supply@local','accountant@local','storekeeper@local','technologist@local','installer@local']]
try:
 # WH-06 fresh race cards
 r1=stock(SUP,'race1b','R1B',10); r2=stock(SUP,'race2b','R2B',5)
 def postclone(s,path,body):
  s2=requests.Session(); s2.cookies.update(s.cookies); return s2.post(BASE+path,json=body,timeout=60)
 bar=threading.Barrier(2)
 def send_out():
  bar.wait(); return postclone(SUP,f'/api/warehouse/{r1}/transactions',{'type':'out','quantity':7,'notes':'UAT07 concurrent out'})
 with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex: ro=list(ex.map(lambda _:send_out(),range(2)))
 st1=state(r1); ins=SUP.post(BASE+f'/api/warehouse/{r1}/transactions',json={'type':'out','quantity':4,'notes':'UAT07 insufficient'},timeout=30); st1b=state(r1)
 bar=threading.Barrier(2)
 def race_reserve(): bar.wait(); return postclone(SUP,f'/api/warehouse/{r2}/transactions',{'type':'reserve','quantity':3,'notes':'UAT07 race reserve'})
 def race_out(): bar.wait(); return postclone(SUP,f'/api/warehouse/{r2}/transactions',{'type':'out','quantity':3,'notes':'UAT07 race out'})
 with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex: f1=ex.submit(race_reserve); f2=ex.submit(race_out); rr2=[f1.result(),f2.result()]
 st2=state(r2); ok6=sorted([x.status_code for x in ro])==[201,400] and st1['item']['quantity']==3 and st1['item']['availableQty']==3 and len(st1['tx'])==1 and ins.status_code==400 and st1b==st1 and sorted([x.status_code for x in rr2])==[201,400] and len(st2['tx'])==1 and st2['item']['availableQty']==2 and st2['item']['quantity']-st2['item']['reservedQty']==2 and st2['item']['quantity']>=0
 ck('WH-06','Недостаток остатка; конкурентное списание; гонка reserve/out',ok6,f'concurrent out7×2→{[x.status_code for x in ro]}, final qty={st1["item"]["quantity"]} avail={st1["item"]["availableQty"]} tx={len(st1["tx"])}; insufficient out4→{ins.status_code} unchanged={st1b==st1}; reserve3/out3→{[x.status_code for x in rr2]}, final {st2["item"]}, tx={[(x["type"],x["quantity"]) for x in st2["tx"]]}',{'race1':st1['item'],'race2':st2['item']})
 # WH-07
 rel=stock(SUP,'rel','REL',10); s1=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'reserve','quantity':3,'notes':'UAT07 reserve3'},timeout=30); s2=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'release','quantity':1,'notes':'UAT07 partial release'},timeout=30); s3=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'release','quantity':2,'notes':'UAT07 full release'},timeout=30); st=state(rel); s4=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'release','quantity':1,'notes':'UAT07 overrelease'},timeout=30); st2=state(rel); ok7=s1.status_code==201 and s2.status_code==201 and s3.status_code==201 and st['item']['reservedQty']==0 and st['item']['availableQty']==10 and st['item']['quantity']==10 and s4.status_code in (400,409) and st2==st
 ck('WH-07','Частичное и полное освобождение резерва',ok7,f'reserve3→{s1.status_code}; release1→{s2.status_code}; release2→{s3.status_code}; final {st["item"]}; over-release→{s4.status_code}, unchanged={st2==st}',{'tx':[(x['type'],x['quantity']) for x in st['tx']]})
 # WH-08 get pfx from FIX fp created earlier
 pfx=FIX['fp']; pfx['supplier']='93a6f943-c3de-4f52-aafd-bd8a30fe9828'; pa=pfx['items']['UAT07 PartA '+STAMP]; pb=pfx['items']['UAT07 PartB '+STAMP]
 p=MA.post(BASE+'/api/purchase-requests',json={'projectId':pfx['pid'],'supplierId':pfx['supplier'],'idempotencyKey':'UAT07-PR-PARTIAL-'+STAMP,'number':'UAT07-PARTIAL-'+STAMP,'items':[{'bomItemId':pa,'quantity':2,'price':10,'warehouseReservation':{'warehouseItemId':FIX['items']['pa'],'quantity':2}},{'bomItemId':pb,'quantity':3,'price':20,'warehouseReservation':{'warehouseItemId':FIX['items']['pb'],'quantity':2}}]},timeout=50); assert p.status_code==201,(p.status_code,p.text[:500]); pr=js(p)['data']; FIX['cancelPr']=pr['id']; FIX['cancelLines']={x['bomItemId']:x['id'] for x in pr['PurchaseRequestItem']}; save()
 recv=MA.patch(BASE+f'/api/purchase-requests/items/{FIX["cancelLines"][pa]}/receive',timeout=60); midA=state(FIX['items']['pa']); midB=state(FIX['items']['pb']); cancel=MA.patch(BASE+f'/api/purchase-requests/{FIX["cancelPr"]}/status',json={'status':'cancelled','reason':'UAT07 partial cancellation after receipt'},timeout=60); endA=state(FIX['items']['pa']); endB=state(FIX['items']['pb']); ok8=recv.status_code==200 and cancel.status_code==200 and endA['item']['quantity']==7 and endB['item']['quantity']==5 and endA['item']['reservedQty']==0 and endB['item']['reservedQty']==0 and any(x['type']=='in' and x['quantity']==2 for x in endA['tx']) and not any(x['type']=='out' and x['quantity']==2 for x in endA['tx'])
 ck('WH-08','Частичная приёмка и отмена: полученное сохранено, остаток освобождён',ok8,f'receiveA→{recv.status_code}; mid QA={midA["item"]}, QB={midB["item"]}; cancel→{cancel.status_code}; final QA={endA["item"]}, QB={endB["item"]}; QA in retained={any(x["type"]=="in" for x in endA["tx"])}; reservations after cancel={len(endA["reservations"])+len(endB["reservations"])}',{'midA':midA,'endA':endA,'endB':endB})
 # WH-09 closed period
 period=time.strftime('%Y-%m'); per=stock(SUP,'period','PER',5); close=ACC.post(BASE+'/api/accounting/periods/close',json={'period':period,'note':'UAT07 closed period rollback'},timeout=40); closed_id=js(close).get('data',{}).get('id'); beforeP=state(per); blocked=SUP.post(BASE+f'/api/warehouse/{per}/transactions',json={'type':'out','quantity':1,'notes':'UAT07 closed period'},timeout=30); midP=state(per); reopened=retry=endP=None
 if close.status_code in (200,201):
  reopened=ACC.post(BASE+f'/api/accounting/periods/{closed_id}/reopen',json={'reason':'UAT07 cleanup after rollback check'},timeout=40); retry=SUP.post(BASE+f'/api/warehouse/{per}/transactions',json={'type':'out','quantity':1,'notes':'UAT07 after reopen'},timeout=30); endP=state(per)
 ok9=close.status_code in (200,201) and blocked.status_code in (400,409) and midP==beforeP and reopened is not None and reopened.status_code==200 and retry.status_code==201 and endP['item']['quantity']==4 and len(endP['tx'])==1
 ck('WH-09','Закрытый финансовый период: отказ, rollback, reopen, повтор',ok9,f'close {period}→{close.status_code}; out closed→{blocked.status_code}, unchanged={midP==beforeP}; reopen→{getattr(reopened,"status_code",None)}; retry→{getattr(retry,"status_code",None)}, final qty={endP["item"]["quantity"] if endP else None}, tx={len(endP["tx"]) if endP else None}; msg={js(blocked).get("message")}',{'closedId':closed_id,'blocked':js(blocked)})
 # WH-10 roles
 role=stock(SUP,'roles','ROLES',50); matrix=[]
 for email,s in S.items():
  gr=s.get(BASE+'/api/warehouse',timeout=30); gd=s.get(BASE+f'/api/warehouse/{role}',timeout=30); wr=s.post(BASE+f'/api/warehouse/{role}/transactions',json={'type':'reserve','quantity':1,'notes':'UAT07 role probe '+email},timeout=30); matrix.append({'email':email,'readList':gr.status_code,'readDetail':gd.status_code,'writeReserve':wr.status_code})
 anon=requests.get(BASE+'/api/warehouse',timeout=30); anonW=requests.post(BASE+f'/api/warehouse/{role}/transactions',json={'type':'reserve','quantity':1},timeout=30); stRole=state(role); allowed=[x for x in matrix if x['writeReserve']==201]; unauthorized=[x for x in matrix if x['writeReserve']!=201]; ok10=anon.status_code==401 and anonW.status_code==401 and all(x['writeReserve'] in (401,403,404) for x in unauthorized) and stRole['item']['reservedQty']==len(allowed) and len(stRole['tx'])==len(allowed); FIX['roleMatrix']=matrix; save(); print('ROLE_MATRIX',[(x['email'],x['readList'],x['readDetail'],x['writeReserve']) for x in matrix],'anon',anon.status_code,anonW.status_code,flush=True)
 ck('WH-10','Роли: чтение и изменение (фактическая матрица)',ok10,f'matrix email/list/detail/writeReserve={[(x["email"],x["readList"],x["readDetail"],x["writeReserve"]) for x in matrix]}; anon list/write={anon.status_code}/{anonW.status_code}; allowed writes={len(allowed)}, reserve tx={len(stRole["tx"])}, reservedQty={stRole["item"]["reservedQty"]}',{'matrix':matrix})
 # WH-11
 items=db('SELECT id,name,quantity,"reservedQty","availableQty" FROM "WarehouseItem" ORDER BY "createdAt"'); bad=[]; neg=[]; resdiff=[]
 for it in items:
  if it['quantity']<0 or it['reservedQty']<0 or it['availableQty']<0: neg.append(it)
  if abs((it['quantity']-it['reservedQty'])-it['availableQty'])>1e-6: bad.append(it)
  ar=float(one('SELECT COALESCE(sum(remaining),0) AS s FROM "WarehouseReservation" WHERE "warehouseItemId"=%s AND remaining>0',(it['id'],))['s'])
  if abs(float(it['reservedQty'])-ar)>1e-6: resdiff.append({'id':it['id'],'name':it['name'],'reservedQty':it['reservedQty'],'sumRemaining':ar})
 outs=db("SELECT id,quantity,\"unitCost\",\"warehouseItemId\" FROM \"WarehouseTransaction\" WHERE type='out' AND \"bomItemId\" IS NOT NULL"); valok=all(x['unitCost'] is not None for x in outs); totalval=sum(float(x['quantity'])*float(x['unitCost']) for x in outs if x['unitCost'] is not None)
 ck('WH-11','Количественная и стоимостная сверка',len(neg)==0 and len(bad)==0 and len(resdiff)==0 and valok,f'items={len(items)} negative={len(neg)} available≠qty−reserved={len(bad)} reservedQty≠Σ addressed remaining={len(resdiff)} missing unitCost on BOM out={not valok}; discrepancies sample={resdiff[:8]}; negative sample={[(x["name"],x["quantity"],x["reservedQty"],x["availableQty"]) for x in neg[:5]]}; valued BOM out total={totalval}',{'resdiff':resdiff,'neg':neg,'bad':bad})
 print('SUMMARY',sum(1 for x in R if x['ok']),'/',len(R),flush=True)
except Exception as e:
 print('FATAL',repr(e),traceback.format_exc(),flush=True); ck('FATAL','execution error',False,repr(e)+' '+traceback.format_exc().splitlines()[-2])
finally:
 save()
 for s in S.values():
  try:s.post(BASE+'/api/auth/logout',timeout=10)
  except:pass
