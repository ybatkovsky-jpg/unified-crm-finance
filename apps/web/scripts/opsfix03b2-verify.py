"""Run on a disposable local clone only. No credentials in evidence."""
import hashlib, json, os, re, sys, time, uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit
import psycopg2
from psycopg2 import sql

env = os.environ
if not __debug__:
    raise RuntimeError("Python assertions required")
mode = sys.argv[1]
dsn = env["OPS03B_DSN"]
u = urlsplit(dsn)
assert u.scheme in ("postgres", "postgresql") and u.hostname in ("127.0.0.1", "localhost")
assert not u.query and not u.fragment
dbname = u.path[1:]
assert dbname == ("unified_crm_uat08_03b_history" if mode in ("before","after") else "unified_crm_uat08_03b_verify")
db = psycopg2.connect(dsn)
db.set_session(readonly=True, isolation_level="REPEATABLE READ")
cur = db.cursor()

def rows(query, args=()):
    cur.execute(query, args)
    return cur.fetchall()

def scalar(query, args=()):
    return rows(query, args)[0][0]

assert scalar("select current_database()") == dbname
assert scalar("select current_schema()") == "public"
print(json.dumps(dict(mode=mode, db=dbname, sha=env["OPS03B_SHA"])), flush=True)
outbox = "ProductionWorkflowOutbox"
idem = "ProductionOperationIdempotency"

def history():
    cur.execute("SET LOCAL TIME ZONE 'UTC'")
    cur.execute("SET LOCAL DateStyle TO 'ISO, YMD'")
    cur.execute("SET LOCAL extra_float_digits = 3")
    cur.execute("SET LOCAL bytea_output = 'hex'")
    tables = [t for t, in rows("""select tablename from pg_tables
        where schemaname='public' and tablename <> '_prisma_migrations' order by 1""")]
    assert {"Production","Project","Task","ProductionStage"} <= set(tables)
    assert (outbox in tables) == (idem in tables)
    lease = scalar("""select exists(select 1 from information_schema.columns
        where table_schema='public' and table_name=%s and column_name='leaseToken')""",(outbox,))
    if mode == "before":
        assert not lease, "Use a clone from before the lease migration"
    else:
        assert lease and idem in tables
        assert scalar('select count(*) from "ProductionWorkflowOutbox" where "leaseToken" is not null') == 0
        assert scalar("""select count(*) from "_prisma_migrations"
            where finished_at is null and rolled_back_at is null""") == 0
    result = {}
    for table in tables:
        expr = sql.SQL("to_jsonb(t) - 'leaseToken'") if table == outbox else sql.SQL("to_jsonb(t)")
        digest = hashlib.sha256()
        n = 0
        with db.cursor(name="ops03b_history") as stream:
            stream.execute(sql.SQL('select ({})::text collate "C" from public.{} t order by 1').format(expr,sql.Identifier(table)))
            for value, in stream:
                raw = value.encode("utf8")
                digest.update(len(raw).to_bytes(8,"big") + raw)
                n += 1
        result[table] = [n,digest.hexdigest()]
    assert result["Production"][0] > 0 and result["Project"][0] > 0
    shot = dict(db=dbname, sha=env["OPS03B_SHA"], tables=result)
    if mode == "after":
        with open(sys.argv[2], encoding="utf8") as inp:
            before = json.load(inp)
        assert before["db"] == dbname and before["sha"] == shot["sha"]
        old = before["tables"]
        assert set(result) == set(old) | {outbox,idem}
        for t in set(result)-set(old):
            assert result[t][0] == 0
        changed = [t for t in old if result[t] != old[t]]
        print(json.dumps(dict(changed=changed, tables=len(old))))
        assert not changed, changed
    with open(sys.argv[-1], "x", encoding="utf8") as out:
        json.dump(shot,out,indent=2,sort_keys=True)
    print("B1-18",mode,len(result))

if mode in ("before","after"):
    history()
    sys.exit(0)

import requests
assert mode in ("auth","chrome")
db.rollback()
db.set_session(autocommit=True, readonly=True, isolation_level="READ COMMITTED")
origin = env["OPS03B_ORIGIN"]
assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}",origin)
project,actor = env["OPS03B_PROJECT_ID"],env["OPS03B_ACTOR_ID"]
assert all(re.fullmatch(r"[a-zA-Z0-9_-]+",v) for v in (project,actor))
path = "/api/projects/"+project+"/productions"
assert scalar('select "managerId" from "Project" where id=%s and "deletedAt" is null and status<>%s',(project,"completed")) == actor

