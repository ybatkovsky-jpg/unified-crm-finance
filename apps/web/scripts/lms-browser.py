import os
import uuid
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

origin = os.environ.get("LMS_TEST_ORIGIN")
assert origin in {"http://127.0.0.1:3311", "http://localhost:3311"}
out = Path(os.environ["LMS_SCREENSHOT_DIR"])
out.mkdir(parents=True, exist_ok=True)
password = str(uuid.uuid4())
email = f"browser-{uuid.uuid4().hex[:8]}@example.invalid"
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.environ.get("LMS_CHROMIUM_PATH"))
    admin = browser.new_context()
    response = admin.request.post(origin + "/api/auth/login", data={"email":"admin@local","password":os.environ["LMS_TEST_ADMIN_PASSWORD"]})
    assert response.ok
    sample = json.loads((Path(__file__).parent.parent / "src/lib/learning/sales-draft-v2.json").read_text(encoding="utf-8"))
    assert sample["version"] == 2 and len(sample["materials"]) == 5 and len(sample["questions"]) == 17
    sample["code"] = "browser-" + uuid.uuid4().hex[:8]
    sample["cooldownMin"] = 0
    program = admin.request.post(origin + "/api/learning", data={"action":"create","program":sample}).json()
    assert admin.request.post(origin + "/api/learning", data={"action":"publish","id":program["id"]}).ok
    response = admin.request.post(origin + "/api/users", data={"email":email,"name":"Учебный менеджер","password":password,"roleCodes":["manager_designer"]})
    assert response.status == 201
    employee = browser.new_context(viewport={"width":1440,"height":900})
    assert employee.request.post(origin + "/api/auth/login",data={"email":email,"password":password}).ok
    page = employee.new_page()
    page.set_default_timeout(60000)
    page.goto(origin + "/learning")
    page.get_by_role("heading",name="Моё обучение").wait_for()
    page.get_by_text("Материалы:",exact=False).first.wait_for()
    for width in [360,390,768,1024,1440,1920]:
        page.set_viewport_size({"width":width,"height":900})
        page.screenshot(path=str(out / f"learning-{width}.png"),full_page=True)
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"Horizontal overflow {width}"
    print("PASS six LMS viewport widths")
    page.set_viewport_size({"width":1440,"height":900})
    page.goto(origin + "/tasks")
    page.get_by_role("link",name="Начать обучение").first.wait_for()
    page.screenshot(path=str(out / "learning-task.png"),full_page=True)
    page.get_by_role("link",name="Начать обучение").first.click()
    page.get_by_role("heading",name="Моё обучение").wait_for()
    print("PASS linked automatic task")
    page.goto(origin + "/crm/contacts")
    page.get_by_role("button",name="Создать контакт").first.wait_for()
    page.get_by_role("button",name="Справка по текущему разделу").click()
    page.get_by_text("Создать контакт физического лица",exact=True).first.wait_for()
    page.screenshot(path=str(out / "learning-context.png"),full_page=True)
    page.get_by_role("button",name="Закрыть").click()
    page.get_by_role("button",name="Создать контакт").first.click()
    page.get_by_role("dialog").wait_for()
    form = page.get_by_role("dialog")
    form.get_by_placeholder("Иван", exact=True).fill("Алина")
    last_name = "Учебная" + "".join("абвгдежзийклмноп"[int(c, 16)] for c in uuid.uuid4().hex[:6])
    form.get_by_placeholder("Иванов", exact=True).fill(last_name)
    form.get_by_placeholder("+7 999 123-45-67").fill("+7 900 000-" + uuid.uuid4().hex[:4].replace("a","1").replace("b","2").replace("c","3").replace("d","4").replace("e","5").replace("f","6"))
    form.get_by_role("button", name="Справка по текущему разделу").click()
    page.get_by_role("dialog").last.get_by_role("heading",name="Справка по разделу").wait_for()
    page.get_by_role("dialog").last.get_by_role("button",name="Закрыть").click()
    assert form.get_by_placeholder("Иван",exact=True).input_value() == "Алина"
    page.screenshot(path=str(out / "contacts-create.png"),full_page=True)
    with page.expect_response(lambda r: r.url.endswith("/api/contacts") and r.request.method == "POST") as saved:
        form.get_by_role("button",name="Создать контакт").click()
    assert saved.value.status == 201
    contact = saved.value.json()["data"]
    print("PASS contact creation and context preserves input")
    page.goto(origin + "/deals")
    page.get_by_role("button",name="Создать сделку").click()
    form = page.get_by_role("dialog")
    title = "Кухня — учебный заказ " + uuid.uuid4().hex[:8]
    form.locator("#title").fill(title)
    form.locator("#amount").fill("245000")
    form.get_by_role("button", name="Добавить контакт").click()
    contact_search = form.get_by_placeholder("Поиск контакта...")
    contact_search.click()
    contact_search.fill(last_name)
    try:
        page.get_by_role("option").filter(has_text=last_name).click(timeout=20000)
    except Exception:
        page.screenshot(path=str(out / "debug-contact-search.png"), full_page=True)
        print("CONTACT SEARCH DEBUG:", page.locator("body").inner_text()[:2000])
        raise
    page.screenshot(path=str(out / "deals-create.png"),full_page=True)
    with page.expect_response(lambda r: r.url.endswith("/api/deals") and r.request.method == "POST") as saved:
        form.get_by_role("button",name="Создать",exact=True).click()
    assert saved.value.status == 201
    deal = saved.value.json()["data"]
    assert deal["contactId"] == contact["id"]
    page.goto(origin + "/deals/" + deal["id"])
    page.get_by_role("button",name="Создать КП").click()
    page.locator("#offer-title").fill("Кухня — стандарт")
    page.locator("#offer-amount").fill("245000")
    page.screenshot(path=str(out / "offer-create.png"),full_page=True)
    with page.expect_response(lambda r: r.url.endswith("/offers") and r.request.method == "POST") as saved:
        page.get_by_role("button",name="Создать",exact=True).click()
    assert saved.value.status == 201
    offer = saved.value.json()["data"]
    page.get_by_role("link", name=offer["number"], exact=True).wait_for()
    print("PASS deal and offer creation")
    with page.expect_response(lambda r: r.url.endswith("/convert-to-project") and r.request.method == "POST") as converted:
        page.get_by_role("button", name="Создать проект и договор").click()
    assert converted.value.status == 201, converted.value.text()
    order = converted.value.json()["data"]
    project, contract = order["project"], order["contract"]
    assert project["externalNumber"] == contract["number"] == order["sharedNumber"]
    assert project["contactId"] == contract["contactId"] == contact["id"]
    page.wait_for_url(origin + "/projects/" + project["id"])
    updated = page.request.get(origin + "/api/deals/" + deal["id"]).json()["data"]
    assert updated["projectId"] == project["id"] and updated["contractId"] == contract["id"]
    assert updated["stage"]["code"] == "contract"
    page.goto(origin + "/deals/" + deal["id"])
    page.get_by_role("link", name="Открыть договор №" + contract["number"]).wait_for()
    page.get_by_role("link", name="Открыть проект №" + project["externalNumber"]).wait_for()
    page.screenshot(path=str(out / "v2-order-linked.png"), full_page=True)
    for kind, entity, number in [("проект", project, project["externalNumber"]), ("договор", contract, contract["number"])]:
        page.get_by_role("link", name=f"Открыть {kind} №{number}").click()
        section = "projects" if kind == "проект" else "contracts"
        page.wait_for_url(origin + "/" + section + "/" + entity["id"])
        page.get_by_text(number, exact=False).first.wait_for()
        page.screenshot(path=str(out / f"v2-{section}.png"), full_page=True)
        page.goto(origin + "/deals/" + deal["id"])
    print("PASS linked contract and project, shared number and contract stage")
    page.goto(origin + "/learning")
    page.get_by_role("heading",name="Моё обучение").wait_for()
    assignment = page.locator("[data-slot=card]").filter(has=page.get_by_text(sample["title"] + " · редакция 2", exact=True)).first
    assignment.wait_for()
    # Existing synthetic programs may coexist; use first assigned course with the same material set.
    for title in [m["title"] for m in sample["materials"]]:
        assignment.get_by_text(title,exact=True).first.click()
        assignment.locator("details").filter(has_text=title).get_by_role("button",name="Подтвердить ознакомление").click()
    assignment.get_by_role("button",name="Начать тест").click()
    assignment.get_by_role("heading",name="Попытка 1").wait_for()
    assert assignment.locator("fieldset").count() == 17
    for question in sample["questions"]:
        group = assignment.locator("fieldset").filter(has_text=question["prompt"])
        for index in question["correct"]:
            group.get_by_text(question["options"][index],exact=True).click()
    page.screenshot(path=str(out / "learning-quiz.png"),full_page=True)
    assignment.get_by_role("button",name="Сдать тест").click()
    page.get_by_text("Тест сдан. Задача завершена.",exact=True).wait_for()
    page.screenshot(path=str(out / "v2-learning-completed.png"), full_page=True)
    own = employee.request.get(origin + "/api/learning").json()["assignments"]
    completed = next(a for a in own if a["programId"] == program["id"])
    assert completed["completedAt"]
    tasks = employee.request.get(origin + "/api/tasks").json()["data"]
    assert next(t for t in tasks if t["id"] == completed["taskId"])["status"] == "done"
    print("PASS browser v2 quiz and task completion")
    browser.close()
