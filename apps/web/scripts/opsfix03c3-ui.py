"""Chrome acceptance on disposable C3 clone; no external integrations."""
import os,re,json,uuid,subprocess
from pathlib import Path
from urllib.parse import urlsplit
import requests,psycopg2
from playwright.sync_api import sync_playwright,expect
assert __debug__
e=os.environ; dsn=e["OPS03C_DSN"]; u=urlsplit(dsn)
assert u.scheme in ("postgres","postgresql") and u.hostname=="127.0.0.1" and u.path=="/unified_crm_03c3_verify" and not u.query and not u.fragment
origin=e["OPS03C_ORIGIN"]; assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}",origin)
sha=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip(); assert sha==e["OPS03C_SHA"]
project=e["OPS03C_PROJECT_ID"]; assert re.fullmatch(r"[A-Za-z0-9_-]+",project)
db=psycopg2.connect(dsn); db.set_session(readonly=True,autocommit=True)
with db.cursor() as c:
    c.execute("select current_database()"); assert c.fetchone()==("unified_crm_03c3_verify",)
s=requests.Session(); s.trust_env=False
def req(m,p,b=None,code=200):
    r=s.request(m,origin+p,json=b,headers={"Origin":origin},timeout=30,allow_redirects=False)
    assert r.status_code==code,(p,r.status_code); return r
assert "admin" in req("POST","/api/auth/login",dict(email=e["ADMIN_EMAIL"],password=e["ADMIN_PASSWORD"])).json()["user"]["roleCodes"]
key=str(uuid.uuid4()); out=Path(e.get("OPS03C_OUT",str(Path.home()/"ops03c3-evidence")))/(sha[:8]+"-"+key[:8]); out.mkdir(parents=True,exist_ok=False)
evidence=dict(sha=sha,captures=[],writes=[],errors=[],result="FAIL")
def save(): (out/"results.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding="utf-8")
try:
    p=req("POST","/api/projects/"+project+"/productions",dict(title="C3 UI "+key[:8],idempotencyKey=key,type="PLATE",materialMode="our_materials"),201).json()["data"]
    pid=p["id"]; evidence["production"]=pid; path="/api/productions/"+pid
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="chrome",headless=True)
        evidence["chrome"]=browser.version
        ctx=browser.new_context(viewport={"width":1440,"height":960},service_workers="block",reduced_motion="reduce")
        ctx.add_cookies([dict(name="pro_session",value=s.cookies["pro_session"],url=origin,httpOnly=True)])
        page=ctx.new_page(); page.set_default_timeout(15000)
        page.on("pageerror",lambda err:evidence["errors"].append(type(err).__name__))
        def response(r):
            if urlsplit(r.url).path==path+"/cancel" and r.request.method=="POST": evidence["writes"].append(r.status)
        page.on("response",response)
        page.goto(origin+"/projects/"+project)
        card=page.locator('[data-production-id="'+pid+'"]')
        button=card.get_by_role("button",name="Отменить наряд",exact=True)
        expect(button).to_be_visible()
        def capture(target,phase,width):
            target.scroll_into_view_if_needed()
            dims=target.evaluate("c=>({client:c.clientWidth,scroll:c.scrollWidth,left:c.getBoundingClientRect().left,right:c.getBoundingClientRect().right})")
            assert dims["scroll"]<=dims["client"]+1 and dims["left"]>=-1 and dims["right"]<=width+1,(phase,width,dims)
            fn=phase+"-"+str(width)+".png"; target.screenshot(path=str(out/fn),animations="disabled")
            evidence["captures"].append(dict(phase=phase,width=width,file=fn,**dims)); save()
        for width in (360,768,1440):
            page.set_viewport_size(dict(width=width,height=960))
            capture(card,"before",width); button.click()
            dialog=page.get_by_role("dialog",name="Отменить наряд «"+p["title"]+"»?",exact=True); expect(dialog).to_be_visible()
            confirm=dialog.get_by_role("button",name="Подтвердить отмену")
            expect(confirm).to_be_disabled()
            dialog.get_by_label("Причина отмены").fill("Synthetic UI cancellation")
            expect(confirm).to_be_enabled(); capture(dialog,"dialog",width)
            if width!=1440: dialog.get_by_role("button",name="Назад").click(); expect(dialog).to_have_count(0)
        with page.expect_response(lambda r:r.url==origin+path+"/cancel" and r.request.method=="POST") as ev: confirm.click()
        assert ev.value.status==200
        page.reload(); expect(card.get_by_text("Отменён",exact=True)).to_be_visible()
        expect(button).to_have_count(0)
        expect(card.get_by_role("button",name="Запустить производство")).to_have_count(0)
        expect(card.locator('button[aria-label^="Удалить наряд"]')).to_have_count(0)
        for width in (360,768,1440):
            page.set_viewport_size(dict(width=width,height=960)); capture(card,"cancelled",width)
        assert req("GET",path).json()["data"]["status"]=="cancelled"
        with db.cursor() as c:
            c.execute('SELECT reason FROM "ProductionCancellation" WHERE "productionId"=%s',(pid,)); assert c.fetchall()==[("Synthetic UI cancellation",)]
        assert evidence["writes"]==[200] and not evidence["errors"] and len(evidence["captures"])==9
        evidence["result"]="PASS"; browser.close()
finally:
    save(); req("POST","/api/auth/logout"); db.close()
print("C3_UI_PASS",out)
