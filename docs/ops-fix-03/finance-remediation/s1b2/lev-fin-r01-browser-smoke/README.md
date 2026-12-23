# FIN-R01 real headless Chrome render smoke

Exact built runtime tested: `3710b5f9` (app code; current HEAD201cf457 differs only tests), against fresh disposable DB all84 + seed admin + smoke fixture (contract100000 RUB, two draft acts, obligation10,000,000 kopecks, allocations4,000,000+6,000,000).

Launched isolated headless Chrome (new profile, remote debugging localhost:9555), navigated to local built Next server port3123, authenticated via real POST `/api/auth/login` admin@local inside browser, navigated to `/projects/smoke-fin-project`, waited for finance card.

Checks from live DOM: page URL/title, finance card heading present, obligations heading + SMOKE-OB-1 present, act allocation rows present, summary labels recognized revenue/gross profit present, cost section present, no «Не удалось загрузить финансовые данные» error, zero runtime exceptions. Screenshot `project-finance-card.png` captured by Page.captureScreenshot (1414×5429 full page downscaled in message).

Result: rendered production build UI correctly with real DB/auth session; no JS exceptions. Limits: this smoke verifies render/login/data visibility, not interactive button clicks (adding cost, signing, reversal via UI clicks not automated); HTTP flow already tested11/11 separately. Server stopped, Chrome process tree killed, disposable DB and role dropped. No runtime code changes in this round.

## Interactive browser action follow-up
- Fresh DB seed/fixture, built runtime3710, headless Chrome logged in admin, project page loaded. Set cost source input to ui-smoke-cost-001 and amount1000 RUB using native input setter+input events, then clicked visible button 'Добавить затрату'. Result DOM shows row OTHER_APPROVED · OTHER_APPROVED / ui-smoke-cost-001 · 1 000,00 ₽ with WIP: 1 000,00 ₽ and reversal button; no load/operation error, zero Runtime exceptions. Screenshot after-ui-cost-create.png and log interactive-browser-smoke.log. This verifies interactive UI create-cost path end-to-end; other buttons (obligation create, allocation create, revenue/cost reversal, signing in UI) still not clicked via browser automation. Server/headless stopped; DB/role cleaned.
