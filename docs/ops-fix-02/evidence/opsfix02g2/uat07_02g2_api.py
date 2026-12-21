"""UAT-07 warehouse API checks on isolated unified_crm_uat07. All business mutations via HTTP API; SQL read-only verification."""
import json,re,secrets,sys,time,traceback,threading,concurrent.futures
from datetime import datetime,timezone
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit
import psycopg2,psycopg2.extras,requests
sys.stdout.reconfigure(encoding='utf-8')
ROOT=Path(r'D:\CLAUDE\Project\.crm-monitor'); BASE='http://127.0.0.1:3153'; DB='unified_crm_uat07_final'; FX=ROOT/'uat07-02g2-fixtures.json'; OUT=ROOT/'uat07-02g2-results.json'
CRED={u['email']:u for u in json.loads((ROOT/'ops08-stand-credentials.json').read_text(encoding='utf-8-sig'))}; F2=json.loads((ROOT/'ops09b-fixtures.json').read_text())
FIX=json.loads(FX.read_text(encoding='utf-8')) if FX.exists() else {}; STAMP=FIX.get('stamp') or time.strftime('%H%M%S')+secrets.token_hex(2); FIX['stamp']=STAMP
RAW=__import__('re').search(r'^DATABASE_URL=(.*)$',Path(r'D:\CLAUDE\Project\unified-crm-finance\apps\web\.env').read_text(encoding='utf-8'),re.M).group(1).strip().strip('"'); p=urlsplit(RAW); DSN=urlunsplit((p.scheme,p.netloc,'/'+DB,p.query,p.fragment)); R=[]

_orig_post=requests.Session.post
def _with_required_key(self,url,*a,**kw):
 if re.search(r'/api/warehouse/[^/]+/transactions$',str(url)) and isinstance(kw.get('json'),dict) and 'idempotencyKey' not in kw['json']:
  j=dict(kw['json']); j['idempotencyKey']='autokey-'+secrets.token_hex(12); kw['json']=j
 return _orig_post(self,url,*a,**kw)
requests.Session.post=_with_required_key
def db(sql,par=()):
 c=psycopg2.connect(DSN); c.autocommit=True; c.set_session(readonly=True); cur=c.cursor(cursor_factory=psycopg2.extras.RealDictCursor); cur.execute(sql,par); rows=[dict(x) for x in cur.fetchall()]; c.close(); return rows
def one(sql,par=()):
 rr=db(sql,par); return rr[0] if rr else None
def save(): FX.write_text(json.dumps(FIX,ensure_ascii=False,indent=2,default=str),encoding='utf-8'); OUT.write_text(json.dumps({'stamp':STAMP,'checks':R},ensure_ascii=False,indent=2,default=str),encoding='utf-8')
def ck(sid,title,ok,detail,extra=None): R.append({'id':sid,'title':title,'ok':bool(ok),'detail':detail,'extra':extra}); print(('PASS' if ok else 'FAIL'),sid,detail[:850],flush=True); save(); return ok
def expect(c,m):
 if not c: raise RuntimeError(m)
def js(r):
 try:return r.json()
 except:return {}
def login(e):
 s=requests.Session(); rr=s.post(BASE+'/api/auth/login',json={'email':e,'password':CRED[e]['password']},timeout=30); expect(rr.status_code==200,f'login {e} {rr.status_code}'); return s
def state(wid):
 item=one('SELECT id,name,article,quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE id=%s',(wid,)); tx=db('SELECT id,type,quantity,"bomItemId","projectId","reservationId","purchaseRequestItemId" FROM "WarehouseTransaction" WHERE "warehouseItemId"=%s ORDER BY "createdAt"',(wid,)); rs=db('SELECT id,"projectId","bomItemId",quantity,remaining,"purchaseRequestItemId" FROM "WarehouseReservation" WHERE "warehouseItemId"=%s ORDER BY "createdAt"',(wid,)); return {'item':item,'tx':tx,'reservations':rs}
def create_stock(s,name,article,quantity=10,unit='шт'):
 rr=s.post(BASE+'/api/warehouse',json={'name':name,'article':article,'category':'UAT07', 'quantity':quantity,'minQuantity':0,'unit':unit,'location':'UAT07-изолированный'},timeout=30); return rr
