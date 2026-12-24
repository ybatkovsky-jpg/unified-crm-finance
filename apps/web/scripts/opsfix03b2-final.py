"""Run from apps/web. Only disposable local synthetic DBs."""
import sys, os, re, json, time, subprocess as sp, socket, hashlib, uuid, shutil
from pathlib import Path
from urllib.parse import urlsplit
import psycopg2, requests
from psycopg2 import sql
if not __debug__: raise RuntimeError("Assertions required")
env = os.environ
assert env["OPS03B_LOCAL_ONLY"]=="synthetic-no-external-mail"
root=Path.cwd()
assert root.parts[-2:]==("apps","web")
def git(*args):
    return sp.check_output(["git",*args]).decode("utf-8-sig").strip()
sha=git("rev-parse","HEAD")
assert sha==env["OPS03B_SHA"] and not git("status","--porcelain","--untracked-files=no")
gold="54157774771f59e075d5e8e1482f06c6ca3d67eb"
monitor=Path(env["OPS03B_MONITOR"]).resolve()
for f in ["ops08-stand-credentials.json","ops09b-fixtures.json"]:
    assert (monitor/f).is_file()
creds={u["email"]:u["password"] for u in json.loads((monitor/"ops08-stand-credentials.json").read_text(encoding="utf-8-sig"))}
base=env["OPS03B_PG"]
u=urlsplit(base)
assert u.scheme in ("postgres","postgresql") and u.hostname=="127.0.0.1" and u.path=="/postgres" and not u.query and not u.fragment
assert not any(k in env for k in ("PGHOSTADDR","PGSERVICE","PGOPTIONS"))
run=uuid.uuid4().hex[:8]
out=monitor/("final-"+sha[:8]+"-"+run)
out.mkdir()
print(out,flush=True)
os.environ.update(NO_PROXY="127.0.0.1,localhost",PYTHONUTF8="1",PYTHONIOENCODING="utf-8")
def source(n):
    file="opsfix02g2_uat06.py" if n==6 else "uat07_02g2_api.py"
    return git("show",gold+":docs/ops-fix-02/evidence/opsfix02g2/"+file)
sources={i:source(i) for i in [6,7]}
def module(rel):
    return str(next(p/"node_modules"/rel for p in (root,*root.parents) if (p/"node_modules"/rel).is_file()))
prisma_cli=module("prisma/build/index.js")
next_cli=module("next/dist/bin/next")
assert (root/".next/BUILD_ID").is_file()
def read(q,args=()):
    with conn.cursor() as c:
        c.execute(q,args)
        return c.fetchall()
def login(email):
    s=requests.Session()
    r=s.post(origin+"/api/auth/login",json=dict(email=email,password=creds[email]),timeout=30)
    assert r.status_code==200,r.status_code
    digest=hashlib.sha256(s.cookies["pro_session"].encode()).hexdigest()
    assert read('select count(*) from "RefreshToken" where token=%s and "revokedAt" is null',(digest,))==[(1,)]
    return s
