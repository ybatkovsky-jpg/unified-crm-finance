"""G2 CR10B lifecycle Chrome UI on a disposable cloned database; no external services."""
import json
import os
import subprocess
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import psycopg2
import requests
from playwright.sync_api import expect, sync_playwright

assert __debug__
env = os.environ
dsn = env["OPS03G_UI_DSN"]
u = urlsplit(dsn)
assert u.scheme in ("postgres", "postgresql") and u.hostname == "127.0.0.1"
assert u.path == "/unified_crm_03g_c_ui_verify" and not u.query and not u.fragment
origin = env["OPS03G_UI_ORIGIN"]
assert origin == "http://127.0.0.1:3173"
sha = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
assert sha == env["OPS03G_UI_SHA"]
project = env["OPS03E_PROJECT_ID"]
stock = env["OPS03E_STOCK_ID"]
bom = env["OPS03E_BOM_ITEM_ID"]

db = psycopg2.connect(dsn)
db.set_session(readonly=True, autocommit=True)


def rows(query, args=()):
    with db.cursor() as cursor:
        cursor.execute(query, args)
        return cursor.fetchall()


assert rows("SELECT current_database()") == [("unified_crm_03g_c_ui_verify",)]


def key():
    return str(uuid.uuid4())


admin = requests.Session()
admin.trust_env = False


def request(session, method, path, body=None, expected=200):
    response = session.request(
        method, origin + path, json=body, headers={"Origin": origin}, timeout=30, allow_redirects=False
    )
    if expected is not None:
        assert response.status_code == expected, (method, path, expected, response.status_code, response.text[:300])
    return response


login = request(admin, "POST", "/api/auth/login", {"email": env["ADMIN_EMAIL"], "password": env["ADMIN_PASSWORD"]}, 200)
assert "admin" in login.json()["user"]["roleCodes"]
token_key = key()
out = Path(env["OPS03G_UI_OUT"]).resolve() / (sha[:8] + "-" + token_key[:8])
out.mkdir(parents=True, exist_ok=False)
evidence = {
    "sha": sha,
    "production": None,
    "project": project,
    "readiness": {},
    "captures": [],
    "writes": [],
    "errors": [],
    "result": "FAIL",
}