def newpr(s,fx,lines,key=None,supplier=None,extra=None):
 items=[]
 for x in lines:
  q=dict(bomItemId=x['id'],quantity=x['qty'],price=x.get('price',25))
  if x.get('reserve') is not None: q['warehouseReservation']={'warehouseItemId':x['reserve']['item'],'quantity':x['reserve']['qty']}
  items.append(q)
 b={'projectId':fx['pid'],'supplierId':supplier or fx.get('supplier') or '93a6f943-c3de-4f52-aafd-bd8a30fe9828','idempotencyKey':key or ('UAT07-PR-'+secrets.token_hex(10)),'number':'UAT07-'+secrets.token_hex(5).upper(),'items':items}
 if extra: b.update(extra)
 return s.post(BASE+'/api/purchase-requests',json=b,timeout=50)
def mkfx(label,items,supplier='93a6f943-c3de-4f52-aafd-bd8a30fe9828'):
 key=label
 if FIX.get(key): return FIX[key]
 tag=label+'-'+STAMP; rr=MA.post(BASE+'/api/deals',json={'title':'UAT07 '+tag,'pipelineId':F2['pipelineId'],'stageId':F2['stageId'],'amount':10000,'contactId':F2['contactA'],'description':'UAT07 isolated warehouse fixture'},timeout=40); expect(rr.status_code==201,f'deal {rr.status_code} {rr.text[:200]}'); did=js(rr)['data']['id']; rr=MA.post(BASE+f'/api/deals/{did}/convert-to-project',json={'name':'UAT07 '+tag,'contactId':F2['contactA']},timeout=60); expect(rr.status_code==201,f'convert {rr.status_code} {rr.text[:200]}'); pid=js(rr)['data']['project']['id']; dataitems=[{'rowNumber':i+1,'name':x['name'],'article':x['article'],'category':'UAT07','quantity':x['qty'],'unit':x.get('unit','шт'),'price':x.get('price',25),'supplierId':supplier,'isFromWarehouse':False} for i,x in enumerate(items)]; rr=MA.post(BASE+'/api/bom',json={'projectId':pid,'items':dataitems},timeout=40); expect(rr.status_code==201,f'bom {rr.status_code} {rr.text[:300]}'); bd=js(rr)['data']; bid=bd['id']; rr=MA.post(BASE+f'/api/bom/{bid}/lock',timeout=30); expect(rr.status_code==200,f'lock {rr.status_code}'); bis=bd.get('items') or bd.get('BOMItem'); fx={'pid':pid,'dealId':did,'bid':bid,'supplier':supplier,'items':{x['name']:x['id'] for x in bis}}; FIX[key]=fx; save(); return fx