def browser():
    from playwright.sync_api import sync_playwright,expect
    s=login("supply@local")
    name="UAT07 UI "+run
    article="UAT07-UI-"+run
    r=s.post(origin+"/api/warehouse",json=dict(name=name,article=article,quantity=5,category="UAT07",unit="шт",minQuantity=0,location="UAT07"),timeout=30)
    assert r.status_code==201
    wid=read('select id from "WarehouseItem" where article=%s',(article,))[0][0]
    listing="/procurement/warehouse"
    detail=listing+"/"+wid
    api=origin+"/api/warehouse/"+wid
    def state():
        return [read('select to_jsonb(t)::text from "'+table+'" t where "'+field+'"=%s order by id',(wid,)) for table,field in
          [("WarehouseItem","id"),("WarehouseTransaction","warehouseItemId"),("WarehouseReservation","warehouseItemId")]]
    results=[]
    def record(label,**kw):
        page.screenshot(path=str(folder/(label+".png")))
        results.append(dict(id=label,ok=True,**kw))
        (folder/"ui.json").write_text(json.dumps(dict(sha=sha,item=wid,results=results),ensure_ascii=False,indent=2),encoding="utf8")
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel="chrome",headless=True)
        def newpage(sess):
            ctx=b.new_context(viewport=dict(width=1440,height=900))
            ctx.add_cookies([dict(name="pro_session",value=sess.cookies["pro_session"],url=origin,httpOnly=True)])
            page=ctx.new_page()
            page.set_default_timeout(15000)
            page.on("pageerror",lambda e: errors.append(type(e).__name__))
            page.on("response",lambda r: errors.append([urlsplit(r.url).path,r.status]) if r.status>=400 and not (r.status==400 and r.url==api+"/transactions") and not r.url.endswith("/favicon.ico") else None)
            return page
        errors=[]
        page=newpage(s)
        page.goto(origin+listing)
        search=page.get_by_placeholder("Название или артикул...")
        page.locator('a[href^="/procurement/warehouse/"]').first.wait_for()
        def widths(kind):
            for w in (360,768,1440):
                page.set_viewport_size(dict(width=w,height=900))
                page.evaluate("()=>document.fonts.ready.then(()=>true)")
                sw=page.evaluate("document.documentElement.scrollWidth")
                assert sw<=w,(w,sw)
                record(kind+str(w),width=w,scroll=sw)
        widths("list")
        search.fill(article)
        link=page.locator('a[href="'+detail+'"]')
        expect(link).to_have_text(name)
        expect(page.locator('a[href^="/procurement/warehouse/"]')).to_have_count(1)
        record("search")
        search.fill("missing-"+run)
        expect(page.get_by_text("Позиции не найдены",exact=True)).to_be_visible()
        record("empty")
        search.fill(article)
        link.click()
        expect(page.get_by_text("История операций",exact=True)).to_be_visible()
        widths("detail")
        reason="WH-12 "+run+": резерв для тестовой комплектации"
        notes={"reserve":reason,"release":"WH-12 "+run+": частичное освобождение резерва"}
        supplier=read('select id from "User" where email=%s',("supply@local",))[0][0]
        def submit(label,kind,q,code):
            page.locator("#warehouse-operation-type").click()
            page.get_by_role("option",name=label,exact=True).click()
            page.locator("#qty").fill(str(q))
            page.locator("#notes").fill(notes.get(kind,""))
            with page.expect_response(lambda r:r.url==api+"/transactions" and r.request.method=="POST") as evt:
                page.get_by_role("button",name="Применить",exact=True).click()
            response=evt.value
            sent=response.request.post_data_json
            assert (sent["type"],sent["quantity"])==(kind,q) and sent.get("idempotencyKey")
            assert (sent.get("notes") or "")==notes.get(kind,"")
            message=response.json().get("message","") if response.status==400 else ""
            print("WH-12",kind,q,"expected",code,"actual",response.status,message,flush=True)
            assert response.status==code,(kind,response.status,message)
            if code==400:
                assert message.startswith("Insufficient available stock"),message
                return None
            return response.json()["data"]["id"]
        for label,kind,q,expected in [("Приём","in",2,[7,0,7]),("Резерв","reserve",2,[7,2,5]),("Расход","out",1,[6,2,4]),("Разрезерв","release",1,[6,1,5])]:
            before=len(state()[1])
            tx_id=submit(label,kind,q,201)
            snap=state()
            item=json.loads(snap[0][0][0])
            actual=[item[k] for k in ("quantity","reservedQty","availableQty")]
            assert actual==expected and len(snap[1])==before+1
            assert sum(json.loads(v[0])["remaining"] for v in snap[2])==expected[1]
            tx=next(t for t in (json.loads(v[0]) for v in snap[1]) if t["id"]==tx_id)
            assert (tx["type"],tx["quantity"])==(kind,q)
            if kind in notes:
                assert tx["notes"]==notes[kind]
            if expected[1]:
                assert len(snap[2])==1
                row=json.loads(snap[2][0][0])
                assert (row["source"],row["createdBy"],row["reason"])==("manual",supplier,reason)
                assert (row["quantity"],row["remaining"])==(2,expected[1])
                if kind=="reserve":
                    reservation_id=row["id"]
                assert row["id"]==reservation_id
            data=s.get(api,timeout=15).json()["data"]
            assert [data[k] for k in ("quantity","reservedQty","availableQty")]==expected
            for key,val in zip(["Всего","Резерв","Доступно"],expected):
                stat=page.locator('div.text-muted-foreground').filter(has_text=re.compile("^"+key+"$")).first
                expect(stat.locator("..").locator("div").last).to_have_text(str(val)+(" шт" if key=="Всего" else ""))
            record(kind,expected=expected,actual=actual,txId=tx_id,
                   reservationId=reservation_id if expected[1] else None,notes=tx.get("notes"))
        before=state()
        submit("Расход","out",999,400)
        expect(page.get_by_role("alert").first).to_be_visible()
        assert state()==before
        record("insufficient",unchanged=True)
        page.context.close()
        page=newpage(login("accountant@local"))
        page.goto(origin+detail)
        expect(page.get_by_text("История операций",exact=True)).to_be_visible()
        expect(page.get_by_role("button",name="Применить")).to_have_count(0)
        assert not errors,errors
        record("accountant",version=b.version)
        assert len(results)==14
        b.close()

