import fs from 'node:fs'
const list = await (await fetch('http://127.0.0.1:9555/json')).json()
const page = list.find(x => x.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let seq = 0; const pending = new Map(); const exceptions = []
ws.addEventListener('message', ev => { const m = JSON.parse(String(ev.data)); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params?.exceptionDetails?.text || 'exception') })
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
const send = (method, params = {}) => new Promise(resolve => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function ev(expression) { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 700)); return r.result?.result?.value }
await send('Page.enable'); await send('Runtime.enable')
await send('Page.navigate', { url: 'http://127.0.0.1:3123/login' }); await sleep(2500)
console.log('LOGIN', await ev(`(async()=>{const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@local',password:'admin123'}),credentials:'include'});return r.status})()`))
await send('Page.navigate', { url: 'http://127.0.0.1:3123/projects/smoke-fin-project' }); await sleep(1500)
for (let i = 0; i < 25; i++) { if ((await ev('document.body.innerText')).includes('Себестоимость и WIP')) break; await sleep(500) }
const fill = await ev(`(()=>{const sec=[...document.querySelectorAll('section')].find(s=>s.innerText.includes('Себестоимость и WIP'));if(!sec)return JSON.stringify({ok:false,why:'no section'});const inputs=[...sec.querySelectorAll('input')];const source=inputs.find(i=>i.placeholder==='ID источника');const amount=inputs.find(i=>i.placeholder==='Сумма, ₽');if(!source||!amount)return JSON.stringify({ok:false,count:inputs.length,ph:inputs.map(i=>i.placeholder)});const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(source,'ui-smoke-cost-001');source.dispatchEvent(new Event('input',{bubbles:true}));setter.call(amount,'1000');amount.dispatchEvent(new Event('input',{bubbles:true}));return JSON.stringify({ok:true,source:source.value,amount:amount.value});})()`)
console.log('FILL', fill)
await sleep(700)
const clicked = await ev(`(()=>{const sec=[...document.querySelectorAll('section')].find(s=>s.innerText.includes('Себестоимость и WIP'));const b=[...sec.querySelectorAll('button')].find(b=>b.innerText.includes('Добавить затрату'));if(!b)return JSON.stringify({ok:false,disabled:null});const disabled=b.disabled;b.click();return JSON.stringify({ok:true,disabled});})()`)
console.log('CLICK', clicked)
let text = ''
for (let i = 0; i < 30; i++) { text = await ev('document.body.innerText'); if (text.includes('ui-smoke-cost-001')) break; await sleep(500) }
const checks = {
  costRowVisible: text.includes('ui-smoke-cost-001'),
  amountVisible: text.includes('1 000,00') && text.includes('₽'),
  wipSummary: text.includes('WIP / маржа'),
  noLoadError: !text.includes('Не удалось загрузить финансовые данные'),
  errorText: text.includes('Не удалось выполнить финансовую операцию') ? 'operation error shown' : '',
  exceptions,
  costSection: text.slice(text.indexOf('Себестоимость и WIP'), text.indexOf('Бонус дизайнеру')),
}
console.log('CHECKS', JSON.stringify(checks, null, 2))
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
fs.writeFileSync('D:/CLAUDE/Project/.crm-monitor/fin-interact-browser.png', Buffer.from(shot.result.data, 'base64'))
ws.close()