def save():
    (out / "results.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


try:
    setup = {
        "title": "CR10B UI " + token_key[:8],
        "idempotencyKey": token_key,
        "type": "PLATE",
        "materialMode": "our_materials",
    }
    prod = request(admin, "POST", "/api/projects/" + project + "/productions", setup, 201).json()["data"]
    pid = prod["id"]
    url = "/api/productions/" + pid
    evidence["production"] = pid
    assert prod["status"] == "planning" and len(prod["ProductionStage"]) == 8

    # Current quantitative readiness path: stock in, allocate, reserve, activate. No direct status SQL.
    request(
        admin,
        "POST",
        "/api/warehouse/" + stock + "/transactions",
        {"type": "in", "quantity": 20, "idempotencyKey": key()},
        201,
    )
    request(admin, "PUT", url + "/allocation", {"bomItemId": bom, "quantity": 3}, 200)
    readiness_before = request(admin, "GET", url + "/readiness", None, 200).json()["data"]
    assert readiness_before["productionFullyCovered"] is False
    request(
        admin,
        "POST",
        url + "/reserve",
        {
            "warehouseItemId": stock,
            "bomItemId": bom,
            "quantity": 3,
            "reason": "CR10B quantitative readiness",
            "idempotencyKey": key(),
        },
        201,
    )
    readiness_after = request(admin, "GET", url + "/readiness", None, 200).json()["data"]
    assert readiness_after["productionFullyCovered"] is True
    evidence["readiness"] = {
        "beforeReserveFullyCovered": readiness_before["productionFullyCovered"],
        "afterReserveFullyCovered": readiness_after["productionFullyCovered"],
        "allocationApi": "PUT /allocation; POST /reserve; GET /readiness",
    }
    request(admin, "PATCH", url, {"status": "active", "materialsReceived": True}, 200)

    ids = {stage["code"]: stage["id"] for stage in prod["ProductionStage"]}
    for code in ("ZAKAZ_MATERIALOV", "POSTUPLENIE", "RASKROY", "POLIROVKA", "KONTROL_KACHESTVA"):
        stage_path = "/api/stages/" + ids[code]
        request(admin, "PATCH", stage_path, {"status": "active"}, 200)
        request(admin, "PATCH", stage_path, {"status": "completed"}, 200)
    packaging_path = "/api/stages/" + ids["UPAKOVKA"]
    request(admin, "PATCH", packaging_path, {"status": "active"}, 200)
    save()

    def check_db(phase):
        api = request(admin, "GET", url, None, 200).json()["data"]
        result = rows(
            'SELECT status,progress,"actualEndDate","deletedAt" FROM "Production" WHERE id=%s AND "deletedAt" IS NULL',
            (pid,),
        )
        assert len(result) == 1
        status, progress, end, deleted_at = result[0]
        assert deleted_at is None
        expected_completed = phase == "completed"
        assert status == api["status"] == ("completed" if expected_completed else "active")
        assert progress == api["progress"] == (100 if expected_completed else 0)
        assert (end is not None) == expected_completed
        stages = rows(
            'SELECT code,status,"completedAt" IS NOT NULL FROM "ProductionStage" WHERE "productionId"=%s ORDER BY code',
            (pid,),
        )
        assert len(stages) == 8
        assert stages == sorted((s["code"], s["status"], bool(s["completedAt"])) for s in api["ProductionStage"])
        for code, stage_status, dated in stages:
            if code in ("DOSTAVKA", "MONTAZH"):
                expected = ("pending", False)
            elif code == "UPAKOVKA" and phase == "before":
                expected = ("active", False)
            else:
                expected = ("completed", True)
            assert (stage_status, dated) == expected, (phase, code, stage_status, dated, expected)
        evidence[phase] = {
            "status": status,
            "progress": progress,
            "actualEndDate": end.isoformat() if end else None,
            "stages": [list(row) for row in stages],
            "apiDbMatchAfterReload": True,
        }
        save()

    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        evidence["chrome"] = browser.version
        context = browser.new_context(
            viewport={"width": 1440, "height": 1600}, service_workers="block", reduced_motion="reduce"
        )
        context.add_cookies(
            [{"name": "pro_session", "value": admin.cookies["pro_session"], "url": origin, "httpOnly": True}]
        )
        page = context.new_page()
        page.set_default_timeout(15000)
        page.on("pageerror", lambda error: evidence["errors"].append(type(error).__name__))

        def response_handler(response):
            path = urlsplit(response.url).path
            if response.request.method == "PATCH" and path in (url, packaging_path):
                evidence["writes"].append([path, response.status])
            if response.status >= 400 and (path.startswith(url) or path == packaging_path):
                evidence["errors"].append([path, response.status])

        page.on("response", response_handler)
        card = page.locator('[data-production-id="' + pid + '"]')
        packaging = card.locator('[data-production-stage-id="' + ids["UPAKOVKA"] + '"]')
        ready = card.get_by_role("button", name="Отметить готовность", exact=True)

        def capture(phase):
            # Reload first so all UI assertions observe persisted server state, not optimistic React state.
            page.goto(origin + "/projects/" + project)
            expect(card).to_be_visible()
            expect(card.locator("h3").first).to_have_text(setup["title"])
            check_db(phase)
            card.locator("summary").filter(has_text="Этапы наряда").click()
            expect(packaging).to_be_visible()
            expect(card.locator("[data-production-stage-id]")).to_have_count(8)
            expect(card.locator('button[aria-label^="Удалить наряд"]')).to_have_count(0)
            if phase == "before":
                expect(
                    card.get_by_role(
                        "button", name="Осталось этапов изготовления: 1", exact=True
                    )
                ).to_be_disabled()
                expect(packaging.get_by_role("button", name="Завершить этап", exact=True)).to_be_enabled()
                expect(ready).to_have_count(0)
            elif phase == "ready":
                expect(ready).to_be_enabled()
                expect(packaging.get_by_role("button", name="Завершить этап", exact=True)).to_have_count(0)
            else:
                expect(card.get_by_text("Завершено", exact=True).first).to_be_visible()
                expect(card.get_by_text("100%", exact=True)).to_be_visible()
                expect(card.locator("[data-production-external-stages]")).to_be_visible()
                expect(ready).to_have_count(0)
                expect(card.locator("[data-production-stage-id] button")).to_have_count(0)
                expect(card.get_by_role("button", name="Сохранить прогресс")).to_have_count(0)
                expect(card.get_by_role("button", name="Отменить наряд", exact=True)).to_have_count(0)
                expect(card.get_by_role("button", name="Приостановить", exact=True)).to_have_count(0)
            for width in (360, 768, 1440):
                page.set_viewport_size({"width": width, "height": 1600})
                page.evaluate(
                    "()=>document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))"
                )
                card.scroll_into_view_if_needed()
                # Keep the sticky app header above the card instead of covering its title/status.
                card.evaluate(
                    "c=>{const top=c.getBoundingClientRect().top;if(top<140)window.scrollBy(0,top-140)}"
                )
                page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))")
                filename = phase + "-" + str(width) + ".png"
                card.screenshot(path=str(out / filename), animations="disabled")
                dims = card.evaluate(
                    """c=>({client:c.clientWidth,scroll:c.scrollWidth,
                    left:c.getBoundingClientRect().left,right:c.getBoundingClientRect().right})"""
                )
                evidence["captures"].append({"phase": phase, "width": width, "file": filename, **dims})
                save()
                assert dims["scroll"] <= dims["client"] + 1 and dims["left"] >= -1 and dims["right"] <= width + 1, (
                    filename,
                    dims,
                )

        def click_complete(button, path):
            with page.expect_response(
                lambda response: urlsplit(response.url).path == path and response.request.method == "PATCH"
            ) as info:
                button.click()
            assert info.value.status == 200 and info.value.request.post_data_json["status"] == "completed"

        try:
            capture("before")
            click_complete(
                packaging.get_by_role("button", name="Завершить этап", exact=True), packaging_path
            )
            expect(ready).to_be_enabled()
            capture("ready")
            click_complete(ready, url)
            expect(card.get_by_text("100%", exact=True)).to_be_visible()
            capture("completed")
            assert evidence["writes"] == [[packaging_path, 200], [url, 200]], evidence["writes"]
            assert not evidence["errors"] and len(evidence["captures"]) == 9, evidence["errors"]
            evidence["result"] = "PASS"
            print("CR10B_LIFECYCLE_UI_PASS", pid, out, flush=True)
        finally:
            save()
            browser.close()
finally:
    save()
    try:
        request(admin, "POST", "/api/auth/logout", None, 200)
    finally:
        db.close()
