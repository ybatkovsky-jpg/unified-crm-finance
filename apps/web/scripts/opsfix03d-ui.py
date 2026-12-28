"""Chrome verification on isolated D clone only."""
import os,re,json,uuid,subprocess
from pathlib import Path
from urllib.parse import urlsplit
import requests,psycopg2
from playwright.sync_api import sync_playwright,expect
assert __debug__
e=os.environ; dsn=e["OPS03C_DSN"]; u=urlsplit(dsn)
assert u.hostname=="127.0.0.1" and u.path=="/unified_crm_03d_verify" and not u.query and not u.fragment
origin=e["OPS03C_ORIGIN"]; assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}",origin)
sha=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip(); assert sha==e["OPS03C_SHA"]
project=e["OPS03C_PROJECT_ID"]; bom=e["OPS03C4_BOM_ITEM_ID"]; stock=e["OPS03C4_STOCK_ID"]
db=psycopg2.connect(dsn); db.set_session(readonly=True,autocommit=True)
with db.cursor() as c:
    c.execute("select current_database()"); assert c.fetchone()==("unified_crm_03d_verify",)
    c.execute('SELECT i.name,i.unit FROM "BOMItem" i JOIN "BOM" b ON b.id=i."bomId" WHERE i.id=%s AND b."projectId"=%s',(bom,project))
    target=c.fetchone(); assert target is not None, "Selected BOM item must belong to fixture project"
    c.execute('SELECT count(*) FROM "BOMItem" i JOIN "BOM" b ON b.id=i."bomId" WHERE b."projectId"=%s AND i.name=%s AND i.unit=%s',(project,*target))
    assert c.fetchone()==(1,), "Selected BOM name/unit must uniquely identify visible row"
s=requests.Session(); s.trust_env=False
def req(m,p,b=None,code=200):
    r=s.request(m,origin+p,json=b,headers={"Origin":origin},timeout=30,allow_redirects=False)
    assert r.status_code==code,(p,r.status_code); return r.json() if r.content else None
def key(): return str(uuid.uuid4())
assert "admin" in req("POST","/api/auth/login",dict(email=e["ADMIN_EMAIL"],password=e["ADMIN_PASSWORD"]))["user"]["roleCodes"]
out=Path(e.get("OPS03C_OUT",str(Path.home()/"ops03d-evidence")))/(sha[:8]+"-"+key()[:8]); out.mkdir(parents=True,exist_ok=False)
evidence=dict(sha=sha,captures=[],writes=[],errors=[],result="FAIL")
def save(): (out/"results.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding="utf-8")
def create(mode,**extra):
    return req("POST","/api/projects/"+project+"/productions",dict(title="D UI "+key()[:8],idempotencyKey=key(),type="PLATE",materialMode=mode,**extra),201)["data"]["id"]
try:
    pid=create("our_materials"); partner=create("partner_materials",partnerId=e["OPS03D_PARTNER_ID"])
    path="/api/productions/"+pid; pp="/api/productions/"+partner
    def reserve(q):
        req("POST",path+"/reserve",dict(warehouseItemId=stock,bomItemId=bom,quantity=q,reason="D UI fixture",idempotencyKey=key()),201)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="chrome",headless=True)
        evidence["chrome"]=browser.version
        ctx=browser.new_context(viewport={"width":1440,"height":960},service_workers="block",reduced_motion="reduce")
        ctx.add_cookies([dict(name="pro_session",value=s.cookies["pro_session"],url=origin,httpOnly=True)])
        page=ctx.new_page(); page.set_default_timeout(15000)
        page.on("pageerror",lambda err:evidence["errors"].append(type(err).__name__))
        page.goto(origin+"/projects/"+project)
        card=page.locator('[data-production-id="'+pid+'"]')
        pc=page.locator('[data-production-id="'+partner+'"]')
        details=card.locator("details").filter(has_text="Обеспеченность материалами")
        details.locator("summary").click()
        line=details.locator("div.rounded.border").filter(has=page.get_by_text("Собственное обеспечение наряда",exact=True))
        line=line.filter(has=page.get_by_text(f"{target[0]} ({target[1]})",exact=True))
        # Scope every allocation and readiness assertion to the selected BOM row.
        expect(line).to_have_count(1)
        def capture(target,phase):
            for width in (360,768,1440):
                page.set_viewport_size(dict(width=width,height=960))
                target.scroll_into_view_if_needed()
                dims=target.evaluate("c=>({client:c.clientWidth,scroll:c.scrollWidth,left:c.getBoundingClientRect().left,right:c.getBoundingClientRect().right})")
                assert dims["scroll"]<=dims["client"]+1 and dims["left"]>=-1 and dims["right"]<=width+1,(phase,width,dims)
                fn=phase+"-"+str(width)+".png"; target.screenshot(path=str(out/fn),animations="disabled")
                evidence["captures"].append(dict(phase=phase,width=width,file=fn,**dims)); save()
        expect(line.get_by_text("Потребность наряда не распределена. Процент не рассчитывается.")).to_be_visible()
        capture(details,"unallocated")
        line.get_by_label("Выделенная потребность").fill("2")
        with page.expect_response(lambda r:r.url==origin+path+"/allocation" and r.request.method=="PUT") as ev:
            line.get_by_role("button",name="Сохранить распределение").click()
        assert ev.value.status==200; evidence["writes"].append(200)
        reserve(1)
        details.get_by_role("button",name="Обновить обеспеченность").click()
        expect(line.get_by_text(re.compile("Выделено:.*Покрытие: 50\\.0%"))).to_be_visible()
        capture(details,"partial")
        reserve(1)
        details.get_by_role("button",name="Обновить обеспеченность").click()
        expect(line.get_by_text(re.compile("Выделено:.*Покрытие: 100\\.0%"))).to_be_visible()
        assert req("GET",path+"/readiness")["data"]["productionFullyCovered"] is True
        capture(details,"full")
        button=pc.get_by_role("button",name="Подтвердить наличие материалов партнёра")
        expect(button).to_be_visible(); capture(pc,"partner-before")
        with page.expect_response(lambda r:r.url==origin+pp and r.request.method=="PATCH") as ev: button.click()
        assert ev.value.status==200; evidence["writes"].append(200)
        expect(pc.get_by_text(re.compile("Наличие материалов партнёра подтверждено:"))).to_be_visible()
        expect(button).to_have_count(0); capture(pc,"partner-after")
        assert req("GET",pp)["data"]["partnerMaterialsConfirmedAt"]
        assert not evidence["errors"] and len(evidence["captures"])==15
        evidence["result"]="PASS"; browser.close()
finally:
    save(); req("POST","/api/auth/logout"); db.close()
print("D_UI_PASS",out)
