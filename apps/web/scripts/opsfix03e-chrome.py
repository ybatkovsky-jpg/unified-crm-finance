"""E3 read-only browser matrix after synthetic fixture setup. Disposable DB only."""
import os
import json
import re
import subprocess
import uuid
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

env = os.environ
origin = "http://127.0.0.1:3173"
assert env["OPS03E_ORIGIN"] == origin
assert env["DATABASE_URL"] == env["OPS03E_DSN"]
dsn = urlsplit(env["DATABASE_URL"])
assert dsn.hostname == "127.0.0.1" and dsn.path == "/unified_crm_03e_verify"
assert not dsn.query and not dsn.fragment
root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
sha = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
assert sha == env["OPS03E_SHA"]
projects = [env["OPS03E_PROJECT_ID"+suffix] for suffix in ("", "_FOREIGN", "_INSTALLER")]
assert all(re.fullmatch(r"[a-f0-9-]{36}", x, re.I) for x in projects)
roles = [("ADMIN","admin"), ("OPS03E_D","director"), ("OPS03E_M","manager_designer"),
         ("OPS03E_M2","manager_designer"), ("OPS03E_T","technologist"), ("OPS03E_S","supply"),
         ("OPS03E_W","storekeeper"), ("OPS03E_I","installer"), ("OPS03E_B","accountant")]
out = Path(env.get("OPS03E_CHROME_OUTPUT", str(root / ".crm-monitor"))) / ("opsfix03e-chrome-"+sha[:8]+"-"+str(uuid.uuid4()))
out.mkdir(parents=True, exist_ok=False)
report = []

def login(ctx, prefix, role):
    email, password = env[prefix+"_EMAIL"], env[prefix+"_PASSWORD"]
    assert email.endswith("@example.test") and password
    response = ctx.request.post(origin+"/api/auth/login", data={"email":email,"password":password}, headers={"Origin":origin})
    assert response.status == 200
    me = ctx.request.get(origin+"/api/auth/me")
    assert me.status == 200
    body = me.json()
    actor = body.get("user", body.get("data", body))
    assert actor["roleCodes"] == [role]

def call(ctx, method, url, data=None):
    response = ctx.request.fetch(origin+url, method=method, data=data, headers={"Origin":origin})
    assert response.ok, f"{method} {url}: HTTP {response.status}"
    return response.json()["data"]

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome")
    try:
        setup = browser.new_context()
        fixtures = []
        try:
            login(setup, "ADMIN", "admin")
            for project in projects:
                p = call(setup,"POST","/api/projects/"+project+"/productions",{
                    "title":"E3 Chrome "+str(uuid.uuid4()),"type":"PLATE","materialMode":"our_materials","idempotencyKey":str(uuid.uuid4())})
                detail = call(setup,"GET","/api/productions/"+p["id"])
                stage = detail["ProductionStage"][0]
                call(setup,"PATCH","/api/stages/"+stage["id"],{"assigneeId":env["OPS03E_T_ID"]})
                fixtures.append((project,p["id"],stage["id"]))
        finally:
            setup.close()
        for prefix, role in roles:
            for width in (360,768,1440):
                ctx = browser.new_context(viewport={"width":width,"height":900},locale="ru-RU")
                try:
                    login(ctx,prefix,role)
                    page = ctx.new_page()
                    errors, requests = [], []
                    page.on("pageerror",lambda _:errors.append("pageerror"))
                    def record(req):
                        u = urlsplit(req.url)
                        if req.url.startswith(origin+"/api/") and ("production" in u.path or u.path.startswith("/api/stages/")):
                            requests.append((u.path,req.method))
                    page.on("request",record)
                    leader = role in ("admin","director")
                    supply, manager, tech, installer = (role == r for r in ("supply","manager_designer","technologist","installer"))
                    visible = leader or supply or manager or tech or installer
                    project,pid,sid = fixtures[1 if prefix=="OPS03E_M2" else 2 if installer else 0]
                    page.goto(origin+"/projects/"+project,wait_until="networkidle")
                    section = page.locator("#order-production")
                    if visible:
                        section.wait_for(state="visible")
                        card = section.locator(f'[data-production-id="{pid}"]')
                        card.wait_for()
                        card.scroll_into_view_if_needed()
                        for label, allowed in [("Запустить производство",leader),("Материалы доставлены",leader or supply),("Сохранить плановые даты",leader or manager)]:
                            assert card.get_by_role("button",name=label,exact=True).count()==int(allowed), (prefix,width,label)
                        assert card.get_by_role("button",name=re.compile("Удалить наряд")).count()==int(leader)
                        card.get_by_text("Этапы наряда",exact=True).click()
                        stage = card.locator(f'[data-production-stage-id="{sid}"]')
                        stage.wait_for()
                        assert stage.get_by_role("button",name="Сохранить исполнителя").count()==int(leader)
                        assert stage.get_by_role("button",name="Начать этап").count()==int(leader or tech)
                        assert section.get_by_role("button",name="Добавить наряд").count()==int(leader or manager or supply)
                    else:
                        assert section.count()==0
                        assert not requests
                    assert all(method=="GET" for _,method in requests)
                    assert not errors
                    assert page.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1")
                    page.screenshot(path=str(out/f"{prefix}-{width}.png"),animations="disabled")
                    report.append({"role":prefix,"width":width,"status":"PASS","productionRequests":len(requests)})
                finally:
                    ctx.close()
        print("E3_CHROME_ROLE_VIEWPORT_MATRIX_PASS",len(report))
    finally:
        browser.close()
        (out/"report.json").write_text(json.dumps({"sha":sha,"report":report},indent=2),encoding="utf-8")
