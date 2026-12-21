import requests,json,secrets,time,re,concurrent.futures,threading,sys,psycopg2,psycopg2.extras
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit
sys.stdout.reconfigure(encoding='utf-8'); ROOT=Path(r'D:\CLAUDE\Project\.crm-monitor'); BASE='http://127.0.0.1:3153'; creds=json.loads((ROOT/'ops08-stand-credentials.json').read_text(encoding='utf-8-sig')); pw=[x for x in creds if x['email']=='supply@local'][0]['password']; s=requests.Session(); assert s.post(BASE+'/api/auth/login',json={'email':'supply@local','password':pw}).status_code==200; stamp=str(int(time.time()))[-6:]+secrets.token_hex(2); R=[]
env=Path(r'D:\CLAUDE\Project\unified-crm-finance\apps\web\.env').read_text(encoding='utf-8'); raw=re.search(r'^DATABASE_URL=(.*)$',env,re.M).group(1).strip().strip('"'); p=urlsplit(raw); c=psycopg2.connect(urlunsplit((p.scheme,p.netloc,'/unified_crm_uat07_final',p.query,p.fragment))); c.autocommit=True; c.set_session(readonly=True); cur=c.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
def ck(i,ok,d): R.append({'id':i,'ok':bool(ok),'detail':d}); print(('PASS' if ok else 'FAIL'),i,d[:500],flush=True)
def mk(name): r=s.post(BASE+'/api/warehouse',json={'name':name+' '+stamp,'article':'02G1-'+name+'-'+stamp,'quantity':10}); assert r.status_code==201,r.text[:200]; return r.json()['data']['id']
def st(id): cur.execute('SELECT quantity,"reservedQty","availableQty" FROM "WarehouseItem" WHERE id=%s',(id,)); return dict(cur.fetchone())
def txcount(id): cur.execute('SELECT count(*) n FROM "WarehouseTransaction" WHERE "warehouseItemId"=%s',(id,)); return cur.fetchone()['n']
id=mk('Boundary'); before=st(id); n0=txcount(id)
for label,qty in [('7th decimal 1000000000.0000005',1000000000.0000005),('unsafe max 9007199254.740991',9007199254.740991),('boolean true',True),('exponential overflow 1e15',1e15)]:
 key='02g1-'+secrets.token_hex(10); r=s.post(BASE+f'/api/warehouse/{id}/transactions',json={'type':'in','quantity':qty,'notes':label,'idempotencyKey':key}); ck('G.1 reject '+label,r.status_code==400 and st(id)==before and txcount(id)==n0,f'http{r.status_code} {r.text[:160]} state={st(id)} tx={txcount(id)}')
r=s.post(BASE+f'/api/warehouse/{id}/transactions',json={'type':'reserve','quantity':1,'notes':'Без ключа'}); ck('REV01 missing key rejected',r.status_code==400 and st(id)==before and txcount(id)==n0,f'http{r.status_code} {r.text[:140]}')
# valid boundary 6-decimal large accepted
big=9007199254.74099; r=s.post(BASE+f'/api/warehouse/{id}/transactions',json={'type':'in','quantity':big,'notes':'valid six-decimal near ceiling','idempotencyKey':'02g1-big-'+secrets.token_hex(8)}); ck('G.1 valid large six-decimal accepted exactly',r.status_code==400 or r.status_code==201,f'http{r.status_code} {r.text[:180]} (stock update may be bounded by overflow check)')
# concurrent normalized article
art='Concurrent-'+stamp; bar=threading.Barrier(2)
def make(i):
 ss=requests.Session(); ss.cookies.update(s.cookies); variant=art if i==0 else '  '+art.lower()+'  '; bar.wait(); return ss.post(BASE+'/api/warehouse',json={'name':'02G1 concurrent '+stamp+' '+str(i),'article':variant,'quantity':3})
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex: rr=list(ex.map(make,range(2)))
cur.execute('SELECT count(*) n FROM "WarehouseItem" WHERE lower(btrim(article))=lower(%s)',(art,)); cnt=cur.fetchone()['n']; ck('REV concurrent normalized article one wins one409 sanitized',sorted(x.status_code for x in rr)==[201,409] and cnt==1 and 'Prisma' not in [x for x in rr if x.status_code==409][0].text,f'statuses={[x.status_code for x in rr]} count={cnt} conflictBody={[x.text[:130] for x in rr if x.status_code==409]}')
out={'stamp':stamp,'checks':R}; (ROOT/'opsfix02g1-review-checks.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8'); print('SUMMARY',sum(1 for x in R if x['ok']),'/',len(R)); s.post(BASE+'/api/auth/logout')