def req(client, verb, url, expected, **kw):
    r = client.request(verb,origin+url,timeout=12,allow_redirects=False,headers={"Origin":origin,**kw.pop("headers",{})},**kw)
    assert r.status_code == expected,(url,expected,r.status_code)
    return r

def login(prefix):
    s = requests.Session()
    s.trust_env = False
    user = req(s,"POST","/api/auth/login",200,json=dict(email=env[prefix+"_EMAIL"],password=env[prefix+"_PASSWORD"])).json()["user"]
    hashes = [hashlib.sha256(c.value.encode()).hexdigest() for c in s.cookies]
    assert scalar('select count(*) from "RefreshToken" where "userId"=%s and token=any(%s) and "revokedAt" is null',(user["id"],hashes)) == 1
    if prefix == "MANAGER":
        assert user["id"] == actor and user["roleCodes"] == ["manager_designer"]
    else:
        assert "admin" in user["roleCodes"] and user["id"] != actor
    return s,user["id"]

def footprint():
    return [rows('select to_jsonb(t)::text from "'+t+'" t order by id') for t in
            ("Production","ProductionStage",idem,outbox)]

def verify(body, pid):
    assert rows('select id from "Production" where "projectId"=%s and title=%s',(project,body["title"])) == [(pid,)]
    assert rows('select "productionId" from "ProductionOperationIdempotency" where "actorId"=%s and "idempotencyKey"=%s',(actor,body["idempotencyKey"])) == [(pid,)]
    assert scalar('select count(*) from "ProductionStage" where "productionId"=%s',(pid,)) == 8
    assert rows('select status from "ProductionWorkflowOutbox" where "productionId"=%s',(pid,)) == [("processed",)]

def command():
    key = str(uuid.uuid4())
    return dict(title="B1-"+key, type="PLATE", materialMode="our_materials", idempotencyKey=key)

