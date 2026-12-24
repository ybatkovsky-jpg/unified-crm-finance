"""E3 browser matrix and real UI mutations. Disposable DB and loopback mail only."""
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
for name,value in {
    "PRODUCTION_MAIL_LOCAL_TEST":"1",
    "PRODUCTION_MAIL_SMTP_HOST":"127.0.0.1",
    "PRODUCTION_MAIL_IMAP_HOST":"127.0.0.1",
    "PRODUCTION_MAIL_SMTP_PORT":"2525",
    "PRODUCTION_MAIL_IMAP_PORT":"2993",
    "PRODUCTION_MAIL_ADDRESS":"factory@example.test",
    "PRODUCTION_MAIL_USER":"e4",
    "PRODUCTION_MAIL_PASSWORD":"e4-local-only",
}.items():
    assert env.get(name)==value, "Unsafe or missing loopback configuration: "+name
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
    body = response.json()
    return body.get("data", body) if isinstance(body, dict) else body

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
        # Positive manager date mutation and persisted readback, independently at each width.
        for width in (360,768,1440):
            ctx = browser.new_context(viewport={"width":width,"height":900},locale="ru-RU")
            try:
                login(ctx,"OPS03E_M","manager_designer")
                project,pid,sid = fixtures[0]
                page = ctx.new_page()
                page.goto(origin+"/projects/"+project,wait_until="networkidle")
                card = page.locator(f'[data-production-id="{pid}"]')
                card.wait_for()
                start,end = {360:("2091-01-01","2091-01-03"),768:("2091-02-01","2091-02-03"),1440:("2091-03-01","2091-03-03")}[width]
                card.get_by_label("Плановое начало").fill(start)
                card.get_by_label("Плановое окончание").fill(end)
                with page.expect_response(lambda r:r.url==origin+"/api/productions/"+pid and r.request.method=="PATCH") as pending:
                    card.get_by_role("button",name="Сохранить плановые даты").click()
                assert pending.value.status==200
                saved=call(ctx,"GET","/api/productions/"+pid)
                assert saved["plannedStartDate"][:10]==start and saved["plannedEndDate"][:10]==end
                page.reload(wait_until="networkidle")
                card.wait_for()
                assert card.get_by_label("Плановое начало").input_value()==start
                assert card.get_by_label("Плановое окончание").input_value()==end
                page.screenshot(path=str(out/f"manager-dates-{width}.png"),animations="disabled")
                report.append({"case":"manager-dates-persisted","width":width,"status":"PASS"})
                # Navigate to the other manager's order; no foreign production data may render.
                foreign_project,foreign_pid,_=fixtures[1]
                exposed=[]
                def inspect(response):
                    if response.url.startswith(origin+"/api/") and "production" in response.url and response.ok:
                        exposed.append(response.url)
                page.on("response",inspect)
                page.goto(origin+"/projects/"+foreign_project,wait_until="networkidle")
                assert page.locator(f'[data-production-id="{foreign_pid}"]').count()==0
                assert not any(foreign_project in url or foreign_pid in url for url in exposed)
                response=ctx.request.get(origin+"/api/productions/"+foreign_pid)
                assert response.status==404
                report.append({"case":"manager-foreign-navigation","width":width,"status":"PASS"})
            finally:
                ctx.close()
        print("E3_CHROME_MANAGER_WRITE_FOREIGN_PASS",6)
        # Actual role mutation revokes the existing browser session. No response interception.
        admin = browser.new_context()
        try:
            login(admin,"ADMIN","admin")
            project,pid,_ = fixtures[0]
            endpoint="/api/productions/"+pid
            for width in (360,768,1440):
                ctx=browser.new_context(viewport={"width":width,"height":900},locale="ru-RU")
                try:
                    login(ctx,"OPS03E_M","manager_designer")
                    page=ctx.new_page()
                    page.goto(origin+"/projects/"+project,wait_until="networkidle")
                    card=page.locator(f'[data-production-id="{pid}"]')
                    card.wait_for()
                    before=call(admin,"GET",endpoint)
                    card.get_by_label("Плановое начало").fill("2092-01-01")
                    card.get_by_label("Плановое окончание").fill("2092-01-03")
                    try:
                        call(admin,"PATCH","/api/users/"+env["OPS03E_M_ID"],{"roleCodes":["accountant"]})
                        with page.expect_response(lambda r:r.url==origin+endpoint and r.request.method=="PATCH") as pending:
                            card.get_by_role("button",name="Сохранить плановые даты").click()
                        assert pending.value.status==401
                        assert call(admin,"GET",endpoint)==before
                        # Require visible error or explicit authentication redirect, never silent success.
                        page.wait_for_function("""() => location.pathname === '/login' ||
                            [...document.querySelectorAll('[role=alert]')].some(e=>e.getBoundingClientRect().height>0 && e.textContent.trim())""")
                        page.screenshot(path=str(out/f"revoked-manager-{width}.png"),animations="disabled")
                        report.append({"case":"revoked-manager-visible-denial","width":width,"status":"PASS"})
                    finally:
                        call(admin,"PATCH","/api/users/"+env["OPS03E_M_ID"],{"roleCodes":["manager_designer"]})
                finally:
                    ctx.close()
            print("E3_CHROME_REVOKED_MANAGER_PASS",3)
            # Combined M+T: global read/assigned execution must not broaden own dates/create.
            try:
                call(admin,"PATCH","/api/users/"+env["OPS03E_M_ID"],{"roleCodes":["manager_designer","technologist"]})
                for width in (360,768,1440):
                    ctx=browser.new_context(viewport={"width":width,"height":900},locale="ru-RU")
                    try:
                        email,password=env["OPS03E_M_EMAIL"],env["OPS03E_M_PASSWORD"]
                        response=ctx.request.post(origin+"/api/auth/login",data={"email":email,"password":password},headers={"Origin":origin})
                        assert response.status==200
                        me=ctx.request.get(origin+"/api/auth/me").json()
                        assert set(me.get("user",me.get("data",me))["roleCodes"])=={"manager_designer","technologist"}
                        page=ctx.new_page()
                        for index in (0,1):
                            project,pid,sid=fixtures[index]
                            page.goto(origin+"/projects/"+project,wait_until="networkidle")
                            card=page.locator(f'[data-production-id="{pid}"]')
                            card.wait_for()
                            assert card.get_by_role("button",name="Сохранить плановые даты").count()==int(index==0)
                            assert card.get_by_role("button",name="Запустить производство").count()==0
                            card.get_by_text("Этапы наряда",exact=True).click()
                            assert card.get_by_role("button",name="Начать этап").count()==0
                        report.append({"case":"combined-manager-technologist","width":width,"status":"PASS"})
                    finally:
                        ctx.close()
            finally:
                call(admin,"PATCH","/api/users/"+env["OPS03E_M_ID"],{"roleCodes":["manager_designer"]})
            print("E3_CHROME_COMBINED_ROLE_PASS",3)
            # Mail and partner controls: synthetic partner, no external mail.
            project=projects[0]
            partner=call(admin,"POST","/api/projects/"+project+"/productions",{"title":"E3 partner "+str(uuid.uuid4()),"type":"PLATE","materialMode":"partner_materials","partnerId":env["OPS03E_PARTNER_ID"],"idempotencyKey":str(uuid.uuid4())})
            for prefix,role in roles:
                if role not in ("admin","director","supply","manager_designer","technologist") or prefix=="OPS03E_M2":
                    continue
                ctx=browser.new_context(viewport={"width":360,"height":900},locale="ru-RU")
                try:
                    login(ctx,prefix,role)
                    page=ctx.new_page()
                    page.goto(origin+"/projects/"+project,wait_until="networkidle")
                    card=page.locator(f'[data-production-id="{partner["id"]}"]')
                    card.wait_for()
                    allowed=role in ("admin","director","supply")
                    assert card.get_by_role("button",name="Подтвердить наличие материалов партнёра").count()==int(allowed)
                    summary=card.get_by_text("Переписка по наряду",exact=True)
                    summary.focus()
                    with page.expect_response(lambda r:r.url==origin+"/api/productions/"+partner["id"]+"/mail" and r.request.method=="GET") as mail:
                        page.keyboard.press("Enter")
                    assert mail.value.status==200
                    card.get_by_text("Переписки по наряду пока нет.",exact=True).wait_for(state="visible")
                    if allowed:
                        card.get_by_role("button",name="Отправить наряд").wait_for(state="visible")
                        card.get_by_role("button",name="Проверить ответы").wait_for(state="visible")
                    assert card.get_by_role("button",name="Отправить наряд").count()==int(allowed)
                    assert card.get_by_role("button",name="Проверить ответы").count()==int(allowed)
                    page.screenshot(path=str(out/f"partner-mail-{prefix}.png"),animations="disabled")
                    report.append({"case":"partner-mail-controls","role":prefix,"width":360,"status":"PASS"})
                finally:
                    ctx.close()
            print("E3_CHROME_PARTNER_MAIL_CONTROLS_PASS",5)
            # Real addressed warehouse UI writes using the synthetic stock and BOM.
            project,pid,_=fixtures[0]
            stock,bom=env["OPS03E_STOCK_ID"],env["OPS03E_BOM_ITEM_ID"]
            call(admin,"POST","/api/warehouse/"+stock+"/transactions",{"type":"in","quantity":20,"idempotencyKey":str(uuid.uuid4())})
            # Full allocated coverage is required before activation.
            call(admin,"PUT","/api/productions/"+pid+"/allocation",{"bomItemId":bom,"quantity":3})
            ctx=browser.new_context(viewport={"width":360,"height":900},locale="ru-RU")
            try:
                login(ctx,"OPS03E_W","storekeeper")
                page=ctx.new_page()
                page.goto(origin+"/procurement/warehouse/"+stock,wait_until="networkidle")
                page.get_by_label("Идентификатор наряда").fill(pid)
                page.get_by_label("Идентификатор строки спецификации").fill(bom)
                page.get_by_label("Адресное количество").fill("3")
                page.get_by_label("Основание операции").fill("E3 synthetic reserve")
                before=call(admin,"GET","/api/warehouse/"+stock)
                with page.expect_response(lambda r:r.url==origin+"/api/productions/"+pid+"/reserve" and r.request.method=="POST") as pending:
                    page.get_by_role("button",name="Выполнить адресную операцию").click()
                assert pending.value.status==201
                page.get_by_text("Адресная операция выполнена.",exact=True).wait_for()
                after=call(admin,"GET","/api/warehouse/"+stock)
                assert after["reservedQty"]==before["reservedQty"]+3
                assert after["quantity"]==before["quantity"]
                call(admin,"PATCH","/api/productions/"+pid,{"status":"active","materialsReceived":True})
                page.get_by_label("Адресная операция").select_option("out")
                page.get_by_label("Адресное количество").fill("1")
                page.get_by_label("Основание операции").fill("E3 synthetic issue")
                with page.expect_response(lambda r:r.url==origin+"/api/warehouse/"+stock+"/transactions" and r.request.method=="POST") as pending:
                    page.get_by_role("button",name="Выполнить адресную операцию").click()
                assert pending.value.status==201
                page.get_by_text("Адресная операция выполнена.",exact=True).wait_for()
                issued=call(admin,"GET","/api/warehouse/"+stock)
                assert issued["quantity"]==after["quantity"]-1
                assert issued["reservedQty"]==after["reservedQty"]-1
                page.get_by_label("Адресное количество").fill("10")
                with page.expect_response(lambda r:r.url==origin+"/api/warehouse/"+stock+"/transactions" and r.request.method=="POST") as pending:
                    page.get_by_role("button",name="Выполнить адресную операцию").click()
                assert pending.value.status==409
                denial=page.locator('p[role="alert"]').filter(has_text=re.compile(r"\S"))
                denial.wait_for(state="visible")
                assert denial.inner_text().strip(), "Warehouse denial must have visible nonempty feedback"
                unchanged=call(admin,"GET","/api/warehouse/"+stock)
                assert unchanged==issued
                page.screenshot(path=str(out/"warehouse-addressed-denial.png"),animations="disabled")
                report.append({"case":"warehouse-addressed-reserve-issue-denial","width":360,"status":"PASS"})
            finally:
                ctx.close()
            print("E3_CHROME_WAREHOUSE_ADDRESSED_PASS",1)
            # Partner confirmation through actual UI, then persisted readback.
            ctx=browser.new_context(viewport={"width":768,"height":900},locale="ru-RU")
            try:
                login(ctx,"OPS03E_S","supply")
                page=ctx.new_page()
                page.goto(origin+"/projects/"+projects[0],wait_until="networkidle")
                card=page.locator(f'[data-production-id="{partner["id"]}"]')
                card.wait_for()
                endpoint="/api/productions/"+partner["id"]
                with page.expect_response(lambda r:r.url==origin+endpoint and r.request.method=="PATCH") as pending:
                    card.get_by_role("button",name="Подтвердить наличие материалов партнёра").click()
                assert pending.value.status==200
                saved=call(admin,"GET",endpoint)
                assert saved["partnerMaterialsConfirmedAt"]
                page.reload(wait_until="networkidle")
                card.wait_for()
                assert card.get_by_role("button",name="Подтвердить наличие материалов партнёра").count()==0
                report.append({"case":"partner-confirmation-persisted","width":768,"status":"PASS"})
            finally:
                ctx.close()
            print("E3_CHROME_PARTNER_CONFIRM_PASS",1)
            # Keyboard modal trap and focus restoration on a pristine planning fixture.
            ctx=browser.new_context(viewport={"width":360,"height":900},locale="ru-RU")
            try:
                login(ctx,"ADMIN","admin")
                page=ctx.new_page()
                project,pid,_=fixtures[1]
                page.goto(origin+"/projects/"+project,wait_until="networkidle")
                card=page.locator(f'[data-production-id="{pid}"]')
                trigger=card.get_by_role("button",name=re.compile("Удалить наряд"))
                trigger.focus()
                page.keyboard.press("Enter")
                # Base UI AlertDialog currently exposes the dialog role.
                dialog=page.locator('[data-slot="alert-dialog-content"][role="dialog"]')
                dialog.wait_for()
                for key in ["Tab"]*5+["Shift+Tab"]*5:
                    page.keyboard.press(key)
                    # Base UI may briefly focus a sentinel while wrapping focus.
                    page.wait_for_function(
                        "(el)=>el.contains(document.activeElement)",
                        arg=dialog.element_handle(), timeout=1000
                    )
                    assert dialog.evaluate("(el)=>el.contains(document.activeElement)")
                page.keyboard.press("Escape")
                dialog.wait_for(state="hidden")
                page.wait_for_function("(id)=>document.activeElement?.closest('[data-production-id]')?.getAttribute('data-production-id')===id",arg=pid)
                assert trigger.evaluate("(el)=>document.activeElement===el")
                assert call(admin,"GET","/api/productions/"+pid)["status"]=="planning"
                report.append({"case":"delete-dialog-keyboard-focus","width":360,"status":"PASS"})
            finally:
                ctx.close()
            print("E3_CHROME_KEYBOARD_FOCUS_PASS",1)
            # Final UI mail mutations: existing loopback generates a referenced reply.
            ctx=browser.new_context(viewport={"width":768,"height":900},locale="ru-RU")
            try:
                login(ctx,"OPS03E_S","supply")
                page=ctx.new_page()
                page.goto(origin+"/projects/"+projects[0],wait_until="networkidle")
                card=page.locator(f'[data-production-id="{partner["id"]}"]')
                card.wait_for()
                mailpath="/api/productions/"+partner["id"]+"/mail"
                def open_mail():
                    with page.expect_response(lambda r:r.url==origin+mailpath and r.request.method=="GET") as pending:
                        card.get_by_text("Переписка по наряду",exact=True).click()
                    assert pending.value.status==200
                def mail_action(label,action,code):
                    with page.expect_response(lambda r:r.url==origin+mailpath and r.request.method=="POST" and r.request.post_data_json.get("action")==action) as pending:
                        card.get_by_role("button",name=label,exact=True).click()
                    assert pending.value.status==code
                    return pending.value.json()["data"]
                open_mail()
                note="E3 final UI "+str(uuid.uuid4())
                card.get_by_label("Уточнение к письму").fill(note)
                sent=mail_action("Отправить наряд","send",201)
                assert sent["status"]=="sent"
                card.get_by_text(note,exact=False).wait_for(state="visible")
                saved=call(admin,"GET",mailpath)["messages"]
                assert sum(m["id"]==sent["id"] and m["status"]=="sent" and note in m["body"] for m in saved)==1
                page.screenshot(path=str(out/"final-mail-send.png"),animations="disabled")
                report.append({"case":"mail-ui-send-persisted","status":"PASS"})
                mail_action("Проверить ответы","sync",200)
                card.get_by_text("E4 synthetic confirmation",exact=True).wait_for(state="visible")
                incoming=[m for m in call(admin,"GET",mailpath)["messages"] if m["direction"]=="incoming" and m["body"].strip()=="E4 synthetic confirmation"]
                assert len(incoming)==1
                assert len(incoming[0]["Attachment"])==1
                page.screenshot(path=str(out/"final-mail-sync.png"),animations="disabled")
                report.append({"case":"mail-ui-sync-persisted","status":"PASS"})
                unmatched=call(admin,"GET",mailpath)["unmatched"]
                seedmail=next(m for m in unmatched if m["id"]==env["OPS03E_MAIL_ID"])
                card.get_by_text(re.compile("Письма без наряда")).click()
                row=card.locator("li").filter(has=page.get_by_text(seedmail["subject"],exact=True))
                with page.expect_response(lambda r:r.url==origin+mailpath and r.request.method=="POST" and r.request.post_data_json.get("action")=="attach") as pending:
                    row.get_by_role("button",name="Привязать к этому наряду").click()
                assert pending.value.status==200
                card.locator("article").get_by_text(seedmail["subject"],exact=True).wait_for(state="visible")
                page.reload(wait_until="networkidle")
                card.wait_for()
                open_mail()
                card.locator("article").get_by_text(seedmail["subject"],exact=True).wait_for(state="visible")
                saved=call(admin,"GET",mailpath)
                assert sum(m["id"]==seedmail["id"] for m in saved["messages"])==1
                assert not any(m["id"]==seedmail["id"] for m in saved["unmatched"])
                page.screenshot(path=str(out/"final-mail-attach.png"),animations="disabled")
                report.append({"case":"mail-ui-attach-reload","status":"PASS"})
            finally:
                ctx.close()
            print("E3_CHROME_FINAL_MAIL_MUTATIONS_PASS",3)
            # Forbidden fresh roles have no control; direct authenticated request must be 403.
            # A real stale supply UI click after demotion must be 401 with visible feedback.
            for prefix,role in (("OPS03E_M","manager_designer"),("OPS03E_T","technologist")):
                target=call(admin,"POST","/api/projects/"+projects[0]+"/productions",{"title":"E3 denial "+str(uuid.uuid4()),"type":"PLATE","materialMode":"partner_materials","partnerId":env["OPS03E_PARTNER_ID"],"idempotencyKey":str(uuid.uuid4())})
                endpoint="/api/productions/"+target["id"]
                before=call(admin,"GET",endpoint)
                ctx=browser.new_context(viewport={"width":768,"height":900},locale="ru-RU")
                try:
                    login(ctx,prefix,role)
                    page=ctx.new_page()
                    page.goto(origin+"/projects/"+projects[0],wait_until="networkidle")
                    card=page.locator(f'[data-production-id="{target["id"]}"]')
                    card.wait_for()
                    assert card.get_by_role("button",name="Подтвердить наличие материалов партнёра").count()==0
                    denied=ctx.request.patch(origin+endpoint,data={"partnerMaterialsConfirmed":True},headers={"Origin":origin})
                    assert denied.status==403
                    assert call(admin,"GET",endpoint)==before
                finally:
                    ctx.close()
                ctx=browser.new_context(viewport={"width":768,"height":900},locale="ru-RU")
                try:
                    login(ctx,"OPS03E_S","supply")
                    page=ctx.new_page()
                    page.goto(origin+"/projects/"+projects[0],wait_until="networkidle")
                    card=page.locator(f'[data-production-id="{target["id"]}"]')
                    button=card.get_by_role("button",name="Подтвердить наличие материалов партнёра")
                    button.wait_for(state="visible")
                    try:
                        call(admin,"PATCH","/api/users/"+env["OPS03E_S_ID"],{"roleCodes":[role]})
                        with page.expect_response(lambda r:r.url==origin+endpoint and r.request.method=="PATCH") as pending:
                            button.click()
                        assert pending.value.status==401
                        denial=card.locator('p[role="alert"]').filter(has_text=re.compile(r"\S"))
                        denial.wait_for(state="visible")
                        assert call(admin,"GET",endpoint)==before
                        page.screenshot(path=str(out/f"final-partner-denial-{role}.png"),animations="disabled")
                        report.append({"case":"partner-confirmation-denial","role":role,"status":"PASS"})
                    finally:
                        call(admin,"PATCH","/api/users/"+env["OPS03E_S_ID"],{"roleCodes":["supply"]})
                finally:
                    ctx.close()
            print("E3_CHROME_FINAL_PARTNER_DENIAL_PASS",2)
            # Actual assigned technologist execution on the activated warehouse fixture.
            project,pid,sid=fixtures[0]
            ctx=browser.new_context(viewport={"width":768,"height":900},locale="ru-RU")
            try:
                login(ctx,"OPS03E_T","technologist")
                page=ctx.new_page()
                page.goto(origin+"/projects/"+project,wait_until="networkidle")
                card=page.locator(f'[data-production-id="{pid}"]')
                card.get_by_text("Этапы наряда",exact=True).click()
                stage=card.locator(f'[data-production-stage-id="{sid}"]')
                for label,status in (("Начать этап","active"),("Завершить этап","completed")):
                    with page.expect_response(lambda r:r.url==origin+"/api/stages/"+sid and r.request.method=="PATCH") as pending:
                        stage.get_by_role("button",name=label,exact=True).click()
                    assert pending.value.status==200
                    saved=next(x for x in call(admin,"GET","/api/productions/"+pid)["ProductionStage"] if x["id"]==sid)
                    assert saved["status"]==status and saved["assigneeId"]==env["OPS03E_T_ID"]
                page.reload(wait_until="networkidle")
                card.get_by_text("Этапы наряда",exact=True).click()
                stage.get_by_text("Завершён",exact=True).wait_for(state="visible")
                page.screenshot(path=str(out/"final-technologist-stage.png"),animations="disabled")
                report.append({"case":"technologist-assigned-stage-execution","status":"PASS"})
            finally:
                ctx.close()
            print("E3_CHROME_FINAL_TECH_STAGE_PASS",1)




        finally:
            admin.close()


    finally:
        browser.close()
        (out/"report.json").write_text(json.dumps({"sha":sha,"report":report},indent=2),encoding="utf-8")
