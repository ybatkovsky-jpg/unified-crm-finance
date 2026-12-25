import os
from pathlib import Path
from playwright.sync_api import sync_playwright

origin = os.environ['HTTP_SMOKE_BASE_URL'].rstrip('/')
project_id = os.environ['FIN_BROWSER_PROJECT_ID']
project_name = os.environ['FIN_BROWSER_PROJECT_NAME']
out = Path(os.environ['FIN_BROWSER_SHOT_DIR'])
out.mkdir(parents=True, exist_ok=True)

errors = []
with sync_playwright() as p:
    try:
        browser = p.chromium.launch(headless=True)
    except Exception:
        browser = p.chromium.launch(headless=True, executable_path=r'C:\Program Files\Google\Chrome\Application\chrome.exe')
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='ru-RU')
    login = context.request.post(origin + '/api/auth/login', data={'email': 'admin@local', 'password': 'admin123'})
    assert login.ok, f'admin login failed {login.status}'
    page = context.new_page()
    page.set_default_timeout(45000)
    page.on('pageerror', lambda e: errors.append(str(e)))

    def visit(route, filename, expect_text=None):
        response = page.goto(origin + route, wait_until='domcontentloaded')
        assert response is not None and response.status == 200, f'{route} HTTP {response.status if response else None}'
        page.locator('main').first.wait_for(timeout=30000)
        if expect_text:
            page.get_by_text(expect_text, exact=False).first.wait_for(timeout=20000)
        page.wait_for_timeout(500)
        page.screenshot(path=str(out / filename), full_page=True)
        assert not errors, f'page errors on {route}: {errors}'

    visit('/finance', 'finance-1440.png')
    visit('/finance/transactions', 'finance-transactions-1440.png', 'C556 Browser receipt')
    visit('/projects/' + project_id, 'project-detail-1440.png', project_name)
    page.set_viewport_size({'width': 360, 'height': 900})
    visit('/finance', 'finance-360.png')
    print('FIN_C556_BROWSER_REAL_CHROMIUM_FINANCE_TRANSACTIONS_PROJECT_DETAIL_PASS')
    browser.close()
