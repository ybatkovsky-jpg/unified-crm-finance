"""03C.1 only. Disposable local DB, synthetic open funded project, no mail."""
import os, json, uuid, hashlib, re, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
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

sha=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()
assert sha==env["OPS03C_SHA"],"Update OPS03C_SHA before running"
key=str(uuid.uuid4())
out=Path(env.get("OPS03C_OUT",str(Path.home()/"ops03c1-evidence")))/(sha[:8]+"-"+key[:8])
out.mkdir(parents=True,exist_ok=False)
print("Evidence",out,flush=True)
admin=login()

def run():
    data=dict(title="C1 UI "+key[:8],idempotencyKey=key,type="PLATE",materialMode="our_materials")
    prod=request(admin,"POST","/api/projects/"+project+"/productions",data,201).json()["data"]
    pid=prod["id"]
    url="/api/productions/"+pid
    assert prod["status"]=="planning" and len(prod["ProductionStage"])==8
    request(admin,"PATCH",url,dict(status="active",materialsReceived=True))
    ids={s["code"]:s["id"] for s in prod["ProductionStage"]}
    for code in ("ZAKAZ_MATERIALOV","POSTUPLENIE","RASKROY","POLIROVKA","KONTROL_KACHESTVA","UPAKOVKA"):
        stage="/api/stages/"+ids[code]
        request(admin,"PATCH",stage,dict(status="active"))
        if code!="UPAKOVKA":
            request(admin,"PATCH",stage,dict(status="completed"))
    stage="/api/stages/"+ids["UPAKOVKA"]
    evidence=dict(sha=sha,production=pid,project=project,captures=[],writes=[],errors=[])
    def save():
        (out/"results.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding="utf-8")
    def check_db(phase):
        current=request(admin,"GET",url).json()["data"]
        result=rows('select status,progress,"actualEndDate" from "Production" where id=%s and "deletedAt" is null',(pid,))
        assert len(result)==1
        status,progress,end=result[0]
        assert status==current["status"] and progress==current["progress"]
        assert status==("completed" if phase=="completed" else "active")
        assert (end is not None)==(phase=="completed")
        assert progress==(100 if phase=="completed" else 0)
        stages=rows('select code,status,"completedAt" is not null from "ProductionStage" where "productionId"=%s order by code',(pid,))
        assert len(stages)==8
        assert stages==sorted((s["code"],s["status"],bool(s["completedAt"])) for s in current["ProductionStage"])
        for c,st,dated in stages:
            expected="pending" if c in ("DOSTAVKA","MONTAZH") else "active" if phase=="before" and c=="UPAKOVKA" else "completed"
            assert (st,dated)==(expected,expected=="completed")
        evidence[phase]=dict(status=status,progress=progress,end=end.isoformat() if end else None,stages=stages)
        save()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="chrome",headless=True)
        evidence["chrome"]=browser.version
        ctx=browser.new_context(viewport={"width":1440,"height":960},service_workers="block",reduced_motion="reduce")
        ctx.add_cookies([dict(name="pro_session",value=admin.cookies["pro_session"],url=origin,httpOnly=True)])
        page=ctx.new_page()
        page.set_default_timeout(15000)
        page.on("pageerror",lambda e:evidence["errors"].append(type(e).__name__))
        def response(r):
            path=urlsplit(r.url).path
            if path in (url,stage) and r.request.method=="PATCH":
                evidence["writes"].append([path,r.status])
            if r.status>=400 and (path.startswith(url) or path==stage):
                evidence["errors"].append([path,r.status])
        page.on("response",response)
        card=page.locator('[data-production-id="'+pid+'"]')
        last=card.locator('[data-production-stage-id="'+ids["UPAKOVKA"]+'"]')
        ready=card.get_by_role("button",name="Отметить готовность",exact=True)
        def capture(phase):
            check_db(phase)
            # Reload to test persisted state, not only local React state.
            page.goto(origin+"/projects/"+project)
            expect(card).to_be_visible()
            expect(card.locator("h3").first).to_have_text(data["title"])
            card.locator("summary").filter(has_text="Этапы наряда").click()
            expect(last).to_be_visible()
            expect(card.locator("[data-production-stage-id]")).to_have_count(8)
            expect(card.locator('button[aria-label^="Удалить наряд"]')).to_have_count(0)
            if phase=="before":
                expect(card.get_by_role("button",name="Осталось этапов изготовления: 1",exact=True)).to_be_disabled()
                expect(last.get_by_role("button",name="Завершить этап",exact=True)).to_be_enabled()
            elif phase=="ready":
                expect(ready).to_be_enabled()
            else:
                expect(card.get_by_text("Завершено",exact=True).first).to_be_visible()
                expect(card.get_by_text("100%",exact=True)).to_be_visible()
                expect(card.locator("[data-production-external-stages]")).to_be_visible()
                expect(ready).to_have_count(0)
                expect(card.locator("[data-production-stage-id] button")).to_have_count(0)
                expect(card.get_by_role("button",name="Сохранить прогресс")).to_have_count(0)
            for width in (360,768,1440):
                page.set_viewport_size(dict(width=width,height=960))
                page.evaluate("()=>document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))")
                card.scroll_into_view_if_needed()
                fn=phase+"-"+str(width)+".png"
                card.screenshot(path=str(out/fn),animations="disabled")
                dims=card.evaluate("""c=>({client:c.clientWidth,scroll:c.scrollWidth,
                    left:c.getBoundingClientRect().left,right:c.getBoundingClientRect().right})""")
                evidence["captures"].append(dict(phase=phase,width=width,file=fn,**dims))
                save()
                assert dims["scroll"]<=dims["client"]+1 and dims["left"]>=-1 and dims["right"]<=width+1,(fn,dims)
        def click(button,path):
            with page.expect_response(lambda r:r.url==origin+path and r.request.method=="PATCH") as ev:
                button.click()
            assert ev.value.status==200 and ev.value.request.post_data_json["status"]=="completed"
        try:
            capture("before")
            click(last.get_by_role("button",name="Завершить этап",exact=True),stage)
            expect(ready).to_be_enabled()
            capture("ready")
            click(ready,url)
            expect(card.get_by_text("100%",exact=True)).to_be_visible()
            capture("completed")
            assert evidence["writes"]==[[stage,200],[url,200]],evidence["writes"]
            assert not evidence["errors"] and len(evidence["captures"])==9
            evidence["result"]="PASS"
            print("C1_UI_PASS",pid,out)
        finally:
            save()
            browser.close()
try:
    run()
finally:
    request(admin,"POST","/api/auth/logout")
    db.close()
