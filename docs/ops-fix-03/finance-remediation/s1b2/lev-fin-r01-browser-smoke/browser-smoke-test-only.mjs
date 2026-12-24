// Real headless Chrome smoke through CDP (no Playwright dependency).
import fs from 'node:fs'
const list = await (await fetch('http://127.0.0.1:9555/json')).json()
const page = list.find(x => x.type === 'page')
if (!page) throw new Error('no chrome page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
const exceptions = []
ws.addEventListener('message', ev => {
  const m = JSON.parse(String(ev.data))
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params?.exceptionDetails?.text || 'exception')
})
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
function send(method, params = {}) { return new Promise(resolve => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) }) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500))
  return r.result?.result?.value
}
await send('Page.enable'); await send('Runtime.enable')
await send('Page.navigate', { url: 'http://127.0.0.1:3123/login' }); await sleep(2500)
const login = await evalJs(`(async()=>{const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@local',password:'admin123'}),credentials:'include'});return JSON.stringify({status:r.status,body:await r.json()})})()`)
console.log('LOGIN', login)
await send('Page.navigate', { url: 'http://127.0.0.1:3123/projects/smoke-fin-project' }); await sleep(1500)
let loadedText = ''
for (let i = 0; i < 25; i++) {
  loadedText = await evalJs('document.body.innerText || ""')
  if (loadedText.includes('Признание выручки по актам') && loadedText.includes('Обязательства по договору')) break
  await sleep(500)
}
const checks = {
  url: await evalJs('location.href'),
  title: await evalJs('document.title'),
  hasFinanceCard: loadedText.includes('Признание выручки по актам'),
  hasObligations: loadedText.includes('Обязательства по договору'),
  hasObligationCode: loadedText.includes('SMOKE-OB-1'),
  hasAllocationNumbers: loadedText.includes('Акт №1') || loadedText.includes('№1 · draft'),
  hasRevenueSummary: loadedText.includes('Признанная выручка') && loadedText.includes('Валовая прибыль'),
  hasCostSection: loadedText.includes('Себестоимость и WIP'),
  hasErrors: loadedText.includes('Не удалось загрузить финансовые данные'),
  textLength: loadedText.length,
  textSample: loadedText.slice(0, 1200),
}
console.log('CHECKS', JSON.stringify(checks, null, 2))
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
fs.writeFileSync('D:/CLAUDE/Project/.crm-monitor/fin-smoke-browser.png', Buffer.from(shot.result.data, 'base64'))
console.log('EXCEPTIONS', JSON.stringify(exceptions))
ws.close()
