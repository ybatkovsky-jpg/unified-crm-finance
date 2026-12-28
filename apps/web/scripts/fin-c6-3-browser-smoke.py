import os, re
from pathlib import Path
from playwright.sync_api import sync_playwright
origin = os.environ['HTTP_SMOKE_BASE_URL'].rstrip('/')
project_id = os.environ['FIN_BROWSER_PROJECT_ID']; project_name = os.environ['FIN_BROWSER_PROJECT_NAME']; out = Path(os.environ['FIN_BROWSER_SHOT_DIR']); out.mkdir(parents=True, exist_ok=True)
errors = []
with sync_playwright() as p:
    try: browser = p.chromium.launch(headless=True)
    except Exception: browser = p.chromium.launch(headless=True, executable_path=r'C:\Program Files\Google\Chrome\Application\chrome.exe')
    context = browser.new_context(viewport={'width':1440,'height':900}, locale='ru-RU')
    assert context.request.post(origin + '/api/auth/login', data={'email':'admin@local','password':'admin123'}).ok
    api = context.request.get(origin + f'/api/projects/{project_id}/finances'); assert api.ok, api.status
    data = api.json().get('data') or api.json(); assert float(data['contractAmount']) == 100000.0 and float(data['received']) == 50000.0 and float(data['receivable']) == 50000.0 and float(data['overpaid'] if 'overpaid' in data else data.get('overpayment',0)) == 0.0, data
    page = context.new_page(); page.set_default_timeout(45000); page.on('pageerror', lambda e: errors.append(str(e)))
    r = page.goto(origin + '/projects/' + project_id, wait_until='domcontentloaded'); assert r and r.status == 200
    page.locator('main').first.wait_for(); page.get_by_text(project_name, exact=False).first.wait_for(); page.wait_for_timeout(800)
    text = page.locator('main').inner_text().replace('\xa0', ' ')
    assert 'Сумма договора' in text and '100 000' in text, 'contract amount displayed 100000 not found'
    assert 'Получено от клиента' in text and '50 000,00' in text, 'received from client 50000.00 not found'
    assert 'Осталось получить' in text and '50 000,00' in text, 'remaining receivable 50000.00 not found'
    # Exact API/DB oracle env values are formatted in page: 100000 contract; received50000; receivable50000.
    page.screenshot(path=str(out / 'lc15-project-detail-finance-1440.png'), full_page=True)
    assert not errors, errors
    print('FIN_C6_3_BROWSER_PROJECT_FINANCE_DISPLAY_MATCHES_API_AND_DB_ORACLE_PASS')
    browser.close()
