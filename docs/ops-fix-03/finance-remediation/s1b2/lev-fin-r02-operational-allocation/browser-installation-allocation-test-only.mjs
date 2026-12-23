import fs from 'node:fs'
const page = (await (await fetch('http://127.0.0.1:9555/json')).json()).find(x => x.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl); let seq = 0; const pending = new Map(); const exceptions = []
ws.addEventListener('message', e => { const m = JSON.parse(String(e.data)); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params?.exceptionDetails?.text || 'exception') })
await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j) })
const send = (method, params = {}) => new Promise(res => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })) })
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function ev(expression) { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 800)); return r.result?.result?.value }
await send('Page.enable'); await send('Runtime.enable'); await send('Page.navigate', { url: 'http://127.0.0.1:3123/login' }); await sleep(2500)
console.log('LOGIN', await ev(`(async()=>{const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@local',password:'admin123'}),credentials:'include'});return r.status})()`))
await send('Page.navigate', { url: 'http://127.0.0.1:3123/projects/smoke-fin-project' }); await sleep(1500)
let text = ''; for (let i = 0; i < 30; i++) { text = await ev('document.body.innerText'); if (text.includes('Добавить заход') && text.includes('Признание выручки по актам')) break; await sleep(500) }
console.log('OPEN', await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('Добавить заход'));if(!b)return 'missing';b.click();return 'clicked';})()`))
for (let i = 0; i < 30; i++) { text = await ev('document.body.innerText'); if (text.includes('Распределение затрат на монтаж')) break; await sleep(500) }
const first = { modal: text.includes('Новый заход на монтаж'), selectorLabel: text.includes('Распределение затрат на монтаж'), autoDefault: text.includes('Автоматически (только при одном распределении)') }
console.log('MODAL', JSON.stringify(first))
const trig = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('Автоматически (только при одном распределении)'));if(!b)return JSON.stringify({ok:false});b.click();return JSON.stringify({ok:true});})()`)
console.log('OPEN_SELECT', trig); await sleep(800)
const options = await ev(`[...document.querySelectorAll('[role="option"]')].map(e=>e.innerText)`)
console.log('OPTIONS', JSON.stringify(options))
const pick = await ev(`(()=>{const o=[...document.querySelectorAll('[role="option"]')].find(e=>e.innerText.includes('Первый этап'));if(!o)return false;o.click();return true;})()`)
console.log('PICK_FIRST_ETAP', pick); await sleep(800)
const shown = await ev(`document.body.innerText.includes('Первый этап')`); console.log('TRIGGER_SHOWS_SELECTED', shown)
await ev(`(()=>{const inp=document.getElementById('cost');if(!inp)return false;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(inp,'1000');inp.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`)
await sleep(500);
const submit = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Создать'&&b.type==='submit');if(!b)return JSON.stringify({ok:false});const d=b.disabled;b.click();return JSON.stringify({ok:true,disabled:d});})()`); console.log('SUBMIT', submit)
await sleep(2500)
const api = await ev(`(async()=>{const r=await fetch('/api/projects/smoke-fin-project/installations');return await r.text()})()`)
let parsed = null; try { parsed = JSON.parse(api) } catch {}
const rows = parsed?.data ?? []
const row = rows.find(x => x.cost && Number(x.cost) === 1000)
const out = { dialogClosed: !(await ev('document.body.innerText')).includes('Новый заход на монтаж'), apiStatusOk: !!parsed, installationCount: rows.length, created: row ? { id: row.id, cost: row.cost, costAllocationId: row.costAllocationId, status: row.status } : null, exceptions }
console.log('RESULT', JSON.stringify(out, null, 2)); fs.writeFileSync('D:/CLAUDE/Project/.crm-monitor/fin-alloc-select-result.json', JSON.stringify({ first, shown, out }, null, 2)); ws.close()