try:
 S={e:login(e) for e in ['admin@local','director@local','manager-a@local','manager-b@local','supply@local','accountant@local','storekeeper@local','technologist@local','installer@local']}; AD,SD,MA,MB,SUP,ACC,STORE,TECH,INS=[S[e] for e in ['admin@local','director@local','manager-a@local','manager-b@local','supply@local','accountant@local','storekeeper@local','technologist@local','installer@local']]
 # WH-01
 nm='UAT07 Stock '+STAMP; art='UAT07-ART-'+STAMP; rr=create_stock(SUP,nm,art,10); expect(rr.status_code==201,f'warehouse create {rr.status_code} {rr.text[:300]}'); item=js(rr)['data']['id']; FIX.setdefault('items',{})['main']=item; save(); st=state(item); ok1=st['item']['quantity']==10 and st['item']['reservedQty']==0 and st['item']['availableQty']==10
 neg=create_stock(SUP,'UAT07 Negative '+STAMP,'UAT07-NEG-'+STAMP,-5); dup1=create_stock(SUP,'UAT07 Dup One '+STAMP,'UAT07-DUP-'+STAMP,2); dup2=create_stock(SUP,'UAT07 Dup Two '+STAMP,'UAT07-DUP-'+STAMP,2); negid=js(neg).get('data',{}).get('id'); dupid=js(dup2).get('data',{}).get('id');
 ok1=ok1 and neg.status_code==400 and dup2.status_code in (400,409)
 ck('WH-01','Создание складской карточки; дубль артикула; отрицательное количество',ok1,f'create201 id={item} qty10 reserved0 available10; negative qty-5→HTTP{neg.status_code} id={negid}; duplicate article {art} second→HTTP{dup2.status_code} id={dupid}',{'negative':js(neg),'duplicate':js(dup2)})
 # fixtures for receipts/releases
 pfx=mkfx('fp',[{'name':'UAT07 Receipt '+STAMP,'article':'UAT07-RCPT-'+STAMP,'qty':5,'price':100},{'name':'UAT07 Own '+STAMP,'article':'UAT07-OWN-'+STAMP,'qty':10,'price':25},{'name':'UAT07 PartA '+STAMP,'article':'UAT07-PA-'+STAMP,'qty':2,'price':10},{'name':'UAT07 PartB '+STAMP,'article':'UAT07-PB-'+STAMP,'qty':3,'price':20}]); pfx['supplier']='93a6f943-c3de-4f52-aafd-bd8a30fe9828'
 # stock cards for BOM-linked flows with matching name/article
 for key,whname,artname,qty in [('rcpt','UAT07 Receipt '+STAMP,'UAT07-RCPT-'+STAMP,10),('own','UAT07 Own '+STAMP,'UAT07-OWN-'+STAMP,10),('pa','UAT07 PartA '+STAMP,'UAT07-PA-'+STAMP,5),('pb','UAT07 PartB '+STAMP,'UAT07-PB-'+STAMP,5)]:
  if not FIX['items'].get(key):
   rr=create_stock(SUP,whname,artname,qty); expect(rr.status_code==201,f'stock {key} {rr.status_code} {rr.text[:200]}'); FIX['items'][key]=js(rr)['data']['id']; save()
 # WH-02 direct receipt + concurrent repeat
 if not FIX.get('rcptItem'):
  p=newpr(SUP,pfx,[{'id':pfx['items']['UAT07 Receipt '+STAMP],'qty':5,'price':100}],key='UAT07-PR-RCPT-'+STAMP); expect(p.status_code==201,f'PR rcpt {p.status_code} {p.text[:300]}'); FIX['rcptPr']=js(p)['data']['id']; FIX['rcptItem']=js(p)['data']['PurchaseRequestItem'][0]['id']; save()
 bar=threading.Barrier(2)
 def recv():
  s2=requests.Session(); s2.cookies.update(MA.cookies); bar.wait(); return s2.patch(BASE+f'/api/purchase-requests/items/{FIX["rcptItem"]}/receive',timeout=70)
 with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex: rs=list(ex.map(lambda _:recv(),range(2)))
 stR=state(FIX['items']['rcpt']); tr=[x for x in stR['tx'] if x.get('purchaseRequestItemId')==FIX['rcptItem'] and x['type']=='in']; ck('WH-02','Приход из закупки; конкурентная повторная приёмка',sorted([x.status_code for x in rs])==[200,409] and stR['item']['quantity']==15 and stR['item']['availableQty']==15 and len(tr)==1,f'receive concurrent→{[x.status_code for x in rs]}; quantity10→15 available10→15; in-tx trace count={len(tr)} id={tr[0]["id"] if tr else None}',{'statuses':[x.status_code for x in rs]})
 # WH-03 reservation via request
 ownid=pfx['items']['UAT07 Own '+STAMP]
 if not FIX.get('ownPr'):
  p=newpr(SUP,pfx,[{'id':ownid,'qty':10,'price':25,'reserve':{'item':FIX['items']['own'],'qty':5}}],key='UAT07-PR-OWN-'+STAMP); expect(p.status_code==201,f'PR own {p.status_code} {p.text[:300]}'); FIX['ownPr']=js(p)['data']['id']; FIX['ownItem']=js(p)['data']['PurchaseRequestItem'][0]['id']; save()
 stO=state(FIX['items']['own']); rres=stO['reservations'][0] if stO['reservations'] else None; ck('WH-03','Адресное резервирование под заявку',stO['item']['quantity']==10 and stO['item']['reservedQty']==5 and stO['item']['availableQty']==5 and len(stO['reservations'])==1 and rres['remaining']==5 and rres['purchaseRequestItemId']==FIX['ownItem'],f'quantity10 reserved5 available5; reservation remaining5 id={rres["id"] if rres else None}, project={rres["projectId"] if rres else None}, bomItem={rres["bomItemId"] if rres else None}',{'reservation':rres})
 # WH-04 actual idempotency support on warehouse endpoint
 idemItem=FIX['items'].get('idem')
 if not idemItem:
  rr=create_stock(SUP,'UAT07 Idem '+STAMP,'UAT07-IDEM-'+STAMP,5); expect(rr.status_code==201,'idem stock'); idemItem=js(rr)['data']['id']; FIX['items']['idem']=idemItem; save()
 key='UAT07-WH-IDEM-'+STAMP; payload={'type':'reserve','quantity':1,'idempotencyKey':key,'notes':'UAT07 idempotency probe'}; a1=SUP.post(BASE+f'/api/warehouse/{idemItem}/transactions',json=payload,timeout=30); a2=SUP.post(BASE+f'/api/warehouse/{idemItem}/transactions',json=payload,timeout=30); stI=state(idemItem); ck('WH-04','Повтор reserve/idempotency (фактическая поддержка)',a1.status_code==201 and a2.status_code in (200,201) and stI['item']['reservedQty']==1 and len([x for x in stI['tx'] if x['type']=='reserve'])==1,f'identical warehouse POST twice with idempotencyKey→{[a1.status_code,a2.status_code]}; reservedQty={stI["item"]["reservedQty"]}, reserve-tx={len([x for x in stI["tx"] if x["type"]=="reserve"])}. Idempotency field accepted/ignored, duplicate movement if >1',{'responses':[js(a1),js(a2)]})
 # WH-05 own out consumes own reservation; foreign project cannot use it
 if not FIX.get('ownIssue'):
  rr=MA.post(BASE+f'/api/warehouse/{FIX["items"]["own"]}/transactions',json={'type':'out','quantity':4,'bomItemId':ownid,'notes':'UAT07 own issue'},timeout=40); FIX['ownIssue']=rr.status_code; FIX['ownIssueBody']=js(rr); save()
 stO2=state(FIX['items']['own']); okown=FIX['ownIssue']==201 and abs(stO2['item']['quantity']-6)<1e-9 and abs(stO2['item']['reservedQty']-1)<1e-9 and abs(stO2['item']['availableQty']-5)<1e-9 and any(x['type']=='out' and abs(x['quantity']-4)<1e-9 for x in stO2['tx'])
 # foreign project with same material; share stock card
 if not FIX.get('fpForeign'):
  FIX['fpForeign']=mkfx('fpforeign',[{'name':'UAT07 Own '+STAMP,'article':'UAT07-OWN-'+STAMP,'qty':10,'price':25}]); save()
 fbom=FIX['fpForeign']['items']['UAT07 Own '+STAMP]
 if not FIX.get('foreignAttempt'):
  rr=MA.post(BASE+f'/api/warehouse/{FIX["items"]["own"]}/transactions',json={'type':'out','quantity':6,'bomItemId':fbom,'notes':'UAT07 foreign reservation attempt'},timeout=40); FIX['foreignAttempt']={'status':rr.status_code,'body':js(rr)}; save()
 stO3=state(FIX['items']['own']); okfor=FIX['foreignAttempt']['status'] in (400,403,409) and stO3['item']==stO2['item'] and len(stO3['tx'])==len(stO2['tx'])
 ck('WH-05','Списание own reservation; запрет потребления чужого резерва',okown and okfor,f'own out4→HTTP{FIX["ownIssue"]}; after {stO["item"]} → {stO2["item"]} (qty/res/avail), own release/out present; foreign project out6 reserved resource→HTTP{FIX["foreignAttempt"]["status"]}, state unchanged={okfor}; msg={FIX["foreignAttempt"]["body"].get("message")}',{'afterOwn':stO2['item'],'foreign':FIX['foreignAttempt']})
 # WH-06 insuff + concurrent plain out; reserve vs out race
 def mkplain(label,art,qty):
  if not FIX['items'].get(label):
   rr=create_stock(SUP,'UAT07 '+label+' '+STAMP,'UAT07-'+art+'-'+STAMP,qty); expect(rr.status_code==201,f'plain {label}'); FIX['items'][label]=js(rr)['data']['id']; save()
  return FIX['items'][label]
 r1=mkplain('race1','R1',10); r2=mkplain('race2','R2',5)
 def plain(s,item,body,bar):
  s2=requests.Session(); s2.cookies.update(s.cookies); bar.wait(); return s2.post(BASE+f'/api/warehouse/{item}/transactions',json=body,timeout=50)
 def race(item,body):
  barrier=threading.Barrier(2)
  with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex: return list(ex.map(lambda _:plain(SUP,item,body,barrier),range(2)))
 ro=race(r1,{'type':'out','quantity':7,'notes':'UAT07 concurrent out'})
 stR1=state(r1); insuff=SUP.post(BASE+f'/api/warehouse/{r1}/transactions',json={'type':'out','quantity':4,'notes':'UAT07 insufficient'},timeout=30); stR1b=state(r1)
 def race2():
  barrier=threading.Barrier(2)
  with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
   a=ex.submit(plain,SUP,r2,{'type':'reserve','quantity':3,'notes':'UAT07 race reserve'},barrier)
   b=ex.submit(plain,SUP,r2,{'type':'out','quantity':3,'notes':'UAT07 race out'},barrier)
   return [a.result(),b.result()]
 rr2=race2()
 stR2=state(r2); ok6=sorted([x.status_code for x in ro])==[201,400] and abs(stR1['item']['quantity']-3)<1e-9 and stR1['item']['availableQty']==3 and len([x for x in stR1['tx'] if x['type']=='out'])==1 and len([x for x in stR1['tx'] if x['type']=='in'])==1 and insuff.status_code==400 and stR1b==stR1 and sorted([x.status_code for x in rr2])==[201,400] and stR2['item']['availableQty']==2 and stR2['item']['quantity']-stR2['item']['reservedQty']==2 and ((rr2[0].status_code==201 and stR2['item']['quantity']==5 and stR2['item']['reservedQty']==3 and len([x for x in stR2['tx'] if x['type']=='reserve'])==1 and len([x for x in stR2['tx'] if x['type']=='out'])==0) or (rr2[1].status_code==201 and stR2['item']['quantity']==2 and stR2['item']['reservedQty']==0 and len([x for x in stR2['tx'] if x['type']=='out'])==1 and len([x for x in stR2['tx'] if x['type']=='reserve'])==0))
 ck('WH-06','Недостаток остатка; конкурентное списание; гонка reserve/out',ok6,f'concurrent out7×2→{[x.status_code for x in ro]}, final qty={stR1["item"]["quantity"]} avail={stR1["item"]["availableQty"]} tx={len(stR1["tx"])}; insufficient out4→{insuff.status_code} unchanged={stR1b==stR1}; reserve3/out3 race→{[x.status_code for x in rr2]}, final {stR2["item"]}, tx={[(x["type"],x["quantity"]) for x in stR2["tx"]]}',{'race1':stR1['item'],'race2':stR2['item']})
 # WH-07 plain partial/full release; addressed release via reservation DELETE/cancel
 rel=mkplain('rel','REL',10); sr1=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'reserve','quantity':3,'notes':'UAT07 reserve3'},timeout=30); sr2=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'release','quantity':1,'notes':'UAT07 partial release1'},timeout=30); sr3=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'release','quantity':2,'notes':'UAT07 full release2'},timeout=30); stRel=state(rel); sr4=SUP.post(BASE+f'/api/warehouse/{rel}/transactions',json={'type':'release','quantity':1,'notes':'UAT07 overrelease'},timeout=30); stRel2=state(rel); ok7=sr1.status_code==201 and sr2.status_code==201 and sr3.status_code==201 and stRel['item']['reservedQty']==0 and stRel['item']['availableQty']==10 and stRel['item']['quantity']==10 and sr4.status_code in (400,409) and stRel2==stRel
 ck('WH-07','Частичное и полное освобождение резерва',ok7,f'generic reserve3→201; release1→{sr2.status_code}; release2→{sr3.status_code}; final {stRel["item"]}; over-release1→{sr4.status_code} unchanged={stRel2==stRel}',{'tx':[(x['type'],x['quantity']) for x in stRel['tx']]})
 # WH-08 partial receive then cancel: two items with separate stock cards/reservations
 pa=pfx['items']['UAT07 PartA '+STAMP]; pb=pfx['items']['UAT07 PartB '+STAMP]
 if not FIX.get('cancelPr'):
  p=newpr(SUP,pfx,[{'id':pa,'qty':2,'price':10,'reserve':{'item':FIX['items']['pa'],'qty':2}},{'id':pb,'qty':3,'price':20,'reserve':{'item':FIX['items']['pb'],'qty':2}}],key='UAT07-PR-PARTIAL-'+STAMP); expect(p.status_code==201,f'PR partial {p.status_code} {p.text[:300]}'); FIX['cancelPr']=js(p)['data']['id']; FIX['cancelLines']={x['bomItemId']:x['id'] for x in js(p)['data']['PurchaseRequestItem']}; save()
 recvA=MA.patch(BASE+f'/api/purchase-requests/items/{FIX["cancelLines"][pa]}/receive',timeout=60); expA=state(FIX['items']['pa']); expB=state(FIX['items']['pb']); cancel=MA.patch(BASE+f'/api/purchase-requests/{FIX["cancelPr"]}/status',json={'status':'cancelled','reason':'UAT07 partial cancellation after receipt'},timeout=60); endA=state(FIX['items']['pa']); endB=state(FIX['items']['pb']); ok8=recvA.status_code==200 and cancel.status_code==200 and endA['item']['quantity']==7 and endB['item']['quantity']==5 and endA['item']['reservedQty']==0 and endB['item']['reservedQty']==0 and any(x['type']=='in' and abs(x['quantity']-2)<1e-9 for x in endA['tx']) and not any(x['type']=='out' and abs(x['quantity']-2)<1e-9 for x in endA['tx'])
 ck('WH-08','Частичная приёмка и отмена: полученное сохранено, остаток освобождён',ok8,f'receiveA→{recvA.status_code}, afterReceive QA={expA["item"]}, QB={expB["item"]}; cancel→{cancel.status_code}; final QA={endA["item"]}, QB={endB["item"]}; QA in-tx retained={any(x["type"]=="in" for x in endA["tx"])}; reservations after cancel={endA["reservations"]},{endB["reservations"]}',{'afterReceiveA':expA,'afterCancelA':endA,'afterCancelB':endB})
 # WH-09 closed period
 period=time.strftime('%Y-%m'); per=mkplain('period','PER',5); close=ACC.post(BASE+'/api/accounting/periods/close',json={'period':period,'note':'UAT07 closed period rollback'},timeout=40); cst=close.status_code; closed_id=js(close).get('data',{}).get('id'); beforeP=state(per); blocked=SUP.post(BASE+f'/api/warehouse/{per}/transactions',json={'type':'out','quantity':1,'notes':'UAT07 closed period'},timeout=30); midP=state(per); reopened=None; retry=None; endP=None
 if close.status_code in (200,201):
  reopened=ACC.post(BASE+f'/api/accounting/periods/{closed_id}/reopen',json={'reason':'UAT07 cleanup after rollback check'},timeout=40); retry=SUP.post(BASE+f'/api/warehouse/{per}/transactions',json={'type':'out','quantity':1,'notes':'UAT07 after reopen'},timeout=30); endP=state(per)
 ok9=close.status_code in (200,201) and blocked.status_code in (400,409) and midP==beforeP and reopened is not None and reopened.status_code==200 and retry is not None and retry.status_code==201 and endP['item']['quantity']==4 and len([x for x in endP['tx'] if x['type']=='out'])==1 and len([x for x in endP['tx'] if x['type']=='in'])==1
 ck('WH-09','Закрытый финансовый период: отказ, rollback, reopen и повтор',ok9,f'close {period}→{close.status_code}; out during closed→{blocked.status_code}, state unchanged={midP==beforeP}; reopen→{getattr(reopened,"status_code",None)}; retry out→{getattr(retry,"status_code",None)}, final qty={endP["item"]["quantity"] if endP else None}, tx={len(endP["tx"]) if endP else None}; msg={js(blocked).get("message")}',{'closedId':closed_id,'blocked':js(blocked)})
 # WH-10 role read/write matrix (use isolated role card)
 rolecard=mkplain('roles','ROLES',50); matrix=[]
 for email,s in S.items():
  gr=s.get(BASE+'/api/warehouse',timeout=30); gd=s.get(BASE+f'/api/warehouse/{rolecard}',timeout=30); wr=s.post(BASE+f'/api/warehouse/{rolecard}/transactions',json={'type':'reserve','quantity':1,'notes':'UAT07 role probe '+email},timeout=30); matrix.append({'email':email,'readList':gr.status_code,'readDetail':gd.status_code,'writeReserve':wr.status_code})
 anon=requests.get(BASE+'/api/warehouse',timeout=30); anonW=requests.post(BASE+f'/api/warehouse/{rolecard}/transactions',json={'type':'reserve','quantity':1},timeout=30); FIX['roleMatrix']=matrix; save(); print('ROLE_MATRIX',[(x['email'],x['readList'],x['readDetail'],x['writeReserve']) for x in matrix],'anon',anon.status_code,anonW.status_code,flush=True)
 # categorize writes only for actual allowed roles; unauthorized actor write attempts must not change state
 stRole=state(rolecard); allowed=[x for x in matrix if x['writeReserve']==201]; unauthorized=[x for x in matrix if x['writeReserve'] not in (201,)]; ok10=anon.status_code==401 and anonW.status_code==401 and all(x['writeReserve'] in (401,403,404) for x in unauthorized) and len(stRole['reservations'])==len(allowed) and stRole['item']['reservedQty']==len(allowed)
 # note generic reserve has no WarehouseReservation rows; check tx count equals allowed
 ok10=ok10 and len([x for x in stRole['tx'] if x['type']=='reserve'])==len(allowed)
 ck('WH-10','Роли: чтение и изменение (фактическая матрица)',ok10,f'role matrix (email,list,detail,writeReserve)={[(x["email"],x["readList"],x["readDetail"],x["writeReserve"]) for x in matrix]}; anonymous list/write={anon.status_code}/{anonW.status_code}; allowed writes={len(allowed)}, reserve tx={len(stRole["tx"])}, reservedQty={stRole["item"]["reservedQty"]}',{'matrix':matrix})
 # WH-11 reconciliation all warehouse items and valued movements
 items=db('SELECT id,name,article,quantity,"reservedQty","availableQty" FROM "WarehouseItem" ORDER BY "createdAt"'); bad_avail=[]; neg=[]; resdiff=[]; txdiff=[]; val=[]
 for it in items:
  if it['quantity']<0 or it['reservedQty']<0 or it['availableQty']<0: neg.append(it)
  if abs((it['quantity']-it['reservedQty'])-it['availableQty'])>1e-6: bad_avail.append(it)
  ar=one('SELECT COALESCE(sum(remaining),0) AS s FROM "WarehouseReservation" WHERE "warehouseItemId"=%s AND remaining>0',(it['id'],))['s']; # addressed only; compare to reservedQty only if no unaddressed
  # count total generic/addressed deductions by tx not straightforward; report difference
  if abs(float(it['reservedQty'])-float(ar))>1e-6: resdiff.append({'id':it['id'],'name':it['name'],'reservedQty':it['reservedQty'],'addressedRemaining':ar})
  s=one("SELECT COALESCE(sum(CASE WHEN type='in' THEN quantity WHEN type='out' THEN -quantity ELSE 0 END),0) AS net FROM \"WarehouseTransaction\" WHERE \"warehouseItemId\"=%s",(it['id'],)); # quantity net from txs (initial qty from create has no tx)
  # stored initial quantity not tracked separately; only record summaries below
 outs=db("SELECT \"warehouseItemId\",quantity,\"unitCost\",\"bomItemId\" FROM \"WarehouseTransaction\" WHERE type='out' AND \"bomItemId\" IS NOT NULL")
 valok=all(x['unitCost'] is not None for x in outs)
 ck('WH-11','Количественная и стоимостная сверка',len(neg)==0 and len(bad_avail)==0 and len(resdiff)==0 and valok,f'warehouse items={len(items)}; negative={len(neg)}; available≠quantity−reserved={len(bad_avail)}; reservedQty≠Σ addressed remaining={len(resdiff)}; valued BOM out missing unitCost={not valok}; discrepancies sample={resdiff[:4]}; negative sample={[(x["name"],x["quantity"],x["reservedQty"],x["availableQty"]) for x in neg[:4]]}',{'bad_avail':bad_avail,'resdiff':resdiff,'neg':neg})
 print('SUMMARY',sum(1 for x in R if x['ok']),'/',len(R),flush=True)
except Exception as e:
 print('FATAL',repr(e),traceback.format_exc(),flush=True); ck('FATAL','execution error',False,repr(e)+' '+traceback.format_exc().splitlines()[-2]);
finally:
 save()
 for s in S.values():
  try:s.post(BASE+'/api/auth/logout',timeout=10)
  except:pass
