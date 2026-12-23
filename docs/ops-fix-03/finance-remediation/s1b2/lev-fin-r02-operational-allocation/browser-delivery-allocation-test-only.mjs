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
await send('Page.navigate', { url: 'http://127.0.0.1:3123/procurement/deliveries' }); await sleep(1800)
let text = ''; for (let i = 0; i < 30; i++) { text = await ev('document.body.innerText'); if (text.includes('Новая поставка')) break; await sleep(500) }
console.log('PAGE', JSON.stringify({ hasButton: text.includes('Новая поставка'), length: text.length }))
console.log('OPEN_DIALOG', await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('Новая поставка'));if(!b)return 'missing';b.click();return 'clicked';})()`)); await sleep(1000)
text = await ev('document.body.innerText'); console.log('DIALOG', JSON.stringify({ modalTitle: text.includes('Создайте поставку из счёта'), invoiceLabel: text.includes('Счёт') }))
const invTrig = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('Выберите счёт'));if(!b)return JSON.stringify({ok:false,buttons:[...document.querySelectorAll('button')].map(b=>b.innerText).filter(Boolean).slice(-15)});b.click();return JSON.stringify({ok:true});})()`); console.log('OPEN_INVOICE', invTrig); await sleep(700)
console.log('INVOICE_OPTIONS', JSON.stringify(await ev(`[...document.querySelectorAll('[role="option"]')].map(e=>e.innerText)`)))
const invPick = await ev(`(()=>{const o=[...document.querySelectorAll('[role="option"]')].find(e=>e.innerText.includes('SMOKE-INV-1'));if(!o)return false;o.click();return true;})()`); console.log('PICK_INVOICE', invPick)
for (let i = 0; i < 30; i++) { text = await ev('document.body.innerText'); if (text.includes('Распределение затрат на доставку')) break; await sleep(500) }
console.log('ALLOCATION_UI', JSON.stringify({ label: text.includes('Распределение затрат на доставку'), autoDefault: text.includes('Автоматически (только при одном распределении)') }))
const alTrig = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('Автоматически (только при одном распределении)'));if(!b)return JSON.stringify({ok:false});b.click();return JSON.stringify({ok:true});})()`); console.log('OPEN_ALLOCATION', alTrig); await sleep(700)
console.log('ALLOCATION_OPTIONS', JSON.stringify(await ev(`[...document.querySelectorAll('[role="option"]')].map(e=>e.innerText)`)))
const alPick = await ev(`(()=>{const o=[...document.querySelectorAll('[role="option"]')].find(e=>e.innerText.includes('Второй этап'));if(!o)return false;o.click();return true;})()`); console.log('PICK_SECOND_ETAP', alPick); await sleep(700)
console.log('TRIGGER_SHOWS_SELECTED', await ev(`document.body.innerText.includes('Второй этап')`))
await ev(`(()=>{const inp=document.getElementById('cost');if(!inp)return false;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(inp,'1000');inp.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`); await sleep(500)
console.log('SUBMIT', await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('Создать поставку'));if(!b)return JSON.stringify({ok:false});const d=b.disabled;b.click();return JSON.stringify({ok:true,disabled:d});})()`)); await sleep(2500)
const api = await ev(`(async()=>{const r=await fetch('/api/deliveries?projectId=smoke-fin-project');return await r.text()})()`); let parsed = null; try { parsed = JSON.parse(api) } catch {}
const rows = parsed?.data ?? []; const row = rows.find(x => x.cost && Number(x.cost) === 1000)
text = await ev('document.body.innerText'); const out = { dialogClosed: !text.includes('Создайте поставку из счёта'), dialogError: text.includes('Не удалось создать поставку'), deliveryCount: rows.length, created: row ? { id: row.id, cost: row.cost, costAllocationId: row.costAllocationId, status: row.status, supplierId: row.supplierId } : null, exceptions }
console.log('RESULT', JSON.stringify(out, null, 2)); fs.writeFileSync('D:/CLAUDE/Project/.crm-monitor/fin-delivery-select-result.json', JSON.stringify(out, null, 2)); ws.close()