def auth():
    admin, other = login("ADMIN")
    mgr,_ = login("MANAGER")
    sample = command()
    seed = req(mgr,"POST",path,201,json=sample).json()["data"]["id"]
    verify(sample,seed)
    snap = footprint()
    for data, headers, code in [
        (dict(sample,idempotencyKey=None),{},400),
        ({k:v for k,v in sample.items() if k!="idempotencyKey"},{},400),
        (sample,{"Idempotency-Key":str(uuid.uuid4())},400),
        (sample,{"X-Production-Actor":other},409),
        (dict(sample,title="different"),{},409),
        (dict(sample,extra=True),{},400)]:
        req(mgr,"POST",path,code,json=data,headers=headers)
        assert footprint() == snap
    assert req(mgr,"POST",path,201,json=sample).json()["data"]["id"] == seed
    assert footprint() == snap
    print("API strict key, actor, whitelist, conflict and replay PASS")
    # Synthetic lifecycle fixture. No operational closure or financial actions.
    local = psycopg2.connect(dsn)
    try:
        def status(old,new):
            with local, local.cursor() as c:
                c.execute("set local lock_timeout='2s'")
                c.execute('update "Project" set status=%s where id=%s and status=%s',(new,project,old))
                assert c.rowcount == 1
        original = scalar('select status from "Project" where id=%s',(project,))
        status(original,"completed")
        try:
            assert req(mgr,"POST",path,201,json=sample).json()["data"]["id"] == seed
            req(mgr,"POST",path,409,json=command())
            assert footprint() == snap
        finally:
            status("completed",original)
    finally:
        local.close()
    print("closed replay 201, new 409, unchanged")
    def patch(data):
        req(admin,"PATCH","/api/users/"+actor,200,json=data)
    def transfer(c,old,new):
        c.execute('update "Project" set "managerId"=%s where id=%s and "managerId"=%s',(new,project,old))
        assert c.rowcount == 1
    with ThreadPoolExecutor(max_workers=1) as pool:
        for case,change,restore in [
            ("B1-01",None,None),
            ("B1-02",dict(roleCodes=["technologist"]),dict(roleCodes=["manager_designer"])),
            ("B1-03",dict(isActive=False),dict(isActive=True)),
            ("logout",None,None)]:
            for replay in (False,True):
                body = sample if replay else command()
                before = footprint()
                blocker = psycopg2.connect(dsn)
                moved = False
                try:
                    with blocker:
                        with blocker.cursor() as c:
                            c.execute("set local lock_timeout='2s'")
                            c.execute('select id from "Project" where id=%s for update',(project,))
                            assert c.fetchone() == (project,)
                            code = 404 if case == "B1-01" else 401
                            future = pool.submit(req,mgr,"POST",path,code,json=body)
                            deadline = time.monotonic()+3
                            while True:
                                waiting = rows("""select pid from pg_stat_activity where datname=current_database()
                                  and %s=any(pg_blocking_pids(pid)) and query ilike '%%"Project"%%FOR UPDATE%%'""",(blocker.get_backend_pid(),))
                                if waiting:
                                    assert len(waiting) == 1
                                    break
                                assert not future.done() and time.monotonic()<deadline, "Project barrier missing"
                                time.sleep(.015)
                            if case == "B1-01":
                                transfer(c,actor,other)
                            elif change:
                                patch(change)
                                if case == "B1-02":
                                    assert rows('select r.code from "Role" r join "UserRole" ur on ur."roleId"=r.id where ur."userId"=%s',(actor,)) == [("technologist",)]
                                else:
                                    assert scalar('select "isActive" from "User" where id=%s',(actor,)) is False
                            else:
                                # Send logout on a separate client while the POST is suspended.
                                with requests.Session() as out:
                                    out.trust_env = False
                                    out.cookies.update(mgr.cookies)
                                    req(out,"POST","/api/auth/logout",200)
                            assert not future.done()
                    moved = case == "B1-01"
                    reply = future.result(timeout=10)
                    assert "data" not in reply.json() and seed not in reply.text
                    assert footprint() == before
                    print(json.dumps(dict(case=case,replay=replay,status=reply.status_code,waiter=waiting[0][0],unchanged=True)),flush=True)
                finally:
                    try:
                        if moved:
                            with blocker, blocker.cursor() as c:
                                transfer(c,other,actor)
                        if restore:
                            patch(restore)
                    finally:
                        blocker.close()
                if case != "B1-01":
                    mgr,_ = login("MANAGER")
    verify(sample,seed)

