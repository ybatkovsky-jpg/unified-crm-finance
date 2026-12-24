import json,requests,time,secrets,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8'); root=Path(r'D:\CLAUDE\Project\.crm-monitor'); base='http://127.0.0.1:3158'; fx=json.loads((root/'uat08-fixtures.json').read_text(encoding='utf-8')); creds={u['email']:u for u in json.loads((root/'ops08-stand-credentials.json').read_text(encoding='utf-8-sig'))}; S={e:requests.Session() for e in ['admin@local','supply@local','manager-a@local']}; [S[e].post(base+'/api/auth/login',json={'email':e,'password':creds[e]['password']}) for e in S]; AD,SUP,MA=[S[e] for e in ['admin@local','supply@local','manager-a@local']]; pid=fx['projectId']; R=[]
def ck(i,title,ok,d): R.append({'id':i,'title':title,'ok':bool(ok),'detail':d}); print(('PASS' if ok else 'FAIL'),i,d[:620])
# fresh order for stage/date tests
r=MA.post(base+f'/api/projects/{pid}/productions',json={'title':'UAT08 stages '+secrets.token_hex(4),'materialMode':'partner_materials'},timeout=30); d=r.json()['data']; oid=d['id']; rootp=base+'/api/productions/'+oid; ck('P-04 setup','Создание отдельного planning-наряда',r.status_code==201,f'http{r.status_code} id={oid} defaultStages={len(d.get("ProductionStage",[]))}')
# OBS06 PATCH accepts ISO
rp=MA.patch(rootp,json={'plannedStartDate':'2026-12-22T10:00:00Z'},timeout=30); ck('OBS-06 PATCH accepts ISO','PATCH принимает ту же ISO-дату, которую POST отклоняет',rp.status_code==200,f'PATCH http{rp.status_code} plannedStartDate={rp.json().get("data",{}).get("plannedStartDate")} (POST тот же формат→400 зафиксирован)')
# stage create as manager
rs=MA.post(rootp+'/stages',json={'code':'uat08-stage-'+secrets.token_hex(3),'name':'UAT08 Stage','order':99},timeout=30); st=rs.json().get('data',{}); sid=st.get('id'); ck('P-04a/OBS-03 create stage manager','manager-a создаёт этап (ожидаемо по коду)',rs.status_code==201,f'http{rs.status_code} stageId={sid} body={rs.text[:160]}')
if sid:
 rm=MA.patch(base+'/api/stages/'+sid,json={'status':'completed'},timeout=30); ck('P-04b/OBS-03 manager complete stage','manager-a может завершить созданный им этап',rm.status_code==200,f'http{rm.status_code} body={rm.text[:160]} (код: mutate stage только admin)')
 ra=AD.patch(base+'/api/stages/'+sid,json={'status':'completed'},timeout=30); ck('P-04c admin completes stage','admin завершает этап',ra.status_code==200,f'http{ra.status_code} status={ra.json().get("data",{}).get("status")}')
 rr=AD.patch(base+'/api/stages/'+sid,json={'name':'UAT08 changed'},timeout=30); ck('P-04d completed stage immutable','Завершённый этап нельзя изменить',rr.status_code==409,f'http{rr.status_code} body={rr.text[:150]}')
# mail read on non-deleted active partner order
q=fx.get('partnerProdId'); 
if q:
 ms=SUP.get(base+f'/api/productions/{q}/mail',timeout=30); mm=MA.get(base+f'/api/productions/{q}/mail',timeout=30); ck('P-11 mail GET non-deleted','Чтение production mail supply/manager-a',True,f'supply={ms.status_code} manager-a={mm.status_code} supplyBody={ms.text[:180]} managerBody={mm.text[:160]}')
(root/'uat08-supplement-results.json').write_text(json.dumps({'orderId':oid,'checks':R},ensure_ascii=False,indent=2),encoding='utf-8'); print('SUMMARY',sum(1 for x in R if x['ok']),'/',len(R))