for n,port in [(6,3166),(7,3167)]:
    folder=out/str(n)
    folder.mkdir()
    dbname=f"unified_crm_03b2_uat0{n}_{run}"
    origin="http://127.0.0.1:"+str(port)
    with socket.socket() as test:
        test.bind(("127.0.0.1",port))
    dsn=base[:-8]+dbname
    local=dict(env,DATABASE_URL=dsn,DIRECT_URL=dsn,SESSION_COOKIE_SECURE="false",RATE_LIMIT_AUTH_PER_MIN="40",NEXT_TELEMETRY_DISABLED="1",NODE_ENV="production")
    meta=dict(sha=sha,db=dbname,origin=origin,source=gold,template="unified_crm_ops08_stand")
    (folder/"meta.json").write_text(json.dumps(meta,indent=2))
    print(meta,flush=True)
    master=psycopg2.connect(base)
    master.autocommit=True
    with master.cursor() as c:
        c.execute(sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(sql.Identifier(dbname),sql.Identifier(meta["template"])))
    master.close()
    conn=psycopg2.connect(dsn)
    conn.set_session(readonly=True,autocommit=True)
    assert read("select current_database()")==[(dbname,)]
    with (folder/"migrations.txt").open("w") as log:
        for action in ("deploy","status"):
            sp.run([shutil.which("node"),prisma_cli,"migrate",action],env=local,stdout=log,stderr=sp.STDOUT,check=True)
    assert read("""select count(*) from "_prisma_migrations" where left(migration_name,14) in ('20261222120000','20261222121000') and finished_at is not null and rolled_back_at is null""")==[(2,)]
    code=[]
    for line in sources[n].splitlines():
        if line.startswith(("ROOT=","ROOT =")):
            line=f"ROOT=Path({str(monitor)!r}); BASE={origin!r}; DB={dbname!r}"
            if n==7: line+=f"; FX=Path({str(folder/'fixtures.json')!r}); OUT=Path({str(folder/'results.json')!r})"
        elif line.startswith("FX_PATH ="):
            line=f"FX_PATH=Path({str(folder/'fixtures.json')!r}); OUT_PATH=Path({str(folder/'results.json')!r})"
        elif line.startswith(("env = Path(","raw = __import__")): continue
        elif line.startswith(("_p = urlsplit","RAW=__import__")):
            line="DSN=__import__('os').environ['DATABASE_URL']"+("; R=[]" if n==7 else "")
        code.append(line)
    harness=folder/"harness.py"
    harness.write_text("\n".join(code)+"\n",encoding="utf8")
    with (folder/"server-private.log").open("w") as log:
        proc=sp.Popen([shutil.which("node"),next_cli,"start","-H","127.0.0.1","-p",str(port)],env=local,stdout=log,stderr=sp.STDOUT)
        try:
            for _ in range(90):
                assert proc.poll() is None,"Next exited"
                try:
                    if requests.get(origin+"/login",timeout=3).status_code==200: break
                except requests.RequestException: pass
                time.sleep(1)
            else: raise RuntimeError("Next startup timeout")
            probe=login("admin@local")
            probe.post(origin+"/api/auth/logout",timeout=10).raise_for_status()
            with (folder/"console.txt").open("w") as console:
                sp.run([sys.executable,"-u",str(harness)],env=local,stdout=console,stderr=sp.STDOUT,check=True)
            data=json.loads((folder/"results.json").read_text(encoding="utf8"))
            checks=data["checks"]
            ids=[str(x.get("step",x.get("id"))) for x in checks]
            expected=[str(i) for i in range(1,11)] if n==6 else [f"WH-{i:02}" for i in range(1,12)]
            assert sorted(ids)==sorted(expected) and all(x["ok"] is True for x in checks),ids
            assert data["stamp"]==json.loads((folder/"fixtures.json").read_text(encoding="utf8"))["stamp"]
            if n==7:
                roles=checks[ids.index("WH-10")]["extra"]["matrix"]
                matrix={r["email"].split("@")[0]:[r[k] for k in ("readList","readDetail","writeReserve")] for r in roles}
                expected_roles={r:[200,200,201] for r in ["admin","director","supply","storekeeper","technologist"]}
                expected_roles.update({r:[200,200,403] for r in ["manager-a","manager-b","accountant"]})
                expected_roles["installer"]=[403,403,403]
                assert len(roles)==9 and matrix==expected_roles,matrix
                assert "second→HTTP409" in checks[ids.index("WH-01")]["detail"]
                browser()
            print("PASS",n,ids,data["stamp"],flush=True)
        finally:
            proc.terminate()
            try: proc.wait(timeout=10)
            except sp.TimeoutExpired: proc.kill(); proc.wait()
            conn.close()
print("COMPLETE",sha,out)