def chrome():
    from playwright.sync_api import sync_playwright, expect
    mgr,_ = login("MANAGER")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome",headless=True)
        ctx = browser.new_context(service_workers="block")
        ctx.add_cookies([dict(name=c.name,value=c.value,url=origin,httpOnly=True) for c in mgr.cookies])
        page = ctx.new_page()
        page.set_default_timeout(12000)
        page_errors = []
        page.on("pageerror",lambda e: page_errors.append(type(e).__name__))
        slot = "crm:production-create:v1:"+actor+":"+project
        def stored():
            return page.evaluate("k => sessionStorage.getItem(k)",slot)
        posts,gets = [],[]
        def intercept(route):
            request = route.request
            if request.method != "POST":
                gets.append(request.method)
                return route.continue_()
            assert request.headers.get("x-production-actor") == actor
            response = route.fetch(max_redirects=0)
            assert response.status == 201, response.status
            pid = response.json()["data"]["id"]
            body = request.post_data_json
            posts.append((body,pid))
            print(json.dumps(dict(post=len(posts),pid=pid,status=response.status,key=body["idempotencyKey"])),flush=True)
            if len(posts) == 1:
                return route.abort("failed")
            if len(posts) == 2:
                return route.fulfill(status=502,json={"message":"test proxy"})
            if len(posts) == 3:
                return route.fulfill(status=201,json={"data":{}})
            route.fulfill(response=response)
        page.route(origin+path,intercept)
        page.goto(origin+"/projects/"+project)
        trigger = page.get_by_role("button",name="Добавить наряд")
        dialog = page.get_by_role("dialog",name="Производственный наряд")
        title = dialog.locator("#production-title")
        submit = dialog.locator('button[type="submit"]')
        cancel = dialog.get_by_role("button",name="Отмена",exact=True)
        alert = dialog.get_by_role("alert")
        def capture(case):
            for width in (360,768,1280,1440):
                page.set_viewport_size({"width":width,"height":720})
                dialog.evaluate("d=>d.scrollTo(0,0)")
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))")
                dims = dialog.evaluate("""d=>({client:d.clientWidth,scroll:d.scrollWidth,
                    left:d.getBoundingClientRect().left,right:d.getBoundingClientRect().right,
                    clipped:[...d.querySelectorAll('button,[role=alert]')].filter(e=>e.scrollWidth>e.clientWidth+1).length})""")
                print(json.dumps(dict(case=case,width=width,**dims)),flush=True)
                page.screenshot(path=f"{case}-{width}-top.png")
                submit.scroll_into_view_if_needed()
                page.screenshot(path=f"{case}-{width}-actions.png")
                assert dims["scroll"]<=dims["client"]+1 and dims["clipped"]==0 and dims["left"]>=0 and dims["right"]<=width
                assert dialog.evaluate("d=>d.scrollLeft===0")
            page.set_viewport_size({"width":1280,"height":720})
        trigger.click()
        name = command()["title"]
        title.fill(name)
        submit.click()
        expect(alert).to_contain_text("не подтверждён")
        assert len(posts)==1
        body,pid = posts[0]
        verify(body,pid)
        saved = stored()
        assert json.loads(saved)["key"] == body["idempotencyKey"]
        capture("B1-14")
        cancel.click()
        trigger.click()
        expect(title).to_have_value(name)
        page.reload()
        trigger.click()
        expect(title).to_have_value(name)
        title.fill(name+"-edit")
        submit.click()
        expect(alert).to_contain_text("Сначала повторите")
        assert len(posts)==1 and stored()==saved
        capture("B1-15")
        dialog.get_by_role("button",name="Восстановить исходный запрос").click()
        expect(title).to_have_value(name)
        for n in (2,3):
            with page.expect_response(lambda r:r.url==origin+path and r.request.method=="POST") as receipt:
                submit.click()
            assert receipt.value.status == (502 if n==2 else 201)
            expect(submit).to_be_enabled()
            expect(alert).to_contain_text("не подтверждён")
            assert stored()==saved and posts==[(body,pid)]*n
        submit.click()
        expect(dialog).to_be_hidden()
        assert not stored() and posts==[(body,pid)]*4
        verify(body,pid)
        trigger.click()
        name2 = command()["title"]
        title.fill(name2)
        reads = len(gets)
        title.evaluate("e => {e.form.requestSubmit(); e.form.requestSubmit()}")
        expect(dialog).to_be_hidden()
        assert len(posts)==5 and not stored()
        body2,pid2 = posts[-1]
        assert body2["idempotencyKey"]!=body["idempotencyKey"] and pid2!=pid
        verify(body2,pid2)
        card = page.locator('[data-production-id="'+pid2+'"]')
        expect(card).to_contain_text(name2)
        assert len(gets)>reads
        card.screenshot(path="B1-16-17.png")
        page.evaluate("k=>sessionStorage.setItem(k,'{bad')",slot)
        page.reload()
        trigger.click()
        expect(alert).to_contain_text("повреждена")
        cancel.click()
        assert stored()=="{bad"
        trigger.click()
        title.fill(name2+"X")
        expect(submit).to_be_disabled()
        discard = dialog.get_by_role("button",name="Отказаться от повторения")
        page.once("dialog", lambda d:d.dismiss())
        discard.click()
        assert stored()=="{bad"
        page.once("dialog",lambda d:d.accept())
        discard.click()
        assert stored() is None
        title.fill(name2+"Y")
        page.evaluate("""k=>{const original=Storage.prototype.setItem;
            Storage.prototype.setItem=function(key,value){
              if(key===k) throw new DOMException('quota','QuotaExceededError');
              return original.call(this,key,value)
            }}""",slot)
        submit.click()
        expect(alert).to_contain_text("не отправлено")
        assert len(posts)==5 and not page_errors, page_errors
        print(json.dumps(dict(cases="B1-14..17",chrome=browser.version,posts=len(posts),uniqueIds=2,callbackRefresh=True)))
        browser.close()

if mode == "auth":
    auth()
else:
    chrome()
