import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {runMultiSupplier} from './crm-uat-multi.mjs'
import {runLoad} from './crm-uat-load.mjs'
import {runUX} from './crm-uat-ux.mjs'
import {waitForSelectValue} from './crm-uat-wait.mjs'

const origin='http://127.0.0.1:3038'
assert.equal(process.env.GITHUB_ACTIONS,'true','isolated CI only')
assert.equal(process.env.GITHUB_REF,'refs/heads/feature/crm-engineering')
assert.ok(process.env.RUNNER_TEMP && process.env.CRM_BOOTSTRAP_ADMIN_PASSWORD)
const out=path.join(process.env.RUNNER_TEMP,'uat-report')
await fs.mkdir(out,{recursive:true})
const report={sha:process.env.GITHUB_SHA,scope:'321 accepted order checks + six UAT-04 negative evidence cases',results:[],observations:[]}
const browser=await chromium.launch()
const contexts=[]
const roles={
 admin:['crm','projects','tasks','org','procurement','finance','accounting','analytics','settings'],
 director:['crm','projects','tasks','org','procurement','finance','accounting','analytics','settings'],
 manager_designer:['crm','projects','tasks','org','procurement','finance','analytics'],
 technologist:['projects','tasks','org','procurement','analytics'],
 supply:['projects','tasks','org','procurement','finance','analytics'],
 installer:['projects','tasks','org','analytics'],
 accountant:['finance','accounting','analytics','procurement','tasks','org'],
 storekeeper:['procurement','tasks','org']
}
const home={crm:'/deals',projects:'/projects',tasks:'/tasks',org:'/org/board',procurement:'/procurement',finance:'/finance',accounting:'/accounting',analytics:'/analytics',settings:'/settings/general'}
const sections={crm:'/deals',projects:'/projects',tasks:'/tasks',org:'/org/board',procurement:'/procurement/warehouse',finance:'/finance/transactions',accounting:'/accounting/periods',analytics:'/analytics',settings:'/settings/general'}
const pages=['/deals','/crm/contacts','/projects','/contracts','/finance','/finance/transactions','/finance/categories','/finance/debts','/finance/payments','/finance/statements','/accounting','/accounting/pnl','/accounting/cashflow','/accounting/plan-fact','/accounting/articles','/accounting/periods','/analytics','/analytics/funnel','/analytics/margin','/analytics/procurement','/analytics/team','/procurement','/procurement/warehouse','/procurement/approvals','/procurement/counterparties','/procurement/deliveries','/procurement/invoices','/procurement/purchase-requests','/tasks','/tasks/all','/tasks/overdue','/org/board','/org/structure','/org/templates','/settings','/settings/general','/settings/users']
const pathname=p=>new URL(p.url()).pathname
const save=()=>fs.writeFile(path.join(out,'results.json'),JSON.stringify(report,null,2))
const safeName=s=>s.replace(/[^a-zA-Z0-9_-]/g,'-')

function makeBomWorkbook(file,rows){
 // Real OOXML workbook; synthetic input file uploaded through the browser,
 // never a direct API write. Use runner's Python stdlib only.
 const py=`
import sys,json,zipfile,xml.sax.saxutils as x
rows=json.loads(sys.argv[2])
def cell(v,col,row):
    ref=chr(65+col)+str(row)
    if isinstance(v,(int,float)): return '<c r="'+ref+'"><v>'+str(v)+'</v></c>'
    return '<c r="'+ref+'" t="inlineStr"><is><t>'+x.escape(str(v))+'</t></is></c>'
sheet='<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'+''.join('<row r="'+str(i)+'">'+''.join(cell(v,j,i) for j,v in enumerate(r))+'</row>' for i,r in enumerate(rows,1))+'</sheetData></worksheet>'
files={
'[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
'_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="BOM" sheetId="1" r:id="rId1"/></sheets></workbook>',
'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
'xl/worksheets/sheet1.xml':sheet}
with zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED) as z:
    for name,value in files.items(): z.writestr(name,value)
`
 execFileSync('python3',['-c',py,file,JSON.stringify(rows)])
}

// Read-only diagnostics: attach before login, so requests already in flight
// when visit() begins are not lost. Never store headers, query values or bodies.
const navigationTraces=new WeakMap()
function attachNavigationTrace(page){
 const pending=new Map(),events=[]
 let seq=0
 const append=(kind,row,extra={})=>{
  events.push({kind,at:Date.now(),...row,...extra})
  if(events.length>400)events.shift()
 }
 page.on('request',req=>{
  const u=new URL(req.url())
  if(u.origin!==origin)return
  const headers=req.headers()
  const row={seq:++seq,path:u.pathname,method:req.method(),type:req.resourceType(),
   navigation:req.isNavigationRequest(),rsc:u.searchParams.has('_rsc'),
   prefetch:headers['next-router-prefetch']==='1'||headers.purpose==='prefetch'||headers['sec-purpose']==='prefetch',
   startedAt:Date.now()}
  pending.set(req,row);append('request',row)
 })
 page.on('response',res=>{
  const row=pending.get(res.request())
  if(row){row.status=res.status();row.responseAt=Date.now();append('response',row)}
 })
 const finish=(req,kind)=>{
  const row=pending.get(req)
  if(!row)return
  pending.delete(req)
  append(kind,row,{elapsedMs:Date.now()-row.startedAt,...(kind==='failed'?{failure:req.failure()?.errorText??'unknown'}:{})})
 }
 page.on('requestfinished',req=>finish(req,'finished'))
 page.on('requestfailed',req=>finish(req,'failed'))
 navigationTraces.set(page,{pending,events})
}
function navigationDiagnostic(page,url,role,startedAt,phase,error,problems){
 const t=navigationTraces.get(page),now=Date.now()
 const diagnostic={role,route:url,actualPath:pathname(page),phase,elapsedMs:now-startedAt,error,
  problems:[...problems],
  pending:[...(t?.pending.values()??[])].map(row=>({...row,ageMs:now-row.startedAt})),
  events:(t?.events??[]).filter(row=>row.at>=startedAt-1000)}
 ;(report.navigationDiagnostics??=[]).push(diagnostic)
 console.log('navigation-diagnostic '+JSON.stringify({role,route:url,phase,elapsedMs:diagnostic.elapsedMs,error,
  pending:diagnostic.pending.map(({path,type,status,ageMs})=>({path,type,status,ageMs})),
  events:diagnostic.events.length}))
}
// A successful deals load is a rendered kanban plus exactly one completed
// pipeline list, pipeline detail and deals GET. Keep the existing networkidle
// gate as well; neither a rendered page nor cancellation excuses a hung fetch.
const dealsLoadPath=p=>p==='/api/deals'||p==='/api/pipelines'||p.startsWith('/api/pipelines/')
async function assertDealsReady(page,role,startedAt,source){
 await page.locator('main').getByRole('heading',{name:'Сделки',exact:true}).waitFor({state:'visible',timeout:12000})
 await page.getByTestId('kanban-scroll').waitFor({state:'visible',timeout:12000})
 assert.ok(await page.getByTestId('kanban-scroll').locator(':scope > *').count(),'empty sales pipeline')
 await page.getByRole('button',{name:'Создать сделку',exact:true}).waitFor({state:'visible',timeout:12000})
 await page.waitForLoadState('networkidle',{timeout:12000})
 const trace=navigationTraces.get(page)
 assert.ok(trace)
 const events=trace.events.filter(e=>e.startedAt>=startedAt&&e.method==='GET'&&dealsLoadPath(e.path))
 const requests=events.filter(e=>e.kind==='request')
 const groups=[
  ['/api/pipelines',e=>e.path==='/api/pipelines'],
  ['pipeline-detail',e=>e.path.startsWith('/api/pipelines/')],
  ['/api/deals',e=>e.path==='/api/deals']
 ]
 const counts=groups.map(([name,match])=>({name,started:requests.filter(match).length,completed:events.filter(e=>e.kind==='finished'&&e.status===200&&match(e)).length}))
 const pending=[...trace.pending.values()].filter(e=>e.method==='GET'&&dealsLoadPath(e.path)).map(e=>({path:e.path,ageMs:Date.now()-e.startedAt}))
 ;(report.dealsReadiness??=[]).push({role,source,counts,pending})
 for(const count of counts){assert.equal(count.started,1,source+' duplicate/missing '+count.name);assert.equal(count.completed,1,source+' incomplete '+count.name)}
 assert.deepEqual(pending,[],source+' stale deals load still pending')
}
async function check(id,p,fn){
 const started=Date.now()
 try{
  await fn()
  report.results.push({id,status:'pass',ms:Date.now()-started})
 }catch(e){
  report.results.push({id,status:'fail',error:String(e).slice(0,1200),ms:Date.now()-started})
  if(p)await p.screenshot({path:path.join(out,safeName(id)+'-failure.png'),animations:'disabled',timeout:5000}).catch(()=>{})
 }
 await save()
 console.log(id+' '+report.results.at(-1).status)
}
async function contextFor(role,credential,landing){
 const context=await browser.newContext({viewport:{width:1440,height:900},locale:'ru-RU',serviceWorkers:'block'})
 contexts.push(context)
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
 const page=await context.newPage()
 attachNavigationTrace(page)
 await page.goto(origin+'/login?next='+encodeURIComponent(landing))
 await page.getByLabel('Электронная почта',{exact:true}).fill(credential.email)
 await page.getByLabel('Пароль',{exact:true}).fill(credential.password)
 const loginStartedAt=Date.now()
 const [login]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/auth/login'&&r.request().method()==='POST'),page.getByRole('button',{name:'Войти',exact:true}).click()])
 assert.equal(login.status(),200)
 await page.waitForURL(u=>u.pathname===landing)
 const me=await context.request.get(origin+'/api/auth/me')
 assert.equal(me.status(),200)
 const j=await me.json()
 assert.ok((j.data??j).user.roleCodes.includes(role))
 if(landing==='/deals')await assertDealsReady(page,role,loginStartedAt,'login')
 return {context,page,user:(j.data??j).user}
}
async function visit(page,url,allowed,role){
 const problems=[]
 const startedAt=Date.now()
 let phase='goto',failure=null
 const restrictedRequest=req=>{
  const u=new URL(req.url())
  if(u.origin!==origin)return
  const allowed=roles[role]??[]
  const leadership=role==='admin'||role==='director'
  const permitted={
   '/api/finance/summary':allowed.includes('finance'),
   '/api/analytics/funnel':allowed.includes('analytics')&&allowed.includes('crm'),
   '/api/analytics/margin':allowed.includes('analytics')&&allowed.includes('finance'),
   '/api/analytics/team-performance':leadership,
   '/api/analytics/procurement-metrics':leadership||role==='supply'
  }
  if(Object.hasOwn(permitted,u.pathname)&&!permitted[u.pathname]){
   (report.restrictedBackgroundRequests??=[]).push({role,route:url,path:u.pathname})
  }
 }
 page.on('request',restrictedRequest)
 const observe=e=>problems.push('pageerror: '+String(e).slice(0,300))
 const response=r=>{const u=new URL(r.url());if(u.origin!==origin||!u.pathname.startsWith('/api/'))return;if(r.status()>=500||r.status()===401||(role==='admin'&&r.status()>=400))problems.push(u.pathname+' '+r.status());else if(r.status()>=400)report.observations.push({role,route:url,path:u.pathname,status:r.status(),at:new Date().toISOString()})}
 page.on('pageerror',observe);page.on('response',response)
 try{
  const res=await page.goto(origin+url,{waitUntil:'domcontentloaded',timeout:30000})
  assert.ok(res?.ok(),'navigation HTTP '+res?.status())
  const target=url==='/settings'?'/settings/general':url
  phase='expected-url'
  if(allowed){await page.waitForURL(u=>u.pathname===target)}
  else{await page.waitForURL(u=>u.pathname===home[roles[role][0]],{timeout:10000});assert.notEqual(pathname(page),url,'forbidden section did not redirect');assert.notEqual(pathname(page),'/login','authenticated session unexpectedly lost')}
  phase='main-visible'
  await page.locator('main').waitFor({state:'visible'})
  phase='networkidle'
  await page.waitForLoadState('networkidle',{timeout:12000})
  if(pathname(page)==='/deals'){
   phase='deals-readiness-and-request-count'
   await assertDealsReady(page,role,startedAt,'visit '+url)
  }
  phase='error-and-layout-assertions'
  assert.deepEqual(problems,[])
  const layout=await page.evaluate(()=>({width:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}))
  assert.ok(layout.width<=layout.client+1,'document horizontal overflow '+JSON.stringify(layout))
  phase='passed'
 }catch(error){failure=String(error).slice(0,1200);throw error}
 finally{
  if(failure||role==='director'&&url==='/deals')navigationDiagnostic(page,url,role,startedAt,phase,failure,problems)
  page.off('pageerror',observe);page.off('response',response);page.off('request',restrictedRequest)
 }
}
const stamp=randomUUID().slice(0,8)
const surname='Клиент-'+[...stamp].map(c=>'абвгдежзиклмнопр'[parseInt(c,16)]).join('')
const actors=new Map()
let admin,manager,foreign,contact,deal
try{
 await check('anonymous-protected-page',null,async()=>{
  const c=await browser.newContext();contexts.push(c);const p=await c.newPage()
  await p.goto(origin+'/deals');assert.equal(pathname(p),'/login')
  assert.equal((await c.request.get(origin+'/api/deals')).status(),401)
 })
 await check('admin-ui-login',null,async()=>{admin=await contextFor('admin',{email:process.env.CRM_BOOTSTRAP_ADMIN_EMAIL,password:process.env.CRM_BOOTSTRAP_ADMIN_PASSWORD},'/deals')})
 if(!admin)throw Error('Admin login prerequisite failed')
 for(const route of pages)await check('admin-page-'+route,admin.page,()=>visit(admin.page,route,true,'admin'))
 await admin.page.screenshot({path:path.join(out,'admin-last-page.png'),animations:'disabled'})
 async function createUser(role,suffix=role){
  const credential={email:'uat-'+suffix+'-'+stamp+'@example.invalid',password:randomUUID()}
  const response=await admin.context.request.post(origin+'/api/users',{data:{...credential,name:'UAT '+suffix,roleCodes:[role]}})
  assert.equal(response.status(),201)
  return credential
 }
 for(const [role,allowed] of Object.entries(roles)){
  if(role==='admin')continue
  let actor
  await check(role+'-ui-login',null,async()=>{actor=await contextFor(role,await createUser(role),sections[allowed[0]])})
  if(!actor)continue
  actors.set(role,actor)
  if(role==='manager_designer')manager=actor
  for(const [section,route] of Object.entries(sections))await check(role+'-section-'+section,actor.page,()=>visit(actor.page,route,allowed.includes(section),role))
 }
 if(!manager)throw Error('Manager login prerequisite failed')
 await check('manager-create-contact-ui',manager.page,async()=>{
  const p=manager.page
  await visit(p,'/crm/contacts',true,'manager_designer')
  await p.getByRole('button',{name:'Создать контакт',exact:true}).click()
  const modal=p.getByRole('dialog')
  await modal.getByPlaceholder('Иван',{exact:true}).fill('УАТ')
  await modal.getByPlaceholder('Иванов',{exact:true}).fill('Клиент-123')
  await modal.getByPlaceholder('+7 999 123-45-67',{exact:true}).fill('+79990001234')
  await modal.getByPlaceholder('ivan@example.com',{exact:true}).fill('client-'+stamp+'@example.invalid')
  // Invalid surname must be rejected; then use a valid letters-only fixture.
  await modal.locator('button[type=submit]').click()
  await modal.getByText('Фамилия должна содержать только буквы, пробелы и дефисы.',{exact:true}).waitFor({timeout:5000})
  await modal.getByPlaceholder('Иванов',{exact:true}).fill(surname)
  const [res]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname==='/api/contacts'&&r.request().method()==='POST'),modal.locator('button[type=submit]').click()])
  assert.equal(res.status(),201)
  contact=(await res.json()).data
  assert.ok(contact.id)
  await modal.waitFor({state:'hidden'})
  await p.getByRole('link',{name:surname+' УАТ',exact:true}).waitFor()
  await p.screenshot({path:path.join(out,'manager-contact.png'),animations:'disabled'})
 })
 await check('manager-create-deal-ui',manager.page,async()=>{
  const p=manager.page
  await visit(p,'/deals',true,'manager_designer')
  await p.getByRole('button',{name:'Создать сделку',exact:true}).click()
  const modal=p.getByRole('dialog',{name:'Новая сделка'})
  const title='УАТ Кухня '+stamp
  await modal.locator('#title').fill(title)
  await modal.locator('#amount').fill('446200')
  const [res]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname==='/api/deals'&&r.request().method()==='POST'),modal.getByRole('button',{name:'Создать',exact:true}).click()])
  assert.equal(res.status(),201)
  deal=(await res.json()).data
  assert.equal(deal.title,title);assert.equal(Number(deal.amount),446200)
  await modal.waitFor({state:'hidden'})
  await p.getByPlaceholder('Поиск по сделке…').fill(title)
  await p.getByText(title,{exact:true}).first().waitFor()
  await p.screenshot({path:path.join(out,'manager-deal.png'),animations:'disabled'})
 })
 await check('foreign-manager-ui-login',null,async()=>{foreign=await contextFor('manager_designer',await createUser('manager_designer','foreign'),'/deals')})
 await check('foreign-manager-contact-scope',foreign?.page,async()=>{
  assert.ok(foreign&&contact,'contact fixture prerequisite missing')
  assert.equal((await manager.context.request.get(origin+'/api/contacts/'+contact.id)).status(),200)
  const denied=await foreign.context.request.get(origin+'/api/contacts/'+contact.id)
  const missing=await foreign.context.request.get(origin+'/api/contacts/'+randomUUID())
  assert.equal(denied.status(),404)
  assert.equal(missing.status(),404)
  const deniedBody=await denied.json()
  assert.deepEqual(deniedBody,await missing.json())
  assert.equal(Object.hasOwn(deniedBody,'data'),false)
  const query='/api/contacts?search='+encodeURIComponent('client-'+stamp+'@example.invalid')
  for(const [actor,expected] of [[manager,true],[foreign,false]]){
   const response=await actor.context.request.get(origin+query)
   assert.equal(response.status(),200)
   assert.equal((await response.json()).data.some(x=>x.id===contact.id),expected)
  }
 })
 await check('foreign-manager-deal-scope',foreign?.page,async()=>{
  assert.ok(foreign&&deal,'deal fixture prerequisite missing')
  assert.equal((await manager.context.request.get(origin+'/api/deals/'+deal.id)).status(),200)
  const denied=await foreign.context.request.get(origin+'/api/deals/'+deal.id)
  const missing=await foreign.context.request.get(origin+'/api/deals/'+randomUUID())
  assert.equal(denied.status(),404)
  assert.equal(missing.status(),404)
  const deniedBody=await denied.json()
  assert.deepEqual(deniedBody,await missing.json())
  assert.equal(Object.hasOwn(deniedBody,'data'),false)
  for(const [actor,expected] of [[manager,true],[foreign,false]]){
   const response=await actor.context.request.get(origin+'/api/deals?pageSize=100')
   assert.equal(response.status(),200)
   assert.equal((await response.json()).data.some(x=>x.id===deal.id),expected)
  }
  await visit(foreign.page,'/deals',true,'manager_designer')
  await foreign.page.getByPlaceholder('Поиск по сделке…').fill(deal.title)
  assert.equal(await foreign.page.getByText(deal.title,{exact:true}).count(),0)
 })
 for(const [resource,record,method,body,field] of [
  ['contacts',contact,'PUT',{firstName:'Подмена'},'firstName'],
  ['contacts',contact,'DELETE',undefined,'firstName'],
  ['deals',deal,'PATCH',{title:'Подмена'},'title'],
  ['deals',deal,'DELETE',undefined,'title']
 ]){
  await check('foreign-manager-'+resource+'-'+method.toLowerCase(),foreign?.page,async()=>{
   assert.ok(foreign&&manager&&record,'fixture prerequisite missing')
   const url=origin+'/api/'+resource+'/'+record.id
   const read=async()=>{const r=await manager.context.request.get(url);assert.equal(r.status(),200);return (await r.json()).data}
   const before=await read()
   const denied=await foreign.context.request.fetch(url,{method,...(body===undefined?{}:{data:body})})
   assert.equal(denied.status(),403)
   assert.equal(Object.hasOwn(await denied.json(),'data'),false)
   const after=await read()
   assert.equal(after.id,before.id)
   assert.equal(after[field],before[field])
   assert.equal(after.updatedAt,before.updatedAt)
   assert.equal(after.deletedAt,before.deletedAt)
  })
 }
 await check('installer-analytics-unavailable-not-zero',actors.get('installer')?.page,async()=>{
  const actor=actors.get('installer');assert.ok(actor)
  await visit(actor.page,'/analytics',true,'installer')
  for(const name of ['Баланс','Доходы','Расходы']){
   const card=actor.page.locator('.signature-executive-metric').filter({has:actor.page.getByText(name,{exact:true})})
   await card.getByText('Нет доступа',{exact:true}).waitFor({state:'visible'})
  }
  for(const route of ['/analytics/funnel','/analytics/margin','/analytics/team','/analytics/procurement']){
   assert.equal(await actor.page.locator('a[href="'+route+'"]').count(),0,route)
  }
  await actor.page.locator('aside[data-slot="sidebar"] a[href="/projects"]').waitFor({state:'visible'})
  assert.equal(await actor.page.locator('aside[data-slot="sidebar"] a[href="/deals"]').count(),0)
  assert.equal(await actor.page.locator('aside[data-slot="sidebar"] a[href="/finance"]').count(),0)
 })
 await check('storekeeper-procurement-home-accessible',actors.get('storekeeper')?.page,async()=>{
  const actor=actors.get('storekeeper');assert.ok(actor)
  await visit(actor.page,'/procurement',true,'storekeeper')
  await actor.page.getByText('Нет доступа к сводным показателям закупок.',{exact:true}).waitFor({state:'visible'})
  await actor.page.locator('main a[href="/procurement/warehouse"]').first().waitFor({state:'visible'})
  assert.equal(await actor.page.getByText('Не удалось загрузить панель закупок.',{exact:true}).count(),0)
 })
 // UAT-02a: no order writes unless every earlier case passed. All sales writes
 // originate from the real UI. Authenticated API requests are readback only.
 report.uat02a={state:'blocked',reason:'initial UAT-01/03 batch must pass all 120 cases'}
 if(report.results.length===120&&report.results.every(x=>x.status==='pass')){
  report.uat02a={state:'started',fixture:'kitchen',amountKopecks:44620000}
  const p=manager.page
  const title='УАТ Заказ Кухня '+stamp
  const offerTitle='КП Стандарт '+stamp
  let linkedDeal,offer,order
  const read=async(route)=>{
   const response=await manager.context.request.get(origin+route)
   assert.equal(response.status(),200,route)
   return (await response.json()).data
  }
  const receive=async(route,method,action,status)=>{
   const [response]=await Promise.all([
    p.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()===method),
    action()
   ])
   assert.equal(response.status(),status,route+' '+method+' '+await response.text())
   return (await response.json()).data
  }
  await check('uat02a-kitchen-linked-deal-ui',p,async()=>{
   assert.ok(contact?.id)
   await visit(p,'/deals',true,'manager_designer')
   await p.getByRole('button',{name:'Создать сделку',exact:true}).click()
   const modal=p.getByRole('dialog',{name:'Новая сделка'})
   await modal.locator('#title').fill(title)
   await modal.locator('#amount').fill('446200')
   await modal.getByRole('button',{name:'Добавить контакт',exact:true}).click()
   // Same real keyboard opening and exact phone lookup as the accepted multi-order flow.
   // fill() on the nested trigger can toggle the popup closed and reset the query.
   const search=modal.getByPlaceholder('Поиск контакта...', {exact:true})
   const popup=p.locator('[data-slot="entity-search-content"]')
   const phone=String(contact.phone),label='УАТ '+surname
   const picker=report.uat02a.contactPicker={expected:{id:contact.id,phone,label},steps:[]}
   const pickerEvidence=async(step)=>{
    const actual=await p.evaluate(()=>{
     const input=document.querySelector('[data-slot="dialog-content"] [data-slot="entity-search-input"]')
     const popup=document.querySelector('[data-slot="entity-search-content"]')
     return {inputValue:input?.value,activeSlot:document.activeElement?.getAttribute('data-slot'),expanded:input?.getAttribute('aria-expanded'),popup:popup?{text:popup.textContent,inert:!!popup.closest('[inert]'),ariaHidden:!!popup.closest('[aria-hidden="true"]'),pointerEvents:getComputedStyle(popup).pointerEvents}:null}
    })
    const html='uat02a-contact-'+step+'.html',screenshot='uat02a-contact-'+step+'.png'
    await fs.writeFile(path.join(out,html),await p.content())
    await p.screenshot({path:path.join(out,screenshot),animations:'disabled'})
    picker.steps.push({step,actual,html,screenshot})
   }
   try{
    await search.focus()
    await search.press('ArrowDown')
    await popup.waitFor({state:'visible'})
    assert.equal(await search.inputValue(),'')
    await pickerEvidence('opened')
    const [found]=await Promise.all([
     p.waitForResponse(r=>{const u=new URL(r.url());return r.request().method()==='GET'&&u.pathname==='/api/search/entities'&&u.searchParams.get('type')==='contact'&&u.searchParams.get('q')===phone}),
     search.pressSequentially(phone,{delay:30})
    ])
    assert.equal(found.status(),200)
    const matches=(await found.json()).data.filter(x=>x.id===contact.id)
    assert.deepEqual(matches.map(x=>x.label),[label])
    picker.lookup={status:found.status(),matches}
    // The option locator's inner selector must be relative to the option.
    const exactOption=popup.getByRole('option').filter({has:p.getByText(label,{exact:true})})
    await exactOption.waitFor({state:'visible'})
    assert.equal(await exactOption.count(),1)
    assert.equal(await exactOption.evaluate(el=>!!el.closest('[inert],[aria-hidden="true"]')),false,'contact option inaccessible')
    await pickerEvidence('matched')
    await exactOption.click()
    await popup.waitFor({state:'hidden'})
    await modal.getByText(label,{exact:true}).waitFor({state:'visible'})
    await pickerEvidence('selected')
   }catch(error){picker.failure=String(error);await pickerEvidence('failure').catch(()=>{});throw error}
   finally{await save()}
   linkedDeal=await receive('/api/deals','POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
   assert.ok(linkedDeal.id)
   await modal.waitFor({state:'hidden'})
   const stored=await read('/api/deals/'+linkedDeal.id)
   assert.equal(stored.contactId,contact.id)
   assert.equal(stored.managerId,manager.user.id)
   assert.equal(stored.title,title)
   assert.equal(Number(stored.amount),446200)
   await visit(p,'/deals/'+linkedDeal.id,true,'manager_designer')
   await p.getByRole('heading',{name:title,exact:true}).waitFor({state:'visible'})
   await p.screenshot({path:path.join(out,'uat02a-linked-deal.png'),animations:'disabled'})
  })
  await check('uat02a-kitchen-offer-create-ui',p,async()=>{
   assert.ok(linkedDeal?.id,'linked deal prerequisite missing')
   await visit(p,'/deals/'+linkedDeal.id,true,'manager_designer')
   await p.getByRole('button',{name:'Создать КП',exact:true}).click()
   await p.locator('#offer-title').fill(offerTitle)
   await p.locator('#offer-amount').fill('446200')
   const form=p.locator('#offer-title').locator('..').locator('..')
   offer=await receive('/api/deals/'+linkedDeal.id+'/offers','POST',()=>form.getByRole('button',{name:'Создать',exact:true}).click(),201)
   assert.ok(offer.id)
   assert.match(offer.number,/^КП\d{4}-\d{4,}$/)
   assert.equal(offer.version,1)
   assert.equal(offer.status,'draft')
   assert.equal(Number(offer.amount),446200)
   await p.getByRole('link',{name:offer.number,exact:true}).waitFor({state:'visible'})
   const persisted=await read('/api/offers/'+offer.id)
   assert.equal(persisted.title,offerTitle)
   assert.equal(persisted.dealId,linkedDeal.id)
   await p.screenshot({path:path.join(out,'uat02a-offer-draft.png'),animations:'disabled'})
  })
  await check('uat02a-kitchen-offer-status-ui',p,async()=>{
   assert.ok(offer?.id&&linkedDeal?.id,'offer prerequisite missing')
   await visit(p,'/deals/'+linkedDeal.id,true,'manager_designer')
   const row=p.locator('li').filter({has:p.getByRole('link',{name:offer.number,exact:true})})
   for(const status of ['sent','won']){
    const saved=await receive('/api/offers/'+offer.id,'PATCH',()=>row.locator('select').selectOption(status),200)
    assert.equal(saved.status,status)
    await p.waitForLoadState('networkidle',{timeout:12000})
    const persisted=await read('/api/offers/'+offer.id)
    assert.equal(persisted.status,status)
    assert.equal(Number(persisted.amount),446200)
    assert.equal(persisted.version,1)
    assert.equal(persisted.number,offer.number)
   }
   await p.screenshot({path:path.join(out,'uat02a-offer-accepted.png'),animations:'disabled'})
  })
  await check('uat02a-kitchen-order-contract-ui',p,async()=>{
   assert.ok(linkedDeal?.id&&offer?.id,'sale prerequisite missing')
   const chosen=await read('/api/offers/'+offer.id)
   assert.equal(chosen.status,'won')
   await visit(p,'/deals/'+linkedDeal.id,true,'manager_designer')
   order=await receive('/api/deals/'+linkedDeal.id+'/convert-to-project','POST',()=>p.getByRole('button',{name:'Создать проект и договор',exact:true}).click(),201)
   assert.ok(order.project?.id&&order.contract?.id)
   assert.equal(order.project.externalNumber,order.contract.number)
   assert.equal(order.sharedNumber,order.contract.number)
   assert.equal(Number(order.contract.amount),446200)
   await p.waitForURL(u=>u.pathname==='/projects/'+order.project.id)
   await p.getByRole('heading',{name:title,exact:true}).waitFor({state:'visible'})
   const stored=await read('/api/deals/'+linkedDeal.id)
   const contract=await read('/api/contracts/'+order.contract.id)
   const project=await read('/api/projects/'+order.project.id)
   assert.equal(stored.projectId,project.id)
   assert.equal(stored.contractId,contract.id)
   assert.equal(stored.stage.code,'contract')
   assert.equal(project.contractId,contract.id)
   assert.equal(project.contactId,contact.id)
   assert.equal(project.dealId,linkedDeal.id)
   assert.equal(project.externalNumber,contract.number)
   assert.equal(Number(project.contractAmount),446200)
   assert.equal(Number(contract.amount),446200)
   assert.equal(contract.status,'draft')
   await p.screenshot({path:path.join(out,'uat02a-order-created.png'),animations:'disabled'})
   report.uat02a.entities={contactId:contact.id,dealId:linkedDeal.id,offerId:offer.id,projectId:project.id,contractId:contract.id}
  })
  report.uat02a.state=report.results.filter(x=>x.id.startsWith('uat02a-')).every(x=>x.status==='pass')?'passed':'failed'

  report.uat02b={state:'blocked',reason:'UAT-02a and access checks must pass',transitions:[]}
  if(report.uat02a.state==='passed'){
   const projectId=order.project.id,contractId=order.contract.id
   const projectRoute='/api/projects/'+projectId,contractRoute='/api/contracts/'+contractId
   const director=actors.get('director')
   const readAs=async(actor,route)=>{
    const response=await actor.context.request.get(origin+route)
    assert.equal(response.status(),200,route)
    return (await response.json()).data
   }
   const kopecks=value=>{const n=Number(value);assert.ok(Number.isFinite(n));return Math.round(n*100)}
   const evidence=(step,expected,actual)=>{
    report.uat02b.transitions.push({step,at:new Date().toISOString(),entityIds:report.uat02a.entities,expected,actual})
    assert.deepEqual(actual,expected,step)
   }
   await check('uat03-background-policy',null,async()=>{
    assert.deepEqual(report.restrictedBackgroundRequests??[],[])
   })
   report.objectAccess=[]
   for(const role of [...Object.keys(roles),'foreign_manager']){
    const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
    await check('uat03-object-api-'+role,actor?.page,async()=>{
     assert.ok(actor,'role session missing')
     const isLeadership=role==='admin'||role==='director'
     const crmStatus=isLeadership||role==='manager_designer'?200:role==='foreign_manager'?404:403
     const projectStatus=isLeadership||['manager_designer','technologist','supply'].includes(role)?200:['installer','foreign_manager'].includes(role)?404:403
     const paymentStatus=isLeadership||['manager_designer','supply','accountant'].includes(role)?200:403
     const matrix=[
      ['/api/contacts/'+contact.id,crmStatus,contact.id],
      ['/api/deals/'+linkedDeal.id,crmStatus,linkedDeal.id],
      ['/api/offers/'+offer.id,crmStatus,offer.id],
      ['/api/deals/'+linkedDeal.id+'/offers',crmStatus,null],
      [contractRoute,crmStatus,contractId],
      [contractRoute+'/versions',crmStatus,null],
      [projectRoute,projectStatus,projectId],
      [projectRoute+'/payments',paymentStatus,null],
      [projectRoute+'/payments/coverage',paymentStatus,null],
     ]
     const actual=[]
     for(const [route,expected,id] of matrix){
      const response=await actor.context.request.get(origin+route)
      const body=await response.json()
      actual.push({method:'GET',route,expected,actual:response.status(),hasData:Object.hasOwn(body,'data')})
      if(response.status()===200&&id)assert.equal(body.data?.id,id)
      if(expected!==200)assert.equal(Object.hasOwn(body,'data'),false,route)
     }
     report.objectAccess.push({role,checks:actual})
     for(const row of actual)assert.equal(row.actual,row.expected,row.route)
    })
   }
   if(report.results.every(x=>x.status==='pass')){
    report.uat02b.state='started'
    let prepaymentId
    await check('uat02b-kitchen-initial-payment-plan',p,async()=>{
     const stages=await read(projectRoute+'/payments')
     const project=await read(projectRoute)
     const contract=await read(contractRoute)
     const before=await read('/api/transactions?projectId='+projectId)
     const pre=stages.find(x=>x.paymentType==='prepayment')
     const final=stages.find(x=>x.paymentType==='final')
     assert.ok(pre?.id&&final?.id)
     prepaymentId=pre.id
     report.uat02b.paymentIds={prepayment:pre.id,final:final.id}
     evidence('initial-plan',
      {count:2,pre:31234000,final:13386000,received:0,preStatus:'planned',finalStatus:'planned',projectStatus:'lead',contractStatus:'draft',signed:false,due:31234000,ready:false,transactions:0,bonus:4462000},
      {count:stages.length,pre:kopecks(pre.plannedAmount),final:kopecks(final.plannedAmount),received:stages.reduce((n,x)=>n+kopecks(x.receivedAmount),0),preStatus:pre.status,finalStatus:final.status,projectStatus:project.status,contractStatus:contract.status,signed:project.kickoff.signed,due:kopecks(project.kickoff.prepaymentDue),ready:project.kickoff.ready,transactions:before.length,bonus:kopecks(project.DesignerBonus.amount)})
     assert.equal(pre.projectId,projectId);assert.equal(final.projectId,projectId)
     await visit(p,'/projects/'+projectId,true,'manager_designer')
     assert.equal(await p.getByRole('button',{name:'Начать выполнение',exact:true}).count(),0)
     await p.screenshot({path:path.join(out,'uat02b-before-signing.png'),animations:'disabled'})
    })
    if(report.results.every(x=>x.status==='pass'))await check('uat02b-kitchen-contract-status-ui',p,async()=>{
     await visit(p,'/contracts/'+contractId,true,'manager_designer')
     await p.getByRole('button',{name:'Изменить',exact:true}).click()
     await p.locator('#status').click()
     await p.getByRole('option',{name:'Подписан',exact:true}).click()
     await receive(contractRoute,'PATCH',()=>p.getByRole('button',{name:'Сохранить',exact:true}).click(),200)
     const contract=await read(contractRoute)
     const project=await read(projectRoute)
     report.uat02b.signatureEvidence={mode:'UI status only, no legal/electronic signature',signedAt:contract.signedAt??null,signedFileId:contract.signedFileId??null,updatedAt:contract.updatedAt}
     evidence('contract-status',
      {id:contractId,status:'signed',amount:44620000,contactId:contact.id,dealId:linkedDeal.id,signed:true,ready:false,due:31234000},
      {id:contract.id,status:contract.status,amount:kopecks(contract.amount),contactId:contract.contactId,dealId:contract.dealId,signed:project.kickoff.signed,ready:project.kickoff.ready,due:kopecks(project.kickoff.prepaymentDue)})
     await p.locator('#status').waitFor({state:'hidden'})
     await p.screenshot({path:path.join(out,'uat02b-contract-signed-status.png'),animations:'disabled'})
     await visit(p,'/projects/'+projectId,true,'manager_designer')
     assert.equal(await p.getByRole('button',{name:'Начать выполнение',exact:true}).count(),0)
    })
    if(report.results.every(x=>x.status==='pass'))await check('uat02b-kitchen-director-prepayment-ui',director?.page,async()=>{
     assert.ok(director&&prepaymentId)
     const dp=director.page
     await visit(dp,'/projects/'+projectId,true,'director')
     const stage=dp.locator('#order-payment-stages').getByText('Предоплата',{exact:true}).locator('../..').locator('..')
     await stage.getByRole('button',{name:'Платёж',exact:true}).click()
     const modal=dp.getByRole('dialog',{name:'Зафиксировать платёж'})
     assert.equal(kopecks(await modal.locator('#pay-amount').inputValue()),31234000)
     await modal.locator('#pay-amount').fill('312340')
     const [response]=await Promise.all([
      dp.waitForResponse(r=>new URL(r.url()).pathname==='/api/project-payments/'+prepaymentId+'/record'&&r.request().method()==='POST'),
      modal.getByRole('button',{name:'Зафиксировать',exact:true}).click()
     ])
     assert.equal(response.status(),201,await response.text())
     await modal.waitFor({state:'hidden'})
     const stages=await readAs(director,projectRoute+'/payments')
     const pre=stages.find(x=>x.id===prepaymentId)
     const final=stages.find(x=>x.paymentType==='final')
     const txs=await readAs(director,'/api/transactions?projectId='+projectId)
     assert.equal(txs.length,1)
     const tx=txs[0]
     const coverage=await readAs(director,projectRoute+'/payments/coverage')
     const project=await readAs(director,projectRoute)
     assert.ok(pre.transactionId&&pre.receivedAt)
     report.uat02b.transactionId=tx.id
     evidence('prepayment',
      {stageId:prepaymentId,projectId,received:31234000,status:'paid',finalReceived:0,finalPlanned:13386000,finalStatus:'planned',txId:pre.transactionId,txProjectId:projectId,txAmount:31234000,txType:'income',txStatus:'confirmed',txActor:director.user.id,txMethod:'bank',coverageReceived:31234000,coverageTotal:44620000,percent:70,prepaymentMet:true,fullyPaid:false,ready:true,due:0},
      {stageId:pre.id,projectId:pre.projectId,received:kopecks(pre.receivedAmount),status:pre.status,finalReceived:kopecks(final.receivedAmount),finalPlanned:kopecks(final.plannedAmount),finalStatus:final.status,txId:tx.id,txProjectId:tx.projectId,txAmount:kopecks(tx.amount),txType:tx.type,txStatus:tx.status,txActor:tx.createdBy,txMethod:tx.paymentMethod,coverageReceived:kopecks(coverage.received),coverageTotal:kopecks(coverage.total),percent:coverage.percent,prepaymentMet:coverage.prepaymentMet,fullyPaid:coverage.fullyPaid,ready:project.kickoff.ready,due:kopecks(project.kickoff.prepaymentDue)})
     await dp.getByRole('button',{name:'Начать выполнение',exact:true}).waitFor({state:'visible'})
     await dp.screenshot({path:path.join(out,'uat02b-prepayment.png'),animations:'disabled'})
    })
    if(report.results.every(x=>x.status==='pass'))await check('uat02b-kitchen-kickoff-ui',p,async()=>{
     await visit(p,'/projects/'+projectId,true,'manager_designer')
     await receive(projectRoute,'PATCH',()=>p.getByRole('button',{name:'Начать выполнение',exact:true}).click(),200)
     const project=await read(projectRoute)
     const contract=await read(contractRoute)
     evidence('kickoff',
      {id:projectId,status:'active',contractId,dealId:linkedDeal.id,contactId:contact.id,contractStatus:'signed',amount:44620000},
      {id:project.id,status:project.status,contractId:project.contractId,dealId:project.dealId,contactId:project.contactId,contractStatus:contract.status,amount:kopecks(project.contractAmount)})
     await p.getByRole('button',{name:'Начать выполнение',exact:true}).waitFor({state:'hidden'})
     await p.screenshot({path:path.join(out,'uat02b-active-order.png'),animations:'disabled'})
    })
    report.uat02b.state=report.results.filter(x=>x.id.startsWith('uat02b-')).length===4&&report.results.every(x=>x.status==='pass')?'passed':'failed'

    report.uat02c1={state:'blocked',reason:'all 138 previous cases must pass',transitions:[],access:[],entities:{}}
    if(report.results.length===138&&report.uat02b.state==='passed'&&report.results.every(x=>x.status==='pass')){
     report.uat02c1.state='started'
     const tech=actors.get('technologist')
     const tp=tech.page,dp=director.page
     const bomRoute='/api/bom?projectId='+projectId
     const taskTitle='Замер #2 (полный) — '+title
     const fixture=[
      {rowNumber:1,name:'ЛДСП УАТ '+stamp,article:'UAT-PANEL-'+stamp,quantity:10,unit:'лист',price:650000},
      {rowNumber:2,name:'Петли УАТ '+stamp,article:'UAT-HINGE-'+stamp,quantity:40,unit:'шт',price:35000}
     ]
     const checkEvidence=(step,expected,actual)=>{
      report.uat02c1.transitions.push({step,at:new Date().toISOString(),entityIds:{...report.uat02a.entities,...report.uat02c1.entities},expected,actual})
      assert.deepEqual(actual,expected,step)
     }
     const snapshot=b=>b.items.map(i=>({rowNumber:i.rowNumber,name:i.name,article:i.article,quantity:Number(i.quantity),unit:i.unit,price:kopecks(i.price)})).sort((a,b)=>a.rowNumber-b.rowNumber)
     const total=rows=>rows.reduce((n,i)=>n+i.quantity*i.price,0)
     const readBom=()=>readAs(director,bomRoute)
     const action=async(page,route,method,click,status)=>{
      const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()===method),click()])
      assert.equal(response.status(),status,route+' '+method+' '+await response.text())
      return (await response.json()).data
     }
     let task,bom
     const guarded=(id,page,fn)=>report.results.every(x=>x.status==='pass')?check(id,page,fn):Promise.resolve()
     await guarded('uat02c1-empty-bom-state',p,async()=>{
      const res=await manager.context.request.get(origin+bomRoute)
      const body=await res.json()
      checkEvidence('absent-bom',{status:404,hasData:false},{status:res.status(),hasData:Object.hasOwn(body,'data')})
      await visit(p,'/projects/'+projectId,true,'manager_designer')
      await p.getByText('Спецификация ещё не создана. Загрузите Excel-файл или создайте пустую спецификацию.',{exact:true}).waitFor({state:'visible'})
      await p.getByRole('button',{name:'Загрузить Excel',exact:true}).scrollIntoViewIfNeeded()
      await p.screenshot({path:path.join(out,'uat02c1-no-bom.png'),animations:'disabled'})
      report.uat02c1.absenceClassification='Expected 404 for authorized project without BOM; UI displays empty state, not an error screen'
     })
     await guarded('uat02c1-assign-technologist-ui',dp,async()=>{
      assert.ok(tech?.user?.id)
      await visit(dp,'/projects/'+projectId,true,'director')
      await dp.getByRole('button',{name:'Замер #2',exact:true}).click()
      const modal=dp.getByRole('dialog',{name:'Замер #2 (полный)'})
      await modal.locator('#meas-desc').fill('Контрольный замер и подготовка спецификации УАТ')
      await modal.locator('#meas-assignee').fill('UAT technologist')
      await dp.locator('[data-slot="entity-search-content"]').getByText('UAT technologist',{exact:true}).click()
      task=await action(dp,'/api/tasks','POST',()=>modal.getByRole('button',{name:'Создать задачу',exact:true}).click(),201)
      assert.ok(task.id)
      report.uat02c1.entities.taskId=task.id
      const persisted=(await readAs(director,'/api/tasks?projectId='+projectId)).find(t=>t.id===task.id)
      assert.ok(persisted)
      checkEvidence('technologist-assigned',{id:task.id,title:taskTitle,type:'measurement_2',status:'todo',projectId,assigneeId:tech.user.id,createdBy:director.user.id},{id:persisted.id,title:persisted.title,type:persisted.type,status:persisted.status,projectId:persisted.projectId,assigneeId:persisted.assigneeId,createdBy:persisted.createdBy})
      await modal.getByRole('button',{name:'Готово',exact:true}).waitFor({state:'visible'})
      await dp.screenshot({path:path.join(out,'uat02c1-technologist-assigned.png'),animations:'disabled'})
      await modal.getByRole('button',{name:'Готово',exact:true}).click()
     })
     await guarded('uat02c1-technologist-import-bom-ui',tp,async()=>{
      assert.ok(task?.id)
      await visit(tp,'/tasks',true,'technologist')
      const taskRow=tp.getByRole('row').filter({hasText:taskTitle})
      await taskRow.waitFor({state:'visible'})
      const tasks=await readAs(tech,'/api/tasks?assigneeId='+tech.user.id)
      assert.ok(tasks.some(t=>t.id===task.id&&t.status==='todo'))
      await taskRow.getByRole('link',{name:'проект',exact:true}).click()
      await tp.waitForURL(u=>u.pathname==='/projects/'+projectId)
      await tp.getByRole('heading',{name:title,exact:true}).waitFor({state:'visible'})
      const workbook=path.join(out,'uat02c1-kitchen-bom.xlsx')
      makeBomWorkbook(workbook,[['Наименование','Артикул','Количество','Единица','Цена'],...fixture.map(i=>[i.name,i.article,i.quantity,i.unit,i.price/100])])
      const [chooser]=await Promise.all([tp.waitForEvent('filechooser'),tp.getByRole('button',{name:'Загрузить Excel',exact:true}).click()])
      await chooser.setFiles(workbook)
      await tp.getByText('Спецификация — Предпросмотр',{exact:true}).waitFor({state:'visible'})
      for(const row of fixture)await tp.getByText(row.name,{exact:true}).waitFor({state:'visible'})
      await tp.screenshot({path:path.join(out,'uat02c1-bom-preview.png'),animations:'disabled'})
      bom=await action(tp,'/api/bom','POST',()=>tp.getByRole('button',{name:'Подтвердить и создать спецификацию',exact:true}).click(),201)
      assert.ok(bom.id)
      const persisted=await readBom()
      report.uat02c1.entities.bomId=bom.id
      report.uat02c1.entities.itemIds=persisted.items.map(i=>i.id)
      assert.ok(persisted.items.every(i=>i.id&&i.bomId===bom.id))
      checkEvidence('bom-created',{id:bom.id,projectId,status:'draft',version:1,items:fixture,totalKopecks:7900000},{id:persisted.id,projectId:persisted.projectId,status:persisted.status,version:persisted.version,items:snapshot(persisted),totalKopecks:total(snapshot(persisted))})
      await tp.getByRole('button',{name:'Заблокировать',exact:true}).waitFor({state:'visible'})
      await tp.getByRole('button',{name:'Заблокировать',exact:true}).scrollIntoViewIfNeeded()
      await tp.screenshot({path:path.join(out,'uat02c1-bom-draft.png'),animations:'disabled'})
     })
     await guarded('uat02c1-director-lock-bom-ui',dp,async()=>{
      assert.ok(bom?.id)
      await visit(dp,'/projects/'+projectId,true,'director')
      await action(dp,'/api/bom/'+bom.id+'/lock','POST',()=>dp.getByRole('button',{name:'Заблокировать',exact:true}).click(),200)
      const stored=await readBom()
      checkEvidence('bom-locked',{id:bom.id,projectId,status:'locked',version:1,items:fixture,totalKopecks:7900000},{id:stored.id,projectId:stored.projectId,status:stored.status,version:stored.version,items:snapshot(stored),totalKopecks:total(snapshot(stored))})
      assert.deepEqual(stored.items.map(i=>i.id).sort(),[...report.uat02c1.entities.itemIds].sort())
      await dp.getByRole('button',{name:'Разблокировать',exact:true}).waitFor({state:'visible'})
      assert.equal(await dp.getByRole('button',{name:'Добавить строку',exact:true}).count(),0)
      await dp.getByRole('button',{name:'Разблокировать',exact:true}).scrollIntoViewIfNeeded()
      await dp.screenshot({path:path.join(out,'uat02c1-bom-locked.png'),animations:'disabled'})
     })
     await guarded('uat02c1-technologist-complete-task-ui',tp,async()=>{
      assert.ok(task?.id&&bom?.id)
      await visit(tp,'/tasks',true,'technologist')
      const row=tp.getByRole('row').filter({hasText:taskTitle})
      await action(tp,'/api/tasks/'+task.id,'PATCH',()=>row.getByRole('button',{name:'Готово',exact:true}).click(),200)
      const persisted=(await readAs(director,'/api/tasks?projectId='+projectId)).find(t=>t.id===task.id)
      assert.ok(persisted?.completedAt)
      checkEvidence('technologist-task-completed',{id:task.id,projectId,assigneeId:tech.user.id,status:'done'},{id:persisted.id,projectId:persisted.projectId,assigneeId:persisted.assigneeId,status:persisted.status})
      await row.waitFor({state:'hidden'})
      await tp.getByText(taskTitle,{exact:true}).waitFor({state:'visible'})
      await tp.screenshot({path:path.join(out,'uat02c1-technologist-complete.png'),animations:'disabled'})
     })
     if(report.results.every(x=>x.status==='pass')){
      const initial=await readBom(),item=initial.items[0],root='/api/bom/'+bom.id
      for(const role of [...Object.keys(roles),'foreign_manager']){
       const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
       await check('uat03-bom-nested-'+role,actor?.page,async()=>{
        assert.ok(actor)
        const canRead=['admin','director','manager_designer','technologist','supply','accountant'].includes(role)
        const canWrite=['admin','director','manager_designer','technologist','supply'].includes(role)
        const writeDenied=role==='foreign_manager'?404:403
        const deleteDenied=['admin','manager_designer'].includes(role)?409:['accountant','storekeeper'].includes(role)?403:404
        const probes=[
         ['GET',bomRoute,canRead?200:404,undefined,bom.id],
         ['GET',root,canRead?200:404,undefined,bom.id],
         ['GET',root+'/items',canRead?200:404,undefined,null],
         ['GET','/api/bom/items/'+item.id,canRead?200:404,undefined,item.id],
         ['PATCH','/api/bom/items/'+item.id,canWrite?409:writeDenied,{name:'Недопустимая подмена'},null],
         ['DELETE','/api/bom/items/'+item.id,canWrite?409:writeDenied,undefined,null],
         ['DELETE',root,deleteDenied,undefined,null]
        ]
        if(!canWrite){
         probes.push(['POST',root+'/lock',writeDenied,{},null],['POST',root+'/unlock',writeDenied,{},null])
        }
        const records=[]
        for(const [method,route,expected,body,id] of probes){
         const res=await actor.context.request.fetch(origin+route,{method,...(body===undefined?{}:{data:body})})
         const json=await res.json()
         records.push({method,route,expected,actual:res.status(),hasData:Object.hasOwn(json,'data')})
         if(expected===200&&id)assert.equal(json.data?.id,id)
         if(expected!==200)assert.equal(Object.hasOwn(json,'data'),false,route)
        }
        const absentId=randomUUID()
        for(const [method,real,missing,body] of [
         ...(!canRead?[['GET',root,'/api/bom/'+absentId,undefined],['GET','/api/bom/items/'+item.id,'/api/bom/items/'+absentId,undefined]]:[]),
         ...(!canWrite?[['PATCH','/api/bom/items/'+item.id,'/api/bom/items/'+absentId,{name:'Подмена'}],['DELETE','/api/bom/items/'+item.id,'/api/bom/items/'+absentId,undefined]]:[])
        ]){
         const opts={method,...(body===undefined?{}:{data:body})}
         const [a,b]=await Promise.all([actor.context.request.fetch(origin+real,opts),actor.context.request.fetch(origin+missing,opts)])
         const [actual,missingBody]=await Promise.all([a.json(),b.json()])
         records.push({method,route:real,expected:a.status(),actual:b.status(),missingComparison:true,bodyEqual:JSON.stringify(actual)===JSON.stringify(missingBody)})
         assert.equal(a.status(),b.status(),real)
         assert.deepEqual(actual,missingBody,real)
         assert.equal(Object.hasOwn(actual,'data'),false)
        }
        const coverage=await readAs(actor,'/api/bom/coverage-map?projectIds='+projectId+','+absentId)
        assert.deepEqual(Object.keys(coverage).sort(),canRead?[projectId]:[])
        if(canRead)assert.deepEqual(coverage[projectId],{total:2,covered:2,bomStatus:'locked'})
        records.push({method:'GET',route:'/api/bom/coverage-map',expected:canRead?'own/authorized only':'empty',actual:Object.keys(coverage)})
        report.uat02c1.access.push({role,checks:records})
        for(const row of records.filter(r=>typeof r.expected==='number'))assert.equal(row.actual,row.expected,row.route)
        const current=await readBom()
        assert.deepEqual(snapshot(current),fixture)
        assert.equal(current.status,'locked')
        assert.deepEqual(current.items.map(i=>i.id).sort(),initial.items.map(i=>i.id).sort())
        assert.equal(current.updatedAt,initial.updatedAt)
       })
      }
     }
     report.uat02c1.state=report.results.length===152&&report.results.every(x=>x.status==='pass')?'passed':'failed'

     report.uat02c2a={state:'blocked',reason:'all 152 prior cases must pass',transitions:[],access:[],entities:{}}
     if(report.results.length===152&&report.uat02c1.state==='passed'&&report.results.every(x=>x.status==='pass')){
      report.uat02c2a.state='started'
      const supply=actors.get('supply'),sp=supply.page
      const root='/api/bom/'+bom.id
      const projectURL='/projects/'+projectId
      const supplierName='Поставщик УАТ '+stamp
      const rowName='Контрольная позиция УАТ '+stamp
      const changedName='Контрольная позиция изменена '+stamp
      let manualId,supplier,request
      const record=(step,expected,actual)=>{
       report.uat02c2a.transitions.push({step,at:new Date().toISOString(),entityIds:{...report.uat02a.entities,...report.uat02c1.entities,...report.uat02c2a.entities},expected,actual})
       assert.deepEqual(actual,expected,step)
      }
      const snap=async()=>{
       const data=await readBom()
       return {id:data.id,projectId:data.projectId,status:data.status,version:data.version,rows:snapshot(data),totalKopecks:total(snapshot(data))}
      }
      const rowByName=(page,name)=>page.getByRole('row').filter({has:page.getByText(name,{exact:true})})
      const pic=async(page,name)=>page.screenshot({path:path.join(out,'uat02c2a-'+name+'.png'),animations:'disabled'})
      await guarded('uat02c2a-unlock-unused-bom-ui',dp,async()=>{
       const prior=await readAs(director,'/api/purchase-requests?projectId='+projectId)
       assert.equal(prior.length,0)
       await visit(dp,projectURL,true,'director')
       await action(dp,root+'/unlock','POST',()=>dp.getByRole('button',{name:'Разблокировать',exact:true}).click(),200)
       record('unlock-unused',{id:bom.id,projectId,status:'draft',version:1,rows:fixture,totalKopecks:7900000},await snap())
       await dp.getByRole('button',{name:'Добавить строку',exact:true}).waitFor({state:'visible'})
      })
      await guarded('uat02c2a-manual-add-ui',tp,async()=>{
       await visit(tp,projectURL,true,'technologist')
       await tp.getByRole('button',{name:'Добавить строку',exact:true}).click()
       const modal=tp.getByRole('dialog',{name:'Новая позиция спецификации'})
       const submit=modal.getByRole('button',{name:'Добавить',exact:true})
       assert.equal(await submit.isEnabled(),false)
       await modal.locator('#bom-new-row-name').fill('   ')
       assert.equal(await submit.isEnabled(),false)
       await modal.locator('#bom-new-row-name').fill(rowName)
       const added=await action(tp,root+'/items','POST',()=>submit.click(),201)
       assert.deepEqual(added,{count:1})
       await modal.waitFor({state:'hidden'})
       const row=rowByName(tp,rowName)
       await row.waitFor({state:'visible'})
       assert.equal(await row.count(),1)
       const stored=await readBom(),item=stored.items.find(i=>i.name===rowName)
       assert.ok(item?.id)
       manualId=item.id
       report.uat02c2a.entities.manualItemId=manualId
       const expected={rowNumber:3,name:rowName,article:null,quantity:1,unit:'шт',price:0}
       record('manual-add',{count:3,manual:{id:manualId,bomId:bom.id,...expected},totalKopecks:7900000},{count:stored.items.length,manual:{id:item.id,bomId:item.bomId,...snapshot({items:[item]})[0]},totalKopecks:total(snapshot(stored))})
       await row.scrollIntoViewIfNeeded()
       await pic(tp,'manual-add')
      })
      await guarded('uat02c2a-manual-edit-ui',tp,async()=>{
       assert.ok(manualId)
       // The name button becomes an input while editing: a text-filtered
       // row locator ceases to match. Use the persisted item's stable ID.
       const row=tp.locator('tr[data-bom-item-id="'+manualId+'"]')
       await row.waitFor({state:'visible'})
       assert.equal(await row.count(),1)
       assert.equal(await row.getAttribute('data-bom-item-id'),manualId)
       assert.equal(await row.locator('[data-bom-field="name"]').innerText(),rowName)
       const edit=async(field,value,expectedValue,expectedTotal)=>{
        const cell=row.locator('[data-bom-field="'+field+'"]')
        await cell.click()
        const input=row.locator('input[data-bom-edit-field="'+field+'"]')
        await input.waitFor({state:'visible'})
        assert.equal(await row.count(),1)
        await input.fill(value)
        assert.equal(await input.inputValue(),value)
        const patches=[]
        const observe=req=>{
         if(req.method()==='PATCH'&&new URL(req.url()).pathname==='/api/bom/items/'+manualId)patches.push(req.postDataJSON())
        }
        tp.on('request',observe)
        try{
         await action(tp,'/api/bom/items/'+manualId,'PATCH',()=>input.press('Enter'),200)
         await input.waitFor({state:'hidden'})
         await cell.waitFor({state:'visible'})
         await tp.waitForLoadState('networkidle',{timeout:12000})
         assert.deepEqual(patches,[{[field]:expectedValue}],field+' must submit exactly once')
         const persisted=await readAs(director,'/api/bom/items/'+manualId)
         assert.equal(persisted.id,manualId)
         assert.equal(persisted.bomId,bom.id)
         const actualValue=field==='name'?persisted[field]:Number(persisted[field])
         const current=await snap()
         const display=(await tp.locator('[data-bom-total]').innerText()).replace(/[\s\u00a0\u202f]/g,'').replace(',','.')
         record('manual-edit-'+field,{id:manualId,value:expectedValue,totalKopecks:expectedTotal,uiValue:String(expectedValue),uiTotalKopecks:expectedTotal,patchCount:1},{id:persisted.id,value:actualValue,totalKopecks:current.totalKopecks,uiValue:(await cell.innerText()).trim(),uiTotalKopecks:kopecks(display),patchCount:patches.length})
        }finally{tp.off('request',observe)}
       }
       await edit('name',changedName,changedName,7900000)
       await edit('quantity','3',3,7900000)
       await edit('price','1200',1200,8260000)
       const stored=await readBom(),item=stored.items.find(i=>i.id===manualId)
       const expected={rowNumber:3,name:changedName,article:null,quantity:3,unit:'шт',price:120000}
       record('manual-edit',{count:3,manual:{id:manualId,bomId:bom.id,...expected},totalKopecks:8260000},{count:stored.items.length,manual:{id:item.id,bomId:item.bomId,...snapshot({items:[item]})[0]},totalKopecks:total(snapshot(stored))})
       await rowByName(tp,changedName).scrollIntoViewIfNeeded()
       await pic(tp,'manual-edit')
      })
      await guarded('uat02c2a-manual-delete-ui',tp,async()=>{
       assert.ok(manualId)
       await action(tp,'/api/bom/items/'+manualId,'DELETE',()=>tp.getByRole('button',{name:'Удалить позицию '+changedName,exact:true}).click(),200)
       await tp.locator('tr[data-bom-item-id="'+manualId+'"]').waitFor({state:'detached'})
       await rowByName(tp,changedName).waitFor({state:'hidden'})
       const display=(await tp.locator('[data-bom-total]').innerText()).replace(/[\s\u00a0\u202f]/g,'').replace(',','.')
       assert.equal(kopecks(display),7900000,'UI total after deletion')
       record('manual-delete',{id:bom.id,projectId,status:'draft',version:1,rows:fixture,totalKopecks:7900000},await snap())
       const absent=await director.context.request.get(origin+'/api/bom/items/'+manualId)
       assert.equal(absent.status(),404)
       assert.equal(Object.hasOwn(await absent.json(),'data'),false)
       await tp.getByRole('button',{name:'Добавить строку',exact:true}).scrollIntoViewIfNeeded()
       await pic(tp,'manual-delete')
      })
      await guarded('uat02c2a-create-supplier-ui',sp,async()=>{
       await visit(sp,'/procurement/counterparties',true,'supply')
       await sp.getByRole('button',{name:'Создать',exact:true}).click()
       const modal=sp.getByRole('dialog',{name:'Новый контрагент'})
       await modal.locator('#name').fill(supplierName)
       await modal.getByText('Выберите тип',{exact:true}).click()
       await sp.getByRole('option',{name:'Поставщик',exact:true}).click()
       await modal.locator('#email').fill('supplier-'+stamp+'@example.invalid')
       supplier=await action(sp,'/api/counterparties','POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
       assert.ok(supplier.id)
       report.uat02c2a.entities.supplierId=supplier.id
       await modal.waitFor({state:'hidden'})
       const stored=await readAs(director,'/api/counterparties/'+supplier.id)
       record('supplier-created',{id:supplier.id,name:supplierName,type:'supplier',email:'supplier-'+stamp+'@example.invalid'},{id:stored.id,name:stored.name,type:stored.type,email:stored.email})
       await sp.getByText(supplierName,{exact:true}).waitFor({state:'visible'})
       await pic(sp,'supplier')
      })
      await guarded('uat02c2a-assign-supplier-ui',sp,async()=>{
       assert.ok(supplier?.id)
       await visit(sp,projectURL,true,'supply')
       const stored=await readBom()
       for(const item of stored.items){
        const row=rowByName(sp,item.name)
        await row.getByPlaceholder('Выберите поставщика',{exact:true}).fill(supplierName)
        await action(sp,'/api/bom/items/'+item.id,'PATCH',()=>sp.locator('[data-slot="entity-search-content"]').getByText(supplierName,{exact:true}).click(),200)
        await sp.locator('[data-slot="entity-search-content"]').waitFor({state:'hidden'})
       }
       const after=await readBom()
       record('supplier-assigned',{rows:fixture,totalKopecks:7900000,supplierIds:[supplier.id,supplier.id]},{rows:snapshot(after),totalKopecks:total(snapshot(after)),supplierIds:after.items.map(i=>i.supplierId)})
       await rowByName(sp,fixture[0].name).scrollIntoViewIfNeeded()
       await pic(sp,'supplier-assigned')
      })
      await guarded('uat02c2a-relock-bom-ui',dp,async()=>{
       assert.ok(supplier?.id)
       await visit(dp,projectURL,true,'director')
       await action(dp,root+'/lock','POST',()=>dp.getByRole('button',{name:'Заблокировать',exact:true}).click(),200)
       const stored=await readBom()
       record('relocked',{id:bom.id,projectId,status:'locked',version:1,rows:fixture,totalKopecks:7900000,supplierIds:[supplier.id,supplier.id]},{...await snap(),supplierIds:stored.items.map(i=>i.supplierId)})
       await dp.getByRole('button',{name:'Разблокировать',exact:true}).waitFor({state:'visible'})
      })
      await guarded('uat02c2a-purchase-request-ui',sp,async()=>{
       assert.ok(supplier?.id)
       const stored=await readBom()
       const stockBefore=[]
       for(const row of fixture){
        const matches=await readAs(supply,'/api/warehouse?search='+encodeURIComponent(row.article))
        assert.deepEqual(matches.filter(i=>i.article===row.article),[])
        stockBefore.push({article:row.article,quantity:0,reservedQty:0,availableQty:0})
       }
       await visit(sp,'/procurement/purchase-requests',true,'supply')
       await sp.getByRole('button',{name:'Создать из спецификации',exact:true}).click()
       const modal=sp.getByRole('dialog',{name:'Создать запросы из спецификации'})
       await modal.locator('#projectId').fill(title)
       await sp.locator('[data-slot="entity-search-content"]').getByText(title,{exact:true}).click()
       await modal.getByRole('button',{name:'Предпросмотр групп',exact:true}).click()
       await modal.getByText('Найдено поставщиков: 1',{exact:true}).waitFor({state:'visible'})
       for(const row of fixture)await modal.getByText(row.name,{exact:true}).waitFor({state:'visible'})
       assert.equal(await modal.getByText('Не найден',{exact:true}).count(),2)
       await pic(sp,'purchase-preview')
       request=await action(sp,'/api/purchase-requests','POST',()=>modal.getByRole('button',{name:'Создать 1 запрос(ов)',exact:true}).click(),201)
       assert.ok(request.id)
       report.uat02c2a.entities.purchaseRequestId=request.id
       const detail=await readAs(director,'/api/purchase-requests/'+request.id)
       const items=await readAs(director,'/api/purchase-requests/'+request.id+'/items')
       report.uat02c2a.entities.purchaseItemIds=items.map(i=>i.id)
       const expected=fixture.map(f=>({bomItemId:stored.items.find(i=>i.article===f.article).id,quantity:f.quantity,price:f.price,available:false,availableQty:0})).sort((a,b)=>a.bomItemId.localeCompare(b.bomItemId))
       const actual=items.map(i=>({bomItemId:i.bomItemId,quantity:Number(i.quantity),price:kopecks(i.price),available:i.available,availableQty:Number(i.availableQty)})).sort((a,b)=>a.bomItemId.localeCompare(b.bomItemId))
       const related=await readAs(director,'/api/purchase-requests?projectId='+projectId)
       record('purchase-request',{id:request.id,projectId,supplierId:supplier.id,status:'draft',count:1,items:expected,totalKopecks:7900000},{id:detail.id,projectId:detail.projectId,supplierId:detail.supplierId,status:detail.status,count:related.length,items:actual,totalKopecks:actual.reduce((n,i)=>n+i.quantity*i.price,0)})
       assert.ok(items.every(i=>i.requestId===request.id&&i.id))
       for(const row of fixture){
        const matches=await readAs(supply,'/api/warehouse?search='+encodeURIComponent(row.article))
        assert.deepEqual(matches.filter(i=>i.article===row.article),[])
       }
       report.uat02c2a.stock={before:stockBefore,after:stockBefore,warehouseCardsPresent:false,note:'No matching initial stock: no reservations should be created; physical receipt not tested in this slice.'}
       await modal.getByText('Создано запросов: 1. Запрошенные складские резервы сохранены.',{exact:true}).waitFor({state:'visible'})
       await pic(sp,'purchase-created')
       await modal.getByRole('button',{name:'Готово',exact:true}).click()
       await sp.getByRole('link',{name:request.number,exact:true}).click()
       await sp.waitForURL(u=>u.pathname==='/procurement/purchase-requests/'+request.id)
       await sp.getByRole('heading',{name:new RegExp(request.number)}).waitFor({state:'visible'})
       // The request detail intentionally renders each item twice:
       // supplier response matching and the actual purchase line table.
       // Validate BOTH tables independently, not first()/nth() of a
       // globally ambiguous text match.
       const matchingTable=sp.getByRole('table',{name:'Сверка ответа поставщика',exact:true})
       const itemsTable=sp.getByRole('table',{name:'Позиции заявки',exact:true})
       await matchingTable.waitFor({state:'visible'})
       await itemsTable.waitFor({state:'visible'})
       assert.equal(await matchingTable.locator('tbody tr').count(),fixture.length)
       assert.equal(await itemsTable.locator('tbody tr').count(),fixture.length)
       const parseMoney=text=>kopecks(text.replace(/[\s\u00a0\u202f]/g,'').replace(',','.'))
       const uiRows=[]
       for(const f of fixture){
        // Resolve the persisted purchase line ID from its independently
        // verified BOM association; scope that same ID to each named table.
        // Playwright filter({has}) evaluates the inner locator relative to
        // the row, so an inner locator starting at the ancestor table
        // cannot match. Avoid ancestor-dependent filters altogether.
        const bomItem=stored.items.find(i=>i.article===f.article)
        assert.ok(bomItem?.id)
        const purchaseItems=items.filter(i=>i.bomItemId===bomItem.id)
        assert.equal(purchaseItems.length,1)
        const lineId=purchaseItems[0].id
        assert.ok(lineId)
        const rowSelector='tbody tr[data-purchase-item-id="'+lineId+'"]'
        const matched=matchingTable.locator(rowSelector)
        const line=itemsTable.locator(rowSelector)
        await matched.waitFor({state:'visible'})
        await line.waitFor({state:'visible'})
        assert.equal(await matched.count(),1)
        assert.equal(await line.count(),1)
        const matchCells=matched.getByRole('cell')
        assert.equal(await matchCells.count(),5)
        await matched.getByRole('cell',{name:f.name,exact:true}).waitFor({state:'visible'})
        const requested=Number(await matchCells.nth(1).innerText())
        const cells=line.getByRole('cell')
        assert.equal(await cells.count(),6)
        await cells.nth(0).getByText(f.name,{exact:true}).waitFor({state:'visible'})
        await cells.nth(0).getByText('арт. '+f.article,{exact:true}).waitFor({state:'visible'})
        uiRows.push({name:f.name,article:f.article,requested,quantity:Number(await cells.nth(1).innerText()),price:parseMoney(await cells.nth(2).innerText()),amount:parseMoney(await cells.nth(3).innerText())})
       }
       const uiTotal=await sp.locator('[data-purchase-request-total]').innerText()
       assert.ok(uiTotal.startsWith('Итого:'))
       record('purchase-request-ui-detail',{rows:fixture.map(f=>({name:f.name,article:f.article,requested:f.quantity,quantity:f.quantity,price:f.price,amount:f.quantity*f.price})),totalKopecks:7900000},{rows:uiRows,totalKopecks:parseMoney(uiTotal.slice('Итого:'.length))})
       await itemsTable.scrollIntoViewIfNeeded()
       await pic(sp,'purchase-detail')
      })
      if(report.results.every(x=>x.status==='pass')){
       const prRoot='/api/purchase-requests/'+request.id
       const original=await readAs(director,prRoot)
       const originalItems=await readAs(director,prRoot+'/items')
       const originalBom=await readBom()
       for(const role of [...Object.keys(roles),'foreign_manager']){
        const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
        await check('uat03-purchase-nested-'+role,actor?.page,async()=>{
         assert.ok(actor)
         const readable=['admin','director','manager_designer','technologist','supply','accountant'].includes(role)
         const canModify=['admin','manager_designer'].includes(role)
         const records=[]
         const probe=async(method,url,expected,data)=>{
          const response=await actor.context.request.fetch(origin+url,{method,...(data===undefined?{}:{data})})
          const body=await response.json()
          records.push({method,url,expected,actual:response.status(),hasData:Object.hasOwn(body,'data')})
          assert.equal(response.status(),expected,method+' '+url)
          if(expected!==200)assert.equal(Object.hasOwn(body,'data'),false,url)
          return body.data
         }
         const missing=role==='installer'?403:404
         const detail=await probe('GET',prRoot,readable?200:missing)
         const lines=await probe('GET',prRoot+'/items',readable?200:missing)
         await probe('GET','/api/purchase-requests/group?bomId='+bom.id,readable?200:missing)
         if(readable){
          assert.equal(detail.id,request.id)
          assert.deepEqual(lines.map(i=>i.id).sort(),originalItems.map(i=>i.id).sort())
         }
         const absentRoot='/api/purchase-requests/'+randomUUID()
         const absentLine='/api/purchase-requests/items/'+randomUUID()
         const group='/api/purchase-requests/group?bomId='
         const list='/api/purchase-requests?projectId='
         const pair=async(method,real,absent,data)=>{
          const fetchBody=async url=>{
           const res=await actor.context.request.fetch(origin+url,{method,...(data===undefined?{}:{data})})
           const body=await res.json()
           records.push({method,url,expected:missing,actual:res.status(),body})
           assert.equal(res.status(),missing,role+' '+method+' '+url)
           assert.equal(Object.hasOwn(body,'data'),false)
           return body
          }
          assert.deepEqual(await fetchBody(real),await fetchBody(absent))
         }
         if(!readable){
          for(const [real,absent] of [[prRoot,absentRoot],[prRoot+'/items',absentRoot+'/items'],[group+bom.id,group+randomUUID()],[list+projectId,list+randomUUID()]])await pair('GET',real,absent)
         }else{
          await probe('GET',absentRoot,missing)
          await probe('GET',absentRoot+'/items',missing)
          await probe('GET',group+randomUUID(),missing)
          await probe('GET',list+projectId,200)
         }
         if(!canModify){
          const line='/api/purchase-requests/items/'+originalItems[0].id
          for(const [method,suffix,data] of [['PATCH','',{notes:'forbidden change'}],['DELETE','',undefined],['POST','/items',{bomItemId:originalItems[0].bomItemId,quantity:1}],['PATCH','/status',{status:'cancelled'}],['POST','/generate-email',{}],['POST','/send',{}],['POST','/resend',{}]])await pair(method,prRoot+suffix,absentRoot+suffix,data)
          for(const [method,suffix,data] of [['PATCH','',{availableQty:999}],['DELETE','',undefined],['PATCH','/receive',undefined],['DELETE','/reservation',undefined]])await pair(method,line+suffix,absentLine+suffix,data)
         }
         records.push({finding:'SEC-02: object-scope denied and missing responses compared; section denial remains 403'})
         assert.deepEqual(await readAs(director,prRoot),original)
         assert.deepEqual(await readAs(director,prRoot+'/items'),originalItems)
         assert.deepEqual(await readBom(),originalBom)
         report.uat02c2a.access.push({role,checks:records})
        })
       }
      }
      report.uat02c2a.state=report.results.length===169&&report.results.every(x=>x.status==='pass')?'passed':'failed'

      report.securityBonus={state:'blocked',reason:'all 169 prior cases must pass',checks:[],projectId}
      if(report.results.length===169&&report.uat02c2a.state==='passed'&&report.results.every(x=>x.status==='pass')){
       report.securityBonus.state='started'
       const canonical=await readAs(director,projectRoute+'/designer-bonus')
       assert.ok(canonical?.id)
       assert.equal(kopecks(canonical.amount),4462000)
       const forbiddenRelations=new Set(['DesignerBonus','designerBonus','Designer','Budget','budgets','Category','category','ProjectPayment','payments','CashFlowPayment','Invoice','Transaction','WarehouseTransaction'])
       const nestedPaths=(value,prefix='')=>{
        if(!value||typeof value!=='object')return []
        return Object.entries(value).flatMap(([key,child])=>{
         const at=prefix?prefix+'.'+key:key
         return [...(forbiddenRelations.has(key)?[at]:[]),...nestedPaths(child,at)]
        })
       }
       const categories=await readAs(director,'/api/categories')
       assert.ok(categories.length>0,'seed must contain at least one finance category')
       for(const role of [...Object.keys(roles),'foreign_manager']){
        const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
        await check('security-bonus-project-detail-'+role,actor?.page,async()=>{
         assert.ok(actor)
         const projectStatus=['admin','director','manager_designer','technologist','supply'].includes(role)?200:['installer','foreign_manager'].includes(role)?404:403
         const bonusStatus=['admin','director','manager_designer','accountant'].includes(role)?200:['supply','foreign_manager'].includes(role)?404:403
         const financeStatus=['admin','director','manager_designer','supply','accountant'].includes(role)?200:403
         const budgetStatus=role==='foreign_manager'?404:financeStatus
         const categoryStatus=role==='foreign_manager'?200:financeStatus
         const row={role,api:[],ui:null}
         report.securityBonus.checks.push(row)
         const get=async(route,expected)=>{
          const response=await actor.context.request.get(origin+route)
          const body=await response.json()
          row.api.push({route,expected,actual:response.status(),hasData:Object.hasOwn(body,'data')})
          assert.equal(response.status(),expected,role+' '+route)
          if(expected!==200)assert.equal(Object.hasOwn(body,'data'),false,route)
          return body.data
         }
         const detail=await get(projectRoute,projectStatus)
         const bonus=await get(projectRoute+'/designer-bonus',bonusStatus)
         if(bonusStatus===200)assert.deepEqual(bonus,canonical)
         if(projectStatus===200){
          assert.equal(detail.id,projectId)
          assert.equal(detail.managerId,manager.user.id)
          assert.equal(Object.hasOwn(detail,'DesignerBonus'),bonusStatus===200)
          if(bonusStatus===200)assert.deepEqual(detail.DesignerBonus,canonical)
          const relations=nestedPaths(detail)
          row.nestedRelations=relations
          assert.deepEqual(relations.sort(),bonusStatus===200?['DesignerBonus','DesignerBonus.Designer'].sort():[])
          // Also check the real linked bonus ID cannot be leaked under another key.
          if(bonusStatus!==200)assert.equal(JSON.stringify(detail).includes(canonical.id),false)
         }
         const listStatus=role==='storekeeper'?403:200
         const list=await get('/api/projects?search='+encodeURIComponent(title),listStatus)
         if(listStatus===200){
          const matching=list.filter(item=>item.id===projectId)
          assert.equal(matching.length,['admin','director','manager_designer','technologist','supply','accountant'].includes(role)?1:0)
          for(const item of matching){
           assert.deepEqual(nestedPaths(item),[])
           assert.equal(JSON.stringify(item).includes(canonical.id),false)
          }
         }
         await get('/api/budgets?projectId='+projectId,budgetStatus)
         await get('/api/categories',categoryStatus)
         await get('/api/categories/'+categories[0].id,categoryStatus)
         await get(projectRoute+'/payments',financeStatus)
         await get(projectRoute+'/payments/coverage',financeStatus)
         const finance=await get(projectRoute+'/finances',role==='foreign_manager'?404:financeStatus)
         if(financeStatus===200){
          // This independently authorized finance summary has a separate
          // cost breakdown policy; record it, do not claim it is redacted.
          row.financeSummaryHasBonusBreakdown=Object.hasOwn(finance.result?.expenseBreakdown??{},'designerBonus')
         }
         if(projectStatus===200){
          const page=actor.page,requests=[]
          const observe=req=>{
           const u=new URL(req.url())
           if(u.origin===origin&&req.method()==='GET'&&[projectRoute+'/designer-bonus','/api/budgets','/api/categories'].includes(u.pathname))requests.push(u.pathname)
          }
          page.on('request',observe)
          try{
           await visit(page,'/projects/'+projectId,true,role)
           await page.getByRole('heading',{name:title,exact:true}).waitFor({state:'visible'})
           // Wait for the session-aware UI and network completion before
           // checking forbidden requests, not merely initial loading DOM.
           await page.waitForLoadState('networkidle',{timeout:12000})
           const card=page.getByTestId('project-designer-bonus')
           const canShow=bonusStatus===200
           if(canShow){
            await card.waitFor({state:'visible'})
            await card.getByText('10% от договора',{exact:true}).waitFor({state:'visible'})
            const amount=await card.getByText(/44[\s\u00a0\u202f]*620/).count()
            assert.equal(amount,1,'expected actual designer bonus amount')
            assert.ok(requests.includes(projectRoute+'/designer-bonus'))
           }else{
            assert.equal(await card.count(),0)
            assert.equal(requests.includes(projectRoute+'/designer-bonus'),false)
           }
           assert.equal(await page.getByText('Не удалось загрузить бонус дизайнеру',{exact:true}).count(),0)
           if(financeStatus!==200)assert.deepEqual(requests.filter(r=>r==='/api/budgets'||r==='/api/categories'),[])
           row.ui={cardVisible:await card.count()===1,expectedVisible:canShow,requests:[...requests]}
           if(canShow)await card.scrollIntoViewIfNeeded()
           await pic(page,'security-bonus-'+role)
          }finally{page.off('request',observe)}
         }
        })
       }
       report.securityBonus.state=report.results.length===178&&report.results.every(x=>x.status==='pass')?'passed':'failed'
      }

      report.uat02c2b1={state:'blocked',reason:'all 178 prior cases must pass',transitions:[],access:[],entities:{}}
      if(report.results.length===178&&report.securityBonus.state==='passed'&&report.results.every(x=>x.status==='pass')){
       report.uat02c2b1.state='started'
       const prRoot='/api/purchase-requests/'+request.id
       const persistedBOM=await readBom()
       const initialItems=await readAs(director,prRoot+'/items')
       const expectedLines=fixture.map(f=>{
        const item=persistedBOM.items.find(i=>i.article===f.article)
        const line=initialItems.find(i=>i.bomItemId===item.id)
        assert.ok(item?.id&&line?.id)
        return {...f,bomItemId:item.id,purchaseItemId:line.id}
       })
       const evidence2=(step,expected,actual)=>{
        report.uat02c2b1.transitions.push({step,at:new Date().toISOString(),entityIds:{...report.uat02a.entities,...report.uat02c1.entities,...report.uat02c2a.entities,...report.uat02c2b1.entities},expected,actual})
        assert.deepEqual(actual,expected,step)
       }
       const snapPR=async()=>{
        const d=await readAs(director,prRoot)
        return {id:d.id,projectId:d.projectId,supplierId:d.supplierId,status:d.status,sentAt:d.sentAt??null,responseAt:d.responseAt??null}
       }
       // Independent PostgreSQL read-only oracle. This is the explicitly
       // scoped disposable service, not a production connection.
       const dbState=()=>{
        assert.match(projectId,/^[a-f0-9-]{36}$/i)
        const container=process.env.CRM_UAT_POSTGRES_CONTAINER
        assert.match(container??'',/^[a-f0-9]{64}$/i,'isolated postgres service ID')
        const where=" WHERE \"projectId\" = '"+projectId+"'"
        const query="BEGIN READ ONLY; SELECT json_build_object('reservations',(SELECT coalesce(json_agg(r),'[]'::json) FROM (SELECT * FROM \"WarehouseReservation\""+where+" ORDER BY id) r),'movements',(SELECT coalesce(json_agg(m),'[]'::json) FROM (SELECT * FROM \"WarehouseTransaction\""+where+" ORDER BY id) m),'mail',(SELECT coalesce(json_agg(e),'[]'::json) FROM (SELECT id,\"purchaseRequestId\",\"projectId\",\"supplierId\",direction,\"sentAt\" FROM \"EmailLog\""+where+" ORDER BY id) e)); COMMIT;"
        return JSON.parse(execFileSync('docker',['exec',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','crm_uat','-c',query],{encoding:'utf8'}).trim())
       }
       for(const role of [...Object.keys(roles),'foreign_manager']){
        const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
        await check('security-project-history-'+role,actor?.page,async()=>{
         const expected=['admin','director','manager_designer','technologist','supply'].includes(role)?200:['installer','foreign_manager'].includes(role)?404:403
         const missingExpected=['accountant','storekeeper'].includes(role)?403:404
         const res=await actor.context.request.get(origin+projectRoute+'/history')
         const absent=await actor.context.request.get(origin+'/api/projects/'+randomUUID()+'/history')
         const a=await res.json(),b=await absent.json()
         report.uat02c2b1.access.push({role,route:projectRoute+'/history',expected,actual:res.status(),missingExpected,missingActual:absent.status(),hasData:Object.hasOwn(a,'data')})
         assert.equal(res.status(),expected)
         assert.equal(absent.status(),missingExpected)
         if(expected===200){assert.ok(a.data.length>0);assert.ok(a.data.every(x=>x.projectId===projectId))}
         else{assert.equal(Object.hasOwn(a,'data'),false);assert.deepEqual(a,b)}
        })
       }
       await guarded('uat02c2b1-send-purchase-ui',p,async()=>{
        const before=dbState()
        assert.deepEqual(before.reservations,[])
        assert.deepEqual(before.movements,[])
        assert.deepEqual(before.mail.filter(m=>m.purchaseRequestId===request.id),[])
        await visit(p,'/procurement/purchase-requests/'+request.id,true,'manager_designer')
        await action(p,prRoot+'/send','POST',()=>p.getByRole('button',{name:'Отправить',exact:true}).click(),200)
        const stored=await snapPR(),after=dbState(),logs=after.mail.filter(m=>m.purchaseRequestId===request.id)
        assert.ok(stored.sentAt)
        assert.equal(logs.length,1)
        const logTime=new Date(/Z$|[+-]\d\d:\d\d$/.test(logs[0].sentAt)?logs[0].sentAt:logs[0].sentAt+'Z').toISOString()
        evidence2('supplier-request-sent',{id:request.id,projectId,supplierId:supplier.id,status:'sent',sentAt:stored.sentAt,responseAt:null,mail:{purchaseRequestId:request.id,projectId,supplierId:supplier.id,direction:'outbound',sentAt:stored.sentAt},reservations:[],movements:[]},{...stored,mail:{purchaseRequestId:logs[0].purchaseRequestId,projectId:logs[0].projectId,supplierId:logs[0].supplierId,direction:logs[0].direction,sentAt:logTime},reservations:after.reservations,movements:after.movements})
        report.uat02c2b1.entities.emailLogId=logs[0].id
        await p.getByRole('heading',{name:new RegExp(request.number)}).getByText('Отправлен',{exact:true}).waitFor({state:'visible'})
        await pic(p,'supplier-sent')
       })
       await guarded('uat02c2b1-supplier-response-matching-ui',p,async()=>{
        await visit(p,'/procurement/purchase-requests/'+request.id,true,'manager_designer')
        const table=p.getByRole('table',{name:'Сверка ответа поставщика',exact:true})
        await table.waitFor({state:'visible'})
        for(const f of expectedLines){
         const row=table.locator('tbody tr[data-purchase-item-id="'+f.purchaseItemId+'"]')
         assert.equal(await row.count(),1)
         const fields=row.getByRole('spinbutton')
         assert.equal(await fields.count(),2)
         await fields.nth(0).fill(String(f.quantity))
         await fields.nth(1).fill('3')
        }
        const waits=expectedLines.map(f=>p.waitForResponse(r=>new URL(r.url()).pathname==='/api/purchase-requests/items/'+f.purchaseItemId&&r.request().method()==='PATCH'))
        const responses=await Promise.all([...waits,p.getByRole('button',{name:'Сохранить сверку',exact:true}).click()])
        for(const response of responses.slice(0,expectedLines.length))assert.equal(response.status(),200,await response.text())
        await p.waitForLoadState('networkidle',{timeout:12000})
        const lines=await readAs(director,prRoot+'/items')
        const expected=expectedLines.map(f=>({id:f.purchaseItemId,bomItemId:f.bomItemId,quantity:f.quantity,price:f.price,available:true,availableQty:f.quantity,deliveryDays:3})).sort((a,b)=>a.id.localeCompare(b.id))
        const actual=lines.map(i=>({id:i.id,bomItemId:i.bomItemId,quantity:Number(i.quantity),price:kopecks(i.price),available:i.available,availableQty:Number(i.availableQty),deliveryDays:i.deliveryDays})).sort((a,b)=>a.id.localeCompare(b.id))
        evidence2('supplier-quantities',expected,actual)
        for(const f of expectedLines)await table.locator('tbody tr[data-purchase-item-id="'+f.purchaseItemId+'"]').getByText('Подтверждено',{exact:true}).waitFor({state:'visible'})
        await table.scrollIntoViewIfNeeded()
        await pic(p,'supplier-matching')
        await p.getByRole('combobox',{name:'Статус заявки',exact:true}).click()
        await action(p,prRoot+'/status','PATCH',()=>p.getByRole('option',{name:'Ответ получен',exact:true}).click(),200)
        const stored=await snapPR()
        assert.ok(stored.responseAt)
        assert.ok(new Date(stored.responseAt)>=new Date(stored.sentAt))
        evidence2('supplier-response',{id:request.id,projectId,supplierId:supplier.id,status:'responded',sentAt:stored.sentAt,responseAt:stored.responseAt},stored)
        await p.getByRole('heading',{name:new RegExp(request.number)}).getByText('Ответ получен',{exact:true}).waitFor({state:'visible'})
        await pic(p,'supplier-responded')
        const db=dbState()
        evidence2('confirmed-no-physical-receipt',{reservations:[],movements:[],totalKopecks:7900000},{reservations:db.reservations,movements:db.movements,totalKopecks:actual.reduce((n,i)=>n+i.quantity*i.price,0)})
       })
       report.uat02c2b1.state=report.results.length===189&&report.results.every(x=>x.status==='pass')?'passed':'failed'

       report.uat02c2b2={state:'blocked',reason:'all 189 prior cases must pass',transitions:[],entities:{},access:[]}
       if(report.results.length===189&&report.uat02c2b1.state==='passed'&&report.results.every(x=>x.status==='pass')){
        report.uat02c2b2.state='started'
        const invoiceNumber='UAT-INV-'+stamp,tracking='UAT-DEL-'+stamp
        let invoice,delivery
        const evidence3=(step,expected,actual)=>{
         report.uat02c2b2.transitions.push({step,at:new Date().toISOString(),entityIds:{projectId,purchaseRequestId:request.id,...report.uat02c2b2.entities},expected,actual})
         assert.deepEqual(actual,expected,step)
        }
        // Persist full approval history in the evidence from the isolated DB.
        const approvalSnapshot=()=>{
         assert.match(invoice.id,/^[a-f0-9-]{36}$/i)
         const container=process.env.CRM_UAT_POSTGRES_CONTAINER
         assert.match(container??'',/^[a-f0-9]{64}$/i,'isolated postgres service ID')
         const id="'"+invoice.id+"'"
         const query='BEGIN READ ONLY; SELECT json_build_object(\'invoice\',(SELECT row_to_json(i) FROM (SELECT id,status,"totalAmount","paidAt","updatedAt" FROM "Invoice" WHERE id='+id+') i),\'approvals\',(SELECT coalesce(json_agg(a),\'[]\'::json) FROM (SELECT * FROM "ApprovalRequest" WHERE type=\'payment\' AND "entityId"='+id+' ORDER BY "requestedAt",id) a),\'audit\',(SELECT coalesce(json_agg(a),\'[]\'::json) FROM (SELECT * FROM "AuditLog" WHERE "entityType"=\'invoice\' AND "entityId"='+id+' ORDER BY "createdAt",id) a)); COMMIT;'
         return JSON.parse(execFileSync('docker',['exec',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','crm_uat','-c',query],{encoding:'utf8'}).trim())
        }
        const snapInvoice=async()=>{
         const d=await readAs(director,'/api/invoices/'+invoice.id)
         const lines=await readAs(director,'/api/invoices/'+invoice.id+'/items')
         const norm=rows=>rows.map(i=>({id:i.id,name:i.name,quantity:Number(i.quantity),price:kopecks(i.price),bomItemId:i.bomItemId??null,isMatch:i.isMatch})).sort((a,b)=>a.name.localeCompare(b.name))
         assert.deepEqual(norm(d.items),norm(lines))
         assert.deepEqual(norm(d.InvoiceItem),norm(lines))
         return {id:d.id,projectId:d.projectId,supplierId:d.supplierId,purchaseRequestId:d.purchaseRequestId,invoiceNumber:d.invoiceNumber,status:d.status,totalKopecks:kopecks(d.totalAmount),items:norm(lines)}
        }
        const amount=text=>kopecks(text.replace(/[\s\u00a0\u202f]/g,'').replace(',','.'))
        const assertInvoiceUI=async(page,saved)=>{
         const table=page.getByRole('table',{name:'Позиции счёта',exact:true})
         await table.waitFor({state:'visible'})
         assert.equal(await table.locator('tbody tr').count(),2)
         const rows=[]
         for(const line of saved.items){
          const row=table.locator('tbody tr[data-invoice-item-id="'+line.id+'"]')
          await row.waitFor({state:'visible'})
          assert.equal(await row.count(),1)
          const cells=row.getByRole('cell')
          assert.equal(await cells.count(),5)
          rows.push({id:line.id,name:(await cells.nth(0).innerText()).trim(),quantity:Number(await cells.nth(1).innerText()),price:amount(await cells.nth(2).innerText()),sum:amount(await cells.nth(3).innerText())})
         }
         evidence3('invoice-ui-'+saved.status,{rows:saved.items.map(i=>({id:i.id,name:i.name,quantity:i.quantity,price:i.price,sum:i.quantity*i.price})),total:7900000},{rows,total:amount(await page.locator('[data-invoice-total]').innerText())})
         assert.equal(await page.getByRole('link',{name:'Связанная заявка',exact:true}).getAttribute('href'),'/procurement/purchase-requests/'+request.id)
        }
        await guarded('uat02c2b2-invoice-create-ui',sp,async()=>{
         await visit(sp,'/procurement/invoices',true,'supply')
         await sp.getByRole('button',{name:'Загрузить счёт',exact:true}).click()
         const modal=sp.getByRole('dialog',{name:'Загрузить счёт (вручную)'})
         await modal.locator('#projectId').fill(title)
         await sp.locator('[data-slot="entity-search-content"]').getByText(title,{exact:true}).click()
         await modal.getByPlaceholder('Выберите поставщика',{exact:true}).fill(supplierName)
         await sp.locator('[data-slot="entity-search-content"]').getByText(supplierName,{exact:true}).click()
         await modal.getByRole('combobox',{name:'Заявка на закупку',exact:true}).click()
         await sp.getByRole('option',{name:request.number,exact:true}).click()
         await modal.locator('#invoiceNumber').fill(invoiceNumber)
         await modal.getByRole('button',{name:'Добавить',exact:true}).click()
         assert.equal(await modal.getByPlaceholder('Наименование',{exact:true}).count(),2)
         for(let i=0;i<expectedLines.length;i++){
          const f=expectedLines[i]
          await modal.getByPlaceholder('Наименование',{exact:true}).nth(i).fill(f.name)
          await modal.getByPlaceholder('Кол-во',{exact:true}).nth(i).fill(String(f.quantity))
          await modal.getByPlaceholder('Цена',{exact:true}).nth(i).fill(String(f.price/100))
         }
         invoice=await action(sp,'/api/invoices','POST',()=>modal.getByRole('button',{name:'Создать счёт',exact:true}).click(),201)
         assert.ok(invoice?.id)
         report.uat02c2b2.entities.invoiceId=invoice.id
         const stored=await snapInvoice()
         assert.equal(stored.items.length,2)
         const expected=expectedLines.map(f=>({id:stored.items.find(i=>i.name===f.name).id,name:f.name,quantity:f.quantity,price:f.price,bomItemId:null,isMatch:false})).sort((a,b)=>a.name.localeCompare(b.name))
         report.uat02c2b2.entities.invoiceItemIds=expected.map(x=>x.id)
         evidence3('invoice-created',{id:invoice.id,projectId,supplierId:supplier.id,purchaseRequestId:request.id,invoiceNumber,status:'received',totalKopecks:7900000,items:expected},stored)
         const related=await readAs(director,'/api/invoices?purchaseRequestId='+request.id)
         assert.deepEqual(related.map(i=>i.id),[invoice.id])
         await modal.waitFor({state:'hidden'})
         await sp.getByRole('link',{name:invoiceNumber,exact:true}).waitFor({state:'visible'})
         await pic(sp,'invoice-created')
        })
        await guarded('uat02c2b2-invoice-match-ui',sp,async()=>{
         await sp.getByRole('link',{name:invoiceNumber,exact:true}).click()
         await sp.waitForURL(u=>u.pathname==='/procurement/invoices/'+invoice.id)
         const before=await snapInvoice()
         await assertInvoiceUI(sp,before)
         // The 10-sheet line cannot be matched to the 40-hinge PR line.
         // Exercise the real UI rejection, then verify no persisted change.
         const first=expectedLines[0],wrong=expectedLines[1]
         assert.notEqual(first.quantity,wrong.quantity)
         const wrongItem=before.items.find(i=>i.name===first.name)
         // Exercise the real native browser select scoped to the invoice row.
         // Compare DOM option labels literally, not via a regular expression.
         const choose=async(item,target,status)=>{
          const row=sp.getByRole('table',{name:'Позиции счёта',exact:true}).locator('tbody tr[data-invoice-item-id="'+item.id+'"]')
          const select=row.getByRole('combobox',{name:'Сопоставление позиции '+item.name,exact:true})
          await select.waitFor({state:'visible'})
          assert.equal(await select.count(),1)
          assert.equal(await select.evaluate(el=>el.tagName),'SELECT')
          const options=await select.locator('option').evaluateAll(elements=>elements.map(el=>({label:el.label,value:el.value,disabled:el.disabled||!!el.closest('optgroup')?.disabled})))
          const matches=options.filter(option=>option.label===target.name)
          assert.deepEqual(matches,[{label:target.name,value:target.bomItemId,disabled:false}])
          const route='/api/invoices/items/'+item.id+'/match'
          const [response,selected]=await Promise.all([
           sp.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()==='POST'),
           select.selectOption({label:target.name})
          ])
          assert.deepEqual(selected,[target.bomItemId])
          assert.equal(response.status(),status,route+' '+await response.text())
          assert.equal(response.request().postDataJSON().bomItemId,target.bomItemId)
          // Re-resolve the exact row/combobox after response and rerender.
          const expectedValue=status===200?target.bomItemId:item.bomItemId??'__none__'
          await waitForSelectValue(select,expectedValue,{enabled:true})
          assert.equal(await select.inputValue(),expectedValue)
          assert.equal(await select.isEnabled(),true)
         }
         await choose(wrongItem,wrong,409)
         await sp.getByText('Количество счёта не совпадает с заявкой.',{exact:true}).waitFor({state:'visible'})
         evidence3('invoice-wrong-quantity-rejected',before,await snapInvoice())
         await pic(sp,'invoice-wrong-quantity-rejected')
         for(const f of expectedLines){
          const item=before.items.find(i=>i.name===f.name)
          await choose(item,f,200)
          const saved=await snapInvoice()
          const actual=saved.items.find(i=>i.id===item.id)
          assert.equal(actual.bomItemId,f.bomItemId)
          assert.equal(actual.isMatch,true)
          evidence3('invoice-match-'+item.id,{id:item.id,bomItemId:f.bomItemId,isMatch:true,quantity:f.quantity,price:f.price},{id:actual.id,bomItemId:actual.bomItemId,isMatch:actual.isMatch,quantity:actual.quantity,price:actual.price})
         }
         await action(sp,'/api/invoices/'+invoice.id+'/recompute','POST',()=>sp.getByRole('button',{name:'Пересчитать статус',exact:true}).click(),200)
         const expected=expectedLines.map(f=>({id:before.items.find(i=>i.name===f.name).id,name:f.name,quantity:f.quantity,price:f.price,bomItemId:f.bomItemId,isMatch:true})).sort((a,b)=>a.name.localeCompare(b.name))
         const after=await snapInvoice()
         evidence3('invoice-verified',{...before,status:'verified',items:expected},after)
         await sp.getByText('Сверка позиций (2/2 сопоставлено)',{exact:true}).waitFor({state:'visible'})
         await assertInvoiceUI(sp,after)
         await pic(sp,'invoice-verified')
        })
        await guarded('uat02c2b2-invoice-approve-ui',dp,async()=>{
         await visit(dp,'/procurement/invoices/'+invoice.id,true,'director')
         const before=await snapInvoice()
         assert.equal(before.status,'verified')
         await action(dp,'/api/invoices/'+invoice.id+'/approve','POST',()=>dp.getByRole('button',{name:'Одобрить',exact:true}).click(),200)
         const after=await snapInvoice()
         evidence3('invoice-approved',{...before,status:'approved'},after)
         const history=approvalSnapshot()
         assert.equal(history.invoice.status,'approved')
         assert.equal(kopecks(history.invoice.totalAmount),7900000)
         assert.equal(history.invoice.paidAt,null)
         assert.deepEqual(history.approvals,[])
         assert.equal(history.audit.length,1)
         const audit=history.audit[0]
         assert.equal(audit.action,'approve_reconciliation')
         assert.equal(audit.userId,director.user.id)
         assert.deepEqual(audit.changes,{from:'verified',to:'approved',beforeAmount:79000,amount:79000})
         assert.ok(audit.createdAt)
         report.uat02c2b2.approvalHistory={afterReconciliation:history}
         const readiness=await readAs(director,'/api/invoices/'+invoice.id)
         assert.equal(readiness.paymentReadiness.state,'missing')
         await dp.locator('[data-payment-readiness="missing"]').waitFor({state:'visible'})
         assert.equal(await dp.getByRole('button',{name:'Оплатить',exact:true}).isDisabled(),true)
         await dp.getByRole('heading',{name:new RegExp(invoiceNumber)}).getByText('Одобрен',{exact:true}).waitFor({state:'visible'})
         await assertInvoiceUI(dp,after)
         await pic(dp,'invoice-approved')
        })
        await guarded('uat02c2b2-delivery-create-ui',sp,async()=>{
         await visit(sp,'/procurement/deliveries',true,'supply')
         await sp.getByRole('button',{name:'Новая поставка',exact:true}).click()
         const modal=sp.getByRole('dialog',{name:'Новая поставка'})
         await modal.getByText('Выберите счёт',{exact:true}).click()
         await sp.getByRole('option',{name:invoiceNumber,exact:true}).click()
         await modal.locator('#from').fill('Склад поставщика УАТ')
         await modal.locator('#to').fill('Производство УАТ')
         await modal.locator('#carrier').fill('Перевозчик УАТ')
         await modal.locator('#tracking').fill(tracking)
         await modal.locator('#cost').fill('0')
         delivery=await action(sp,'/api/deliveries','POST',()=>modal.getByRole('button',{name:'Создать поставку',exact:true}).click(),201)
         assert.ok(delivery?.id)
         report.uat02c2b2.entities.deliveryId=delivery.id
         const d=await readAs(director,'/api/deliveries/'+delivery.id)
         evidence3('delivery-created',{id:delivery.id,projectId,supplierId:supplier.id,invoiceId:invoice.id,status:'pending',trackingNumber:tracking,costKopecks:0,actualDate:null},{id:d.id,projectId:d.projectId,supplierId:d.supplierId,invoiceId:d.invoiceId,status:d.status,trackingNumber:d.trackingNumber,costKopecks:kopecks(d.cost),actualDate:d.actualDate??null})
         await modal.waitFor({state:'hidden'})
         await sp.getByRole('link',{name:tracking,exact:true}).waitFor({state:'visible'})
         await pic(sp,'delivery-created')
        })
        await guarded('uat02c2b2-delivery-receipt-ui',sp,async()=>{
         const route='/api/deliveries/'+delivery.id
         await sp.getByRole('link',{name:tracking,exact:true}).click()
         await sp.waitForURL(u=>u.pathname==='/procurement/deliveries/'+delivery.id)
         for(const [status,label] of [['shipped','Отгружена'],['in_transit','В пути'],['delivered','Доставлена']]){
          await sp.getByText('Выберите статус',{exact:true}).click()
          await sp.getByRole('option',{name:label,exact:true}).click()
          await action(sp,route+'/status','PATCH',()=>sp.getByRole('button',{name:'Применить',exact:true}).click(),200)
          const d=await readAs(director,route)
          if(status==='delivered'){assert.ok(d.actualDate);report.uat02c2b2.receivedAt=d.actualDate}
          else assert.equal(d.actualDate,null)
          evidence3('delivery-'+status,{id:delivery.id,projectId,supplierId:supplier.id,invoiceId:invoice.id,status,actualDate:status==='delivered'?d.actualDate:null},{id:d.id,projectId:d.projectId,supplierId:d.supplierId,invoiceId:d.invoiceId,status:d.status,actualDate:d.actualDate??null})
          const db=dbState()
          assert.equal(db.movements.length,status==='delivered'?2:0)
          assert.deepEqual(db.reservations,[])
          await sp.getByRole('heading',{name:/Поставка/}).getByText(label,{exact:true}).waitFor({state:'visible'})
          await pic(sp,'delivery-'+status)
         }
         await sp.getByText('Поставка доставлена — склад обновлён автоматически.',{exact:true}).waitFor({state:'visible'})
         const history=approvalSnapshot()
         assert.deepEqual(history,report.uat02c2b2.approvalHistory.afterReconciliation)
         report.uat02c2b2.approvalHistory.afterReceipt=history
        })
        let stockIds=[]
        const reconcileStock=async()=>{
         const bill=await snapInvoice(),state=dbState(),pr=await readAs(director,prRoot)
         const purchaseLines=await readAs(director,prRoot+'/items')
         assert.equal(pr.status,'closed')
         assert.deepEqual(purchaseLines.map(i=>i.itemStatus),['received','received'])
         assert.deepEqual(state.reservations,[])
         assert.equal(state.movements.length,2)
         assert.equal(bill.totalKopecks,7900000)
         const cards=[]
         for(const f of expectedLines){
          const found=(await readAs(supply,'/api/warehouse?search='+encodeURIComponent(f.article))).filter(i=>i.article===f.article)
          assert.equal(found.length,1)
          const card=await readAs(director,'/api/warehouse/'+found[0].id)
          const movement=state.movements.filter(m=>m.bomItemId===f.bomItemId)
          assert.equal(movement.length,1)
          const tx=movement[0],line=bill.items.find(i=>i.bomItemId===f.bomItemId)
          assert.ok(tx.id&&tx.createdAt)
          assert.equal(card.transactions.filter(m=>m.id===tx.id).length,1)
          const expected={article:f.article,name:f.name,unit:f.unit,quantity:f.quantity,reservedQty:0,availableQty:f.quantity,movement:{warehouseItemId:card.id,projectId,bomItemId:f.bomItemId,purchaseRequestItemId:f.purchaseItemId,deliveryId:delivery.id,deliveryInvoiceItemId:line.id,type:'in',quantity:f.quantity,unitCost:null}}
          const actual={article:card.article,name:card.name,unit:card.unit,quantity:Number(card.quantity),reservedQty:Number(card.reservedQty),availableQty:Number(card.availableQty),movement:{warehouseItemId:tx.warehouseItemId,projectId:tx.projectId,bomItemId:tx.bomItemId,purchaseRequestItemId:tx.purchaseRequestItemId,deliveryId:tx.deliveryId,deliveryInvoiceItemId:tx.deliveryInvoiceItemId,type:tx.type,quantity:Number(tx.quantity),unitCost:tx.unitCost}}
          evidence3('warehouse-'+f.article,expected,actual)
          cards.push({id:card.id,name:card.name,article:card.article,transactionId:tx.id,createdAt:tx.createdAt,quantity:card.quantity,reservedQty:card.reservedQty,availableQty:card.availableQty})
         }
         return {cards,state,pr,purchaseLines,bill}
        }
        await guarded('uat02c2b2-warehouse-reconcile-ui',sp,async()=>{
         const before=await reconcileStock()
         stockIds=before.cards.map(x=>x.id)
         report.uat02c2b2.stock=before.cards
         for(const card of before.cards){
          await visit(sp,'/procurement/warehouse/'+card.id,true,'supply')
          await sp.getByRole('heading',{name:card.name,exact:true}).waitFor({state:'visible'})
          await sp.getByText('История операций',{exact:true}).waitFor({state:'visible'})
          await sp.getByRole('row').filter({has:sp.getByText('Приём',{exact:true})}).getByRole('cell',{name:String(card.quantity),exact:true}).waitFor({state:'visible'})
          await pic(sp,'warehouse-'+card.article)
         }
        })
        await guarded('uat02c2b2-receipt-replay-negative',p,async()=>{
         // Negative probes only; the business receipt was performed by UI.
         const before=await reconcileStock()
         const probes=await Promise.all([
          manager.context.request.patch(origin+'/api/deliveries/'+delivery.id+'/status',{data:{status:'delivered'}}),
          ...expectedLines.map(f=>manager.context.request.patch(origin+'/api/purchase-requests/items/'+f.purchaseItemId+'/receive',{data:{}}))
         ])
         for(const response of probes){assert.equal(response.status(),409);assert.equal(Object.hasOwn(await response.json(),'data'),false)}
         const after=await reconcileStock()
         assert.deepEqual(after,before)
         evidence3('receipt-replay',{statuses:[409,409,409],movementCount:2,reservationCount:0},{statuses:probes.map(r=>r.status()),movementCount:after.state.movements.length,reservationCount:after.state.reservations.length})
        })
        report.uat02c2b2.state=report.results.length===196&&report.results.every(x=>x.status==='pass')?'passed':'failed'

        report.uat02d1={state:'blocked',reason:'all 196 prior cases must pass',transitions:[],access:[],entities:{}}
        if(report.results.length===196&&report.uat02c2b2.state==='passed'&&report.results.every(x=>x.status==='pass')){
         report.uat02d1.state='started'
         const ap=admin.page
         const productionTitle='Наряд корпуса кухни '+stamp
         const productionRoute=projectRoute+'/productions'
         const stagesExpected=[
          ['ZAKAZ_MATERIALOV','Заказ материалов'],['POSTUPLENIE','Поступление на склад'],
          ['RASKROY','Раскрой'],['POLIROVKA','Полировка'],['KONTROL_KACHESTVA','Контроль качества'],
          ['UPAKOVKA','Упаковка'],['DOSTAVKA','Доставка'],['MONTAZH','Монтаж']
         ]
         const evidence4=(step,expected,actual)=>{
          report.uat02d1.transitions.push({step,at:new Date().toISOString(),entityIds:{projectId,...report.uat02c2b2.entities,...report.uat02d1.entities},expected,actual})
          assert.deepEqual(actual,expected,step)
         }
         const shot=(page,name)=>page.screenshot({path:path.join(out,'uat02d1-'+name+'.png'),animations:'disabled'})
         let prod,stageRows=[]
         const root=()=>'/api/productions/'+prod.id
         const card=page=>page.locator('[data-production-id="'+prod.id+'"]')
         const stageRow=(page,id)=>card(page).locator('[data-production-stage-id="'+id+'"]')
         const readProduction=()=>readAs(director,root())
         const readStages=()=>readAs(director,root()+'/stages')
         const dateOnly=value=>value?String(value).slice(0,10):null
         const plannedStart=new Date().toISOString().slice(0,10)
         const plannedEnd=new Date(Date.now()+7*86400000).toISOString().slice(0,10)
         const stockBefore=dbState()
         assert.equal(stockBefore.movements.length,2)
         await guarded('uat02d1-production-create-ui',sp,async()=>{
          assert.deepEqual(await readAs(director,productionRoute),[])
          await visit(sp,'/projects/'+projectId,true,'supply')
          await sp.locator('#order-production').getByRole('button',{name:'Добавить наряд',exact:true}).click()
          const modal=sp.getByRole('dialog',{name:'Производственный наряд'})
          await modal.locator('#production-title').fill(productionTitle)
          await modal.locator('#partner').fill(supplierName)
          await sp.locator('[data-slot="entity-search-content"]').getByText(supplierName,{exact:true}).click()
          await modal.locator('#plannedStartDate').fill(plannedStart)
          await modal.locator('#plannedEndDate').fill(plannedEnd)
          await modal.locator('#notes').fill('Контрольный наряд из наших материалов')
          prod=await action(sp,productionRoute,'POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
          assert.ok(prod.id)
          report.uat02d1.entities.productionId=prod.id
          const d=await readProduction()
          stageRows=await readStages()
          report.uat02d1.entities.stageIds=stageRows.map(s=>s.id)
          evidence4('production-created',{id:prod.id,projectId,title:productionTitle,partnerId:supplier.id,type:'PLATE',materialMode:'our_materials',status:'planning',progress:0,plannedStart,plannedEnd,materialsReceivedAt:null,actualStartDate:null,actualEndDate:null,stages:stagesExpected.map(([code,name],i)=>({code,name,order:i+1,status:'pending',assigneeId:null}))},{id:d.id,projectId:d.projectId,title:d.title,partnerId:d.partnerId,type:d.type,materialMode:d.materialMode,status:d.status,progress:d.progress,plannedStart:dateOnly(d.plannedStartDate),plannedEnd:dateOnly(d.plannedEndDate),materialsReceivedAt:d.materialsReceivedAt,actualStartDate:d.actualStartDate,actualEndDate:d.actualEndDate,stages:stageRows.map(s=>({code:s.code,name:s.name,order:s.order,status:s.status,assigneeId:s.assigneeId}))})
          assert.deepEqual(d.ProductionStage,stageRows)
          assert.deepEqual((await readAs(director,productionRoute)).map(x=>x.id),[prod.id])
          await modal.waitFor({state:'hidden'})
          await card(sp).getByRole('heading',{name:productionTitle,exact:true}).waitFor({state:'visible'})
          assert.equal(await card(sp).getByRole('button',{name:'Запустить производство',exact:true}).isEnabled(),false)
          await card(sp).scrollIntoViewIfNeeded()
          await shot(sp,'created')
         })
         if(report.results.every(x=>x.status==='pass')){
          for(const role of [...Object.keys(roles),'foreign_manager']){
           const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
           await check('uat03-production-scope-'+role,actor?.page,async()=>{
            const read=['admin','director','manager_designer','technologist','supply'].includes(role)
            const manage=['admin','director','manager_designer','supply'].includes(role)
            const section=role!=='accountant'&&role!=='storekeeper'
            const readStatus=read?200:section?404:403
            const missingRead=section?404:403
            const writeStatus=role==='foreign_manager'?404:403
            const checks=[]
            report.uat02d1.access.push({role,checks})
            const prior=await readProduction(),priorStages=await readStages()
            const probe=async(method,route,status,data)=>{
             const r=await actor.context.request.fetch(origin+route,{method,...(data===undefined?{}:{data})})
             const body=await r.json()
             checks.push({method,route,expected:status,actual:r.status(),hasData:Object.hasOwn(body,'data')})
             assert.equal(r.status(),status,role+' '+method+' '+route+' '+JSON.stringify(body))
             if(status!==200)assert.equal(Object.hasOwn(body,'data'),false)
             return body
            }
            const absentProject='/api/projects/'+randomUUID()+'/productions',absentProduction='/api/productions/'+randomUUID(),stage='/api/stages/'+stageRows[0].id,absentStage='/api/stages/'+randomUUID()
            for(const [route,absent] of [[productionRoute,absentProject],[root(),absentProduction],[root()+'/stages',absentProduction+'/stages'],[stage,absentStage]]){
             const existing=await probe('GET',route,readStatus)
             const missing=await probe('GET',absent,missingRead)
             if(!read)assert.deepEqual(existing,missing)
            }
            const mailStatus=read?200:404
            const mail=await probe('GET',root()+'/mail',mailStatus)
            const missingMail=await probe('GET',absentProduction+'/mail',404)
            if(!read)assert.deepEqual(mail,missingMail)
            const writes=[['POST',productionRoute,absentProject,{title:'Запрещённый наряд'}],['PATCH',root(),absentProduction,{notes:'forbidden'}],['DELETE',root(),absentProduction,undefined],['POST',root()+'/stages',absentProduction+'/stages',{code:'forbidden',name:'Forbidden',order:99}]]
            for(const [method,route,absent,data] of writes){
             const missing=await probe(method,absent,manage?404:writeStatus,data)
             if(!manage)assert.deepEqual(await probe(method,route,writeStatus,data),missing)
            }
            for(const [method,data] of [['PATCH',{notes:'forbidden'}],['DELETE',undefined]]){
             const missing=await probe(method,absentStage,role==='admin'?404:403,data)
             if(role!=='admin')assert.deepEqual(await probe(method,stage,403,data),missing)
            }
            assert.deepEqual(await readProduction(),prior)
            assert.deepEqual(await readStages(),priorStages)
           })
          }
         }
         await guarded('uat02d1-material-confirm-and-start-ui',sp,async()=>{
          await visit(sp,'/projects/'+projectId,true,'supply')
          const c=card(sp)
          await c.getByRole('heading',{name:productionTitle,exact:true}).waitFor({state:'visible'})
          assert.equal(await c.getByRole('button',{name:'Запустить производство',exact:true}).isEnabled(),false)
          // Negative-only API probe verifies backend guard, then real UI action.
          const prior=await readProduction()
          const denied=await supply.context.request.patch(origin+root(),{data:{status:'active'}})
          assert.equal(denied.status(),409)
          assert.deepEqual(await readProduction(),prior)
          await action(sp,root(),'PATCH',()=>c.getByRole('button',{name:'Материалы доставлены',exact:true}).click(),200)
          const received=await readProduction()
          assert.ok(received.materialsReceivedAt)
          evidence4('material-confirmation',{status:'planning',progress:0,actualStartDate:null,materialsReceivedAt:received.materialsReceivedAt},{status:received.status,progress:received.progress,actualStartDate:received.actualStartDate,materialsReceivedAt:received.materialsReceivedAt})
          await c.getByRole('button',{name:'Запустить производство',exact:true}).click({trial:true})
          await shot(sp,'materials-confirmed')
          await action(sp,root(),'PATCH',()=>c.getByRole('button',{name:'Запустить производство',exact:true}).click(),200)
          const active=await readProduction()
          assert.ok(active.actualStartDate&&new Date(active.actualStartDate)>=new Date(received.materialsReceivedAt))
          evidence4('production-started',{id:prod.id,status:'active',progress:0,actualStartDate:active.actualStartDate,actualEndDate:null},{id:active.id,status:active.status,progress:active.progress,actualStartDate:active.actualStartDate,actualEndDate:active.actualEndDate})
          await c.getByRole('button',{name:'Отметить готовность',exact:true}).waitFor({state:'visible'})
          await shot(sp,'started')
         })
         await guarded('uat02d1-assign-stage-ui',ap,async()=>{
          await visit(ap,'/projects/'+projectId,true,'admin')
          await card(ap).getByText('Этапы наряда',{exact:true}).click()
          const first=stageRows[2]
          const row=stageRow(ap,first.id)
          await row.getByPlaceholder('Выберите исполнителя',{exact:true}).fill('UAT technologist')
          await ap.locator('[data-slot="entity-search-content"]').getByText('UAT technologist',{exact:true}).click()
          await action(ap,'/api/stages/'+first.id,'PATCH',()=>row.getByRole('button',{name:'Сохранить исполнителя',exact:true}).click(),200)
          const d=await readAs(director,'/api/stages/'+first.id)
          evidence4('production-stage-assigned',{id:first.id,productionId:prod.id,assigneeId:tech.user.id,status:'pending',completedAt:null},{id:d.id,productionId:d.productionId,assigneeId:d.assigneeId,status:d.status,completedAt:d.completedAt})
          await row.getByRole('button',{name:'Сохранить исполнителя',exact:true}).waitFor({state:'visible'})
          await shot(ap,'stage-assigned')
         })
         await guarded('uat02d1-production-stages-ui',ap,async()=>{
          // Six manufacturing stages only. Delivery and installation are
          // distinct downstream operations; do not mark them done prematurely.
          for(const stage of stageRows.slice(0,6)){
           const row=stageRow(ap,stage.id)
           await action(ap,'/api/stages/'+stage.id,'PATCH',()=>row.getByRole('button',{name:'Начать этап',exact:true}).click(),200)
           const active=await readAs(director,'/api/stages/'+stage.id)
           evidence4('stage-start-'+stage.code,{id:stage.id,productionId:prod.id,status:'active',completedAt:null},{id:active.id,productionId:active.productionId,status:active.status,completedAt:active.completedAt})
           await action(ap,'/api/stages/'+stage.id,'PATCH',()=>row.getByRole('button',{name:'Завершить этап',exact:true}).click(),200)
           const done=await readAs(director,'/api/stages/'+stage.id)
           assert.ok(done.completedAt&&new Date(done.completedAt)>=new Date(active.updatedAt))
           evidence4('stage-complete-'+stage.code,{id:stage.id,productionId:prod.id,status:'completed',completedAt:done.completedAt},{id:done.id,productionId:done.productionId,status:done.status,completedAt:done.completedAt})
           await row.getByText('Завершён',{exact:true}).waitFor({state:'visible'})
          }
          evidence4('manufacturing-stages',Array.from({length:8},(_,i)=>i<6?'completed':'pending'),(await readStages()).map(s=>s.status))
          await shot(ap,'manufacturing-stages')
         })
         await guarded('uat02d1-progress-and-complete-ui',sp,async()=>{
          await visit(sp,'/projects/'+projectId,true,'supply')
          const c=card(sp)
          const input=c.getByRole('spinbutton',{name:'Прогресс наряда, %'})
          await input.fill('75')
          await action(sp,root(),'PATCH',()=>c.getByRole('button',{name:'Сохранить прогресс',exact:true}).click(),200)
          const progress=await readProduction()
          evidence4('production-progress',{status:'active',progress:75,actualEndDate:null},{status:progress.status,progress:progress.progress,actualEndDate:progress.actualEndDate})
          await c.getByText('75%',{exact:true}).waitFor({state:'visible'})
          await shot(sp,'progress-75')
          await action(sp,root(),'PATCH',()=>c.getByRole('button',{name:'Отметить готовность',exact:true}).click(),200)
          const done=await readProduction()
          assert.ok(done.actualEndDate&&new Date(done.actualEndDate)>=new Date(done.actualStartDate))
          evidence4('production-ready',{id:prod.id,projectId,status:'completed',progress:100,actualStartDate:progress.actualStartDate,actualEndDate:done.actualEndDate,stageStatuses:Array.from({length:8},(_,i)=>i<6?'completed':'pending')},{id:done.id,projectId:done.projectId,status:done.status,progress:done.progress,actualStartDate:done.actualStartDate,actualEndDate:done.actualEndDate,stageStatuses:done.ProductionStage.map(s=>s.status)})
          await c.getByText('100%',{exact:true}).waitFor({state:'visible'})
          await c.getByText('Завершено',{exact:true}).waitFor({state:'visible'})
          await shot(sp,'ready')
          const replay=await supply.context.request.patch(origin+root(),{data:{status:'active'}})
          assert.equal(replay.status(),409)
          assert.deepEqual(await readProduction(),done)
          assert.deepEqual(dbState(),stockBefore)
          report.uat02d1.materialsClassification='Material delivery confirmation is not inventory consumption. No warehouse issue or actual material cost is claimed; delivery and installation production stages remain pending under existing readiness policy.'
         })
         report.uat02d1.state=report.results.length===210&&report.results.every(x=>x.status==='pass')?'passed':'failed'

         report.uat02d2a={state:'blocked',reason:'all 210 prior cases must pass',transitions:[],access:[],entities:{productionId:prod?.id}}
         if(report.results.length===210&&report.uat02d1.state==='passed'&&report.results.every(x=>x.status==='pass')){
          report.uat02d2a.state='started'
          const evidence5=(step,expected,actual)=>{
           report.uat02d2a.transitions.push({step,at:new Date().toISOString(),entityIds:{projectId,productionId:prod.id,...report.uat02d2a.entities},expected,actual})
           assert.deepEqual(actual,expected,step)
          }
          const stock=report.uat02c2b2.stock
          const lines=expectedLines.map(f=>({...f,stockId:stock.find(s=>s.article===f.article).id}))
          const txRoute=f=>'/api/warehouse/'+f.stockId+'/transactions'
          const stockSnapshot=async()=>{
           const cards=[]
           for(const f of lines){
            const d=await readAs(director,'/api/warehouse/'+f.stockId)
            cards.push({id:d.id,quantity:Number(d.quantity),reservedQty:Number(d.reservedQty),availableQty:Number(d.availableQty)})
           }
           return {cards,db:dbState(),production:await readProduction(),finances:await readAs(director,projectRoute+'/finances')}
          }
          const initial=await stockSnapshot()
          assert.equal(initial.db.movements.length,2)
          const ids=[]
          for(const [index,f] of lines.entries()){
           await guarded('uat02d2a-bom-issue-ui-'+index,sp,async()=>{
            const before=await stockSnapshot()
            await visit(sp,'/projects/'+projectId,true,'supply')
            const row=sp.locator('[data-bom-item-id="'+f.bomItemId+'"]')
            await row.getByRole('button',{name:'Списать со склада',exact:true}).click()
            const modal=sp.getByRole('dialog',{name:'Списать материал на заказ'})
            const stockSelect=modal.getByRole('combobox',{name:'Складская позиция'})
            await waitForSelectValue(stockSelect,f.stockId)
            assert.equal(await stockSelect.inputValue(),f.stockId)
            const order=modal.getByRole('combobox',{name:'Производственный наряд',exact:true})
            await order.selectOption({label:productionTitle})
            assert.equal(await order.inputValue(),prod.id)
            await modal.getByRole('spinbutton',{name:'Количество к списанию (свой резерв используется первым)'}).fill(String(f.quantity))
            await shot(sp,'issue-form-'+index)
            const tx=await action(sp,txRoute(f),'POST',()=>modal.getByRole('button',{name:'Подтвердить списание',exact:true}).click(),201)
            assert.ok(tx.id&&tx.createdAt)
            ids.push(tx.id)
            report.uat02d2a.entities.issueIds=[...ids]
            const after=await stockSnapshot(),stored=after.db.movements.find(m=>m.id===tx.id)
            assert.ok(stored)
            const actual={warehouseItemId:stored.warehouseItemId,projectId:stored.projectId,bomItemId:stored.bomItemId,productionId:stored.productionId,type:stored.type,quantity:Number(stored.quantity),unitCost:kopecks(stored.unitCost),totalCost:kopecks(stored.unitCost)*Number(stored.quantity)}
            evidence5('issue-'+f.article,{warehouseItemId:f.stockId,projectId,bomItemId:f.bomItemId,productionId:prod.id,type:'out',quantity:f.quantity,unitCost:f.price,totalCost:f.quantity*f.price},actual)
            assert.deepEqual(after.cards,before.cards.map(c=>c.id===f.stockId?{...c,quantity:0,availableQty:0}:c))
            assert.deepEqual(after.db.reservations,before.db.reservations)
            assert.equal(after.db.movements.length,before.db.movements.length+1)
            assert.deepEqual(after.production,before.production)
            await modal.waitFor({state:'hidden'})
            await visit(sp,'/procurement/warehouse/'+f.stockId,true,'supply')
            await sp.getByRole('row').filter({has:sp.getByText('Расход',{exact:true})}).getByRole('cell',{name:String(f.quantity),exact:true}).waitFor({state:'visible'})
            await shot(sp,'issue-stock-'+index)
           })
          }
          await guarded('uat02d2a-issue-oracle-and-replay',p,async()=>{
           const before=await stockSnapshot()
           const issued=before.db.movements.filter(m=>m.type==='out')
           assert.equal(issued.length,2)
           evidence5('material-cost',{totalKopecks:7900000,quantities:[10,40],balance:[0,0],reserved:[0,0],available:[0,0],unpaidInvoiceKopecks:7900000,expenseDoubleCountKopecks:0},{totalKopecks:issued.reduce((n,m)=>n+kopecks(m.unitCost)*Number(m.quantity),0),quantities:lines.map(f=>issued.find(m=>m.bomItemId===f.bomItemId).quantity),balance:before.cards.map(c=>c.quantity),reserved:before.cards.map(c=>c.reservedQty),available:before.cards.map(c=>c.availableQty),unpaidInvoiceKopecks:kopecks(before.finances.payable),expenseDoubleCountKopecks:kopecks(before.finances.result.expenseBreakdown.warehouseMaterials)})
           assert.deepEqual(before.finances.result,initial.finances.result)
           const probes=await Promise.all(lines.flatMap(f=>[
            manager.context.request.post(origin+txRoute(f),{data:{type:'out',quantity:1,bomItemId:f.bomItemId,productionId:prod.id}}),
            manager.context.request.post(origin+txRoute(f),{data:{type:'out',quantity:f.quantity,bomItemId:f.bomItemId,productionId:prod.id}})
           ]))
           for(const r of probes){assert.equal(r.status(),409);assert.equal(Object.hasOwn(await r.json(),'data'),false)}
           assert.deepEqual(await stockSnapshot(),before)
           evidence5('issue-replay',[409,409,409,409],probes.map(r=>r.status()))
           const wrongCard=await manager.context.request.post(origin+txRoute(lines[0]),{data:{type:'out',quantity:1,bomItemId:lines[1].bomItemId,productionId:prod.id}})
           assert.equal(wrongCard.status(),409)
           const badProduction=await manager.context.request.post(origin+txRoute(lines[0]),{data:{type:'out',quantity:1,bomItemId:lines[0].bomItemId,productionId:randomUUID()}})
           assert.equal(badProduction.status(),404)
           assert.deepEqual(await stockSnapshot(),before)
           report.uat02d2a.costPolicy='Warehouse out stores BOM unit cost; supplier invoice covers same quantities in financial result, remains payable until payment. No duplicate expense and no assertion of final profit yet.'
          })
          if(report.results.every(x=>x.status==='pass')){
           for(const role of [...Object.keys(roles),'foreign_manager']){
            const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
            await check('uat03-production-issue-'+role,actor?.page,async()=>{
             const before=await stockSnapshot()
             const allowed=['admin','director','manager_designer','technologist','supply'].includes(role)
             const status=allowed?409:role==='foreign_manager'?404:403
             const missingStatus=allowed||role==='foreign_manager'?404:403
             const f=lines[0],checks=[]
             report.uat02d2a.access.push({role,checks})
             const probe=async(bomItemId,expected)=>{
              const r=await actor.context.request.post(origin+txRoute(f),{data:{type:'out',quantity:1,bomItemId,productionId:prod.id}})
              const body=await r.json()
              checks.push({route:txRoute(f),bomItemId,expected,actual:r.status(),hasData:Object.hasOwn(body,'data')})
              assert.equal(r.status(),expected,role+' '+JSON.stringify(body))
              assert.equal(Object.hasOwn(body,'data'),false)
              return body
             }
             const real=await probe(f.bomItemId,status),missing=await probe(randomUUID(),missingStatus)
             if(!allowed)assert.deepEqual(real,missing)
             assert.deepEqual(await stockSnapshot(),before)
            })
           }
          }
          report.uat02d2a.state=report.results.length===222&&report.results.every(x=>x.status==='pass')?'passed':'failed'

          report.uat02d2b1={state:'blocked',reason:'all 222 prior cases must pass',transitions:[],access:[],entities:{}}
          if(report.results.length===222&&report.uat02d2a.state==='passed'&&report.results.every(x=>x.status==='pass')){
           report.uat02d2b1.state='started'
           const installer=actors.get('installer'),owner=manager.page
           const installRoute=projectRoute+'/installations',actRoute=projectRoute+'/acceptance-act'
           const finRoute=projectRoute+'/finances',closeRoute=projectRoute+'/closure-readiness'
           const finalId=report.uat02b.paymentIds.final
           const evidence6=(step,expected,actual)=>{
            report.uat02d2b1.transitions.push({step,at:new Date().toISOString(),entityIds:{projectId,productionId:prod.id,...report.uat02d2b1.entities},expected,actual})
            assert.deepEqual(actual,expected,step)
           }
           const picture=(page,name)=>page.screenshot({path:path.join(out,'uat02d2b1-'+name+'.png'),animations:'disabled'})
           const readClose=()=>readAs(director,closeRoute)
           const flags=r=>Object.fromEntries(r.conditions.map(c=>[c.key,c.met]))
           const readProject=()=>readAs(director,projectRoute)
           const readFin=()=>readAs(director,finRoute)
           const readTx=()=>readAs(director,'/api/transactions?projectId='+projectId)
           let inst,act
           const installRoot=()=>'/api/installations/'+inst.id
           const installCard=page=>page.locator('[data-installation-id="'+inst.id+'"]')
           const savedInstall=()=>readAs(director,installRoot())
           const snapshot=async()=>({project:await readProject(),installations:await readAs(director,installRoute),act:await readAs(director,actRoute),finances:await readFin(),stock:dbState(),production:await readProduction()})
           const initial=await snapshot()
           assert.deepEqual(initial.installations,[])
           assert.equal(initial.act,null)
           assert.equal(initial.project.status,'active')
           const date=new Date().toISOString().slice(0,10)
           const installCost=20000,advance=6000
           await guarded('uat02d2b1-installation-create-ui',owner,async()=>{
            await visit(owner,'/projects/'+projectId,true,'manager_designer')
            await owner.locator('#order-installation').getByRole('button',{name:'Добавить заход',exact:true}).click()
            const modal=owner.getByRole('dialog',{name:'Новый заход на монтаж',exact:true})
            await modal.locator('#installation-worker').fill('UAT installer')
            await owner.locator('[data-slot="entity-search-content"]').getByText('UAT installer',{exact:true}).click()
            await modal.locator('#plannedDate').fill(date)
            await modal.locator('#advancePercent').fill('30')
            await modal.locator('#advanceAmount').fill(String(advance))
            await modal.locator('#cost').fill(String(installCost))
            await modal.locator('#notes').fill('Контрольный монтаж кухни УАТ')
            inst=await action(owner,installRoute,'POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
            assert.ok(inst.id)
            report.uat02d2b1.entities.installationId=inst.id
            const d=await savedInstall()
            assert.equal(d.InstallationWorker.length,1)
            const w=d.InstallationWorker[0]
            assert.ok(w.id)
            report.uat02d2b1.entities.workerLinkId=w.id
            evidence6('installation-created',{id:inst.id,projectId,number:1,status:'planned',date,advancePercent:30,advanceKopecks:600000,costKopecks:2000000,start:null,end:null,worker:{id:w.id,installationId:inst.id,userId:installer.user.id}},{id:d.id,projectId:d.projectId,number:d.number,status:d.status,date:String(d.plannedStartDate).slice(0,10),advancePercent:Number(d.advancePercent),advanceKopecks:kopecks(d.advanceAmount),costKopecks:kopecks(d.cost),start:d.actualStartDate,end:d.actualEndDate,worker:{id:w.id,installationId:w.installationId,userId:w.userId}})
            await modal.waitFor({state:'hidden'})
            await installCard(owner).getByText('UAT installer',{exact:true}).waitFor({state:'visible'})
            await installCard(owner).scrollIntoViewIfNeeded()
            await picture(owner,'installation-planned')
           })
           await guarded('uat02d2b1-installation-unpaid-closure-block-ui',owner,async()=>{
            const before=await snapshot(),readiness=await readClose()
            assert.equal(readiness.ready,false)
            const f=flags(readiness)
            evidence6('pre-installation-closure',{contract_signed:true,stages_completed:false,work_completed:false,act_signed:false,client_paid:false,supplier_invoices_paid:false,designer_bonus_paid:false},f)
            await action(owner,installRoot()+'/status','PATCH',()=>installCard(owner).getByRole('button',{name:'Начать',exact:true}).click(),409)
            await installCard(owner).getByRole('alert').getByText('Остаток оплаты по заказу ещё не получен.',{exact:true}).waitFor({state:'visible'})
            await picture(owner,'installation-payment-block')
            // The local AlertDialog wrapper uses Base UI Dialog primitives.
            // Its popup has the accessible role "dialog", not "alertdialog".
            const trigger=owner.getByRole('button',{name:'Закрыть заказ',exact:true})
            assert.equal(await trigger.count(),1)
            assert.equal(await trigger.isEnabled(),true)
            const readinessResponse=owner.waitForResponse(r=>new URL(r.url()).pathname===closeRoute&&r.request().method()==='GET')
            await trigger.click()
            const response=await readinessResponse
            assert.equal(response.status(),200)
            const uiReadiness=(await response.json()).data
            assert.deepEqual(uiReadiness,readiness)
            const modal=owner.getByRole('dialog',{name:'Закрыть заказ?',exact:true})
            await modal.waitFor({state:'visible'})
            assert.equal(await modal.count(),1)
            assert.equal(await modal.getAttribute('data-slot'),'alert-dialog-content')
            await modal.getByText('Завершите отмеченные этапы и проверьте оплаты перед закрытием.',{exact:true}).waitFor({state:'visible'})
            const rows=modal.locator('[data-closure-condition]')
            assert.equal(readiness.conditions.length,7)
            assert.equal(await rows.count(),7)
            assert.deepEqual(await rows.evaluateAll(elements=>elements.map(el=>el.getAttribute('data-closure-condition'))),readiness.conditions.map(c=>c.key))
            const rendered=[]
            for(const condition of readiness.conditions){
             const row=modal.locator('[data-closure-condition="'+condition.key+'"]')
             const label=row.locator('[data-closure-label]')
             const detail=row.locator('[data-closure-detail]')
             assert.equal(await row.count(),1)
             assert.equal(await label.count(),1)
             assert.equal(await detail.count(),1)
             await label.waitFor({state:'visible'})
             await detail.waitFor({state:'visible'})
             const actual={key:await row.getAttribute('data-closure-condition'),label:(await label.innerText()).trim(),detail:(await detail.innerText()).trim(),met:await row.getAttribute('data-met')}
             assert.deepEqual(actual,{key:condition.key,label:condition.label,detail:condition.detail,met:String(condition.met)})
             rendered.push(actual)
            }
            report.uat02d2b1.closureRenderedConditions=rendered
            const confirm=modal.getByRole('button',{name:'Закрыть заказ',exact:true})
            assert.equal(await confirm.count(),1)
            const disabled=await confirm.isDisabled()
            assert.equal(disabled,true)
            const buttonState=await confirm.evaluate(el=>({disabled:el.hasAttribute('disabled'),ariaDisabled:el.getAttribute('aria-disabled')}))
            assert.ok(buttonState.disabled||buttonState.ariaDisabled==='true')
            await picture(owner,'closure-block')
            await modal.getByRole('button',{name:'Отмена',exact:true}).click()
            await modal.waitFor({state:'hidden'})
            const reject=await manager.context.request.post(origin+projectRoute+'/complete',{data:{}})
            assert.equal(reject.status(),409)
            const refusal=await reject.json()
            assert.equal(Object.hasOwn(refusal,'data'),false)
            assert.ok(refusal.message.includes('Невыполненные условия закрытия'))
            for(const condition of readiness.conditions.filter(c=>!c.met))assert.ok(refusal.message.includes(condition.label),condition.label)
            const after=await snapshot()
            assert.deepEqual(after,before)
            assert.deepEqual(await readClose(),readiness)
            evidence6('closure-block-ui-api',{ready:false,confirmDisabled:true,status:409,unchanged:true},{ready:uiReadiness.ready,confirmDisabled:disabled,status:reject.status(),unchanged:true})
            report.uat02d2b1.closureBlock={buttonState,refusal,readiness:uiReadiness}
           })
           await guarded('uat02d2b1-final-payment-ui',dp,async()=>{
            await visit(dp,'/projects/'+projectId,true,'director')
            const stage=dp.locator('[data-project-payment-id="'+finalId+'"]')
            await stage.getByRole('button',{name:'Платёж',exact:true}).click()
            const modal=dp.getByRole('dialog',{name:'Зафиксировать платёж',exact:true})
            assert.equal(kopecks(await modal.locator('#pay-amount').inputValue()),13386000)
            await modal.locator('#pay-amount').fill('133860')
            await action(dp,'/api/project-payments/'+finalId+'/record','POST',()=>modal.getByRole('button',{name:'Зафиксировать',exact:true}).click(),201)
            await modal.waitFor({state:'hidden'})
            const stages=await readAs(director,projectRoute+'/payments'),payment=stages.find(x=>x.id===finalId)
            const transactions=await readTx(),tx=transactions.find(x=>x.id===payment.transactionId)
            assert.ok(payment.receivedAt&&tx?.id)
            report.uat02d2b1.entities.finalPaymentId=finalId
            report.uat02d2b1.entities.finalTransactionId=tx.id
            const coverage=await readAs(director,projectRoute+'/payments/coverage'),fin=await readFin()
            evidence6('final-payment',{stageId:finalId,status:'paid',planned:13386000,received:13386000,txId:payment.transactionId,projectId,actor:director.user.id,amount:13386000,type:'income',statusTx:'confirmed',method:'bank',totalReceived:44620000,receivable:0,fullyPaid:true,incomeCount:2},{stageId:payment.id,status:payment.status,planned:kopecks(payment.plannedAmount),received:kopecks(payment.receivedAmount),txId:tx.id,projectId:tx.projectId,actor:tx.createdBy,amount:kopecks(tx.amount),type:tx.type,statusTx:tx.status,method:tx.paymentMethod,totalReceived:kopecks(fin.received),receivable:kopecks(fin.receivable),fullyPaid:coverage.fullyPaid,incomeCount:transactions.filter(x=>x.type==='income').length})
            await stage.getByText('Оплачено',{exact:true}).waitFor({state:'visible'})
            await picture(dp,'final-payment')
           })
           await guarded('uat02d2b1-installation-start-complete-ui',owner,async()=>{
            await visit(owner,'/projects/'+projectId,true,'manager_designer')
            const c=installCard(owner)
            await action(owner,installRoot()+'/status','PATCH',()=>c.getByRole('button',{name:'Начать',exact:true}).click(),200)
            const active=await savedInstall()
            assert.ok(active.actualStartDate)
            evidence6('installation-start',{id:inst.id,projectId,status:'started',start:active.actualStartDate,end:null},{id:active.id,projectId:active.projectId,status:active.status,start:active.actualStartDate,end:active.actualEndDate})
            await c.getByRole('button',{name:'Завершить',exact:true}).waitFor({state:'visible'})
            assert.equal(flags(await readClose()).work_completed,false)
            await picture(owner,'installation-started')
            await action(owner,installRoot()+'/status','PATCH',()=>c.getByRole('button',{name:'Завершить',exact:true}).click(),200)
            const done=await savedInstall()
            assert.ok(done.actualEndDate&&new Date(done.actualEndDate)>=new Date(done.actualStartDate))
            evidence6('installation-completed',{id:inst.id,projectId,status:'completed',start:active.actualStartDate,end:done.actualEndDate,cost:2000000,worker:installer.user.id},{id:done.id,projectId:done.projectId,status:done.status,start:done.actualStartDate,end:done.actualEndDate,cost:kopecks(done.cost),worker:done.InstallationWorker[0].userId})
            await c.getByText('Завершён',{exact:true}).waitFor({state:'visible'})
            await picture(owner,'installation-completed')
            assert.equal(flags(await readClose()).work_completed,true)
            assert.equal((await readClose()).ready,false)
            const replay=await manager.context.request.patch(origin+installRoot()+'/status',{data:{status:'completed'}})
            assert.equal(replay.status(),409)
            assert.deepEqual(await savedInstall(),done)
           })
           await guarded('uat02d2b1-act-create-sign-ui',owner,async()=>{
            await visit(owner,'/projects/'+projectId,true,'manager_designer')
            await owner.getByRole('button',{name:'Создать акт приёмки',exact:true}).waitFor({state:'visible'})
            act=await action(owner,actRoute,'POST',()=>owner.getByRole('button',{name:'Создать акт приёмки',exact:true}).click(),201)
            assert.ok(act.id)
            report.uat02d2b1.entities.actId=act.id
            const draft=await readAs(director,actRoute)
            evidence6('act-draft',{id:act.id,projectId,status:'draft',number:1,signerType:'individual',signedAt:null,signedById:null},{id:draft.id,projectId:draft.projectId,status:draft.status,number:draft.number,signerType:draft.signerType,signedAt:draft.signedAt,signedById:draft.signedById})
            await owner.getByRole('button',{name:'Подписать акт',exact:true}).click()
            const modal=owner.getByRole('dialog',{name:'Подписать акт приёмки',exact:true})
            await action(owner,'/api/acceptance-acts/'+act.id+'/sign','PATCH',()=>modal.getByRole('button',{name:'Подписать',exact:true}).click(),200)
            const signed=await readAs(director,actRoute)
            assert.ok(signed.signedAt)
            evidence6('act-signed-status',{id:act.id,projectId,status:'signed',signerType:'individual',signMethod:'paper',actor:manager.user.id,signedAt:signed.signedAt,actFileId:null},{id:signed.id,projectId:signed.projectId,status:signed.status,signerType:signed.signerType,signMethod:signed.signMethod,actor:signed.signedById,signedAt:signed.signedAt,actFileId:signed.actFileId})
            await modal.waitFor({state:'hidden'})
            await picture(owner,'act-signed')
            assert.equal(flags(await readClose()).act_signed,true)
            assert.equal((await readClose()).ready,false)
            report.uat02d2b1.signatureScope='Recorded paper-signature status by authorized project owner; no physical paper, qualified e-signature or installer UI signature.'
           })
           await guarded('uat02d2b1-supplier-payment-and-bonus-ui',dp,async()=>{
            await visit(dp,'/procurement/invoices/'+invoice.id,true,'director')
            const before=await readFin()
            assert.equal(kopecks(before.payable),7900000)
            const history=report.uat02c2b2.approvalHistory
            history.beforePayment=approvalSnapshot()
            assert.deepEqual(history.beforePayment,history.afterReceipt)
            const invoiceApi='/api/invoices/'+invoice.id
            const payRoute=invoiceApi+'/pay'
            const payButton=dp.getByRole('button',{name:'Оплатить',exact:true})
            const expectBlocked=async(state)=>{
             await dp.locator('[data-payment-readiness="'+state+'"]').waitFor({state:'visible'})
             assert.equal(await payButton.count(),1)
             assert.equal(await payButton.isDisabled(),true)
             const prior=approvalSnapshot(),txs=await readTx()
             const rejected=await director.context.request.post(origin+payRoute,{data:{}})
             assert.equal(rejected.status(),409)
             const body=await rejected.json()
             assert.equal(body.message,'Требуется действующее согласование полной суммы счёта.')
             assert.equal(Object.hasOwn(body,'data'),false)
             assert.deepEqual(approvalSnapshot(),prior)
             assert.deepEqual(await readTx(),txs)
             assert.deepEqual(await readFin(),before)
             evidence6('payment-blocked-'+state,{state,disabled:true,status:409},{state:(await readAs(director,invoiceApi)).paymentReadiness.state,disabled:await payButton.isDisabled(),status:rejected.status()})
            }
            await expectBlocked('missing')
            await picture(dp,'payment-approval-missing')
            // Create the separate payment approval as supply from the invoice UI.
            await visit(sp,'/procurement/invoices/'+invoice.id,true,'supply')
            await sp.getByRole('button',{name:'Запросить согласование оплаты',exact:true}).click()
            const requestDialog=sp.getByRole('dialog',{name:'Заявка на оплату',exact:true})
            const selected=requestDialog.locator('[data-payment-approval-invoice="'+invoice.id+'"]')
            await selected.waitFor({state:'visible'})
            assert.equal(await selected.count(),1)
            assert.ok((await selected.innerText()).includes(invoiceNumber))
            await requestDialog.locator('#comment').fill('УАТ: согласование полной суммы счёта')
            const paymentApproval=await action(sp,'/api/approvals','POST',()=>requestDialog.getByRole('button',{name:'Отправить на согласование',exact:true}).click(),201)
            assert.ok(paymentApproval.id)
            report.uat02d2b1.entities.paymentApprovalId=paymentApproval.id
            await requestDialog.waitFor({state:'hidden'})
            await sp.locator('[data-payment-readiness="pending"]').waitFor({state:'visible'})
            const pending=approvalSnapshot()
            history.pending=pending
            assert.deepEqual(pending.invoice,history.beforePayment.invoice)
            assert.deepEqual(pending.audit,history.beforePayment.audit)
            assert.equal(pending.approvals.length,1)
            const requestRow=pending.approvals[0]
            assert.match(requestRow.paymentFingerprint,/^[a-f0-9]{64}$/)
            assert.ok(requestRow.requestedAt)
            evidence6('payment-approval-request',{id:paymentApproval.id,entityId:invoice.id,type:'payment',status:'pending',amount:7900000,requestedBy:supply.user.id,decidedBy:null,decidedAt:null},{id:requestRow.id,entityId:requestRow.entityId,type:requestRow.type,status:requestRow.status,amount:kopecks(requestRow.amount),requestedBy:requestRow.requestedBy,decidedBy:requestRow.decidedBy,decidedAt:requestRow.decidedAt})
            await picture(sp,'payment-approval-requested')
            await visit(dp,'/procurement/invoices/'+invoice.id,true,'director')
            await expectBlocked('pending')
            await picture(dp,'payment-approval-pending')
            // Explicit decision on the existing request, not another invoice approve.
            await dp.getByRole('link',{name:'Согласования оплат',exact:true}).click()
            await dp.waitForURL(u=>u.pathname==='/procurement/approvals')
            const approvalLink=dp.locator('a[href="/procurement/approvals/'+paymentApproval.id+'"]')
            await approvalLink.waitFor({state:'visible'})
            assert.equal(await approvalLink.count(),1)
            await approvalLink.click()
            await dp.waitForURL(u=>u.pathname==='/procurement/approvals/'+paymentApproval.id)
            await dp.locator('#comment').fill('УАТ: подтверждаю полную сумму')
            await action(dp,'/api/approvals/'+paymentApproval.id+'/decide','POST',()=>dp.getByRole('button',{name:'Одобрить',exact:true}).click(),200)
            const approved=approvalSnapshot()
            history.approved=approved
            assert.deepEqual(approved.invoice,pending.invoice)
            assert.deepEqual(approved.audit,pending.audit)
            assert.equal(approved.approvals.length,1)
            const decided=approved.approvals[0]
            assert.ok(decided.decidedAt&&new Date(decided.decidedAt)>=new Date(decided.requestedAt))
            evidence6('payment-approval-decision',{id:requestRow.id,entityId:invoice.id,status:'approved',amount:7900000,requestedBy:supply.user.id,requestedAt:requestRow.requestedAt,decidedBy:director.user.id,fingerprint:requestRow.paymentFingerprint},{id:decided.id,entityId:decided.entityId,status:decided.status,amount:kopecks(decided.amount),requestedBy:decided.requestedBy,requestedAt:decided.requestedAt,decidedBy:decided.decidedBy,fingerprint:decided.paymentFingerprint})
            await dp.getByRole('heading',{name:/Заявка/}).getByText('Одобрено',{exact:true}).waitFor({state:'visible'})
            await picture(dp,'payment-approval-approved')
            await visit(dp,'/procurement/invoices/'+invoice.id,true,'director')
            assert.equal((await readAs(director,invoiceApi)).paymentReadiness.state,'ready')
            await dp.locator('[data-payment-readiness="ready"]').waitFor({state:'visible'})
            assert.equal(await payButton.isEnabled(),true)
            await picture(dp,'payment-approval-ready')
            await action(dp,payRoute,'POST',()=>payButton.click(),200)
            history.afterPayment=approvalSnapshot()
            assert.deepEqual(history.afterPayment.approvals,approved.approvals)
            assert.deepEqual(history.afterPayment.audit,approved.audit)
            assert.ok(history.afterPayment.invoice.paidAt)
            const paid=await readAs(director,'/api/invoices/'+invoice.id)
            assert.ok(paid.paidAt)
            const txs=await readTx(),expenses=txs.filter(x=>x.type==='expense'&&x.invoiceId===invoice.id)
            assert.equal(expenses.length,1)
            evidence6('supplier-payment',{invoiceId:invoice.id,amount:7900000,projectId,status:'confirmed',payable:0},{invoiceId:expenses[0].invoiceId,amount:kopecks(expenses[0].amount),projectId:expenses[0].projectId,status:expenses[0].status,payable:kopecks((await readFin()).payable)})
            report.uat02d2b1.entities.invoicePaymentTransactionId=expenses[0].id
            await dp.locator('[data-payment-readiness="paid"]').waitFor({state:'visible'})
            assert.equal(await payButton.isDisabled(),true)
            assert.equal(paid.paymentReadiness.state,'paid')
            await picture(dp,'supplier-paid')
            await visit(dp,'/projects/'+projectId,true,'director')
            const bonus=await readAs(director,projectRoute+'/designer-bonus')
            assert.equal(kopecks(bonus.amount),4462000)
            const bc=dp.getByTestId('project-designer-bonus')
            await action(dp,'/api/designer-bonuses/'+bonus.id+'/mark-paid','PATCH',()=>bc.getByRole('button',{name:'Отметить выплаченным',exact:true}).click(),200)
            const b=await readAs(director,projectRoute+'/designer-bonus')
            assert.ok(b.paidAt)
            evidence6('bonus-paid',{id:bonus.id,amount:4462000,status:'paid'},{id:b.id,amount:kopecks(b.amount),status:b.status})
            await bc.getByText('Выплачен',{exact:true}).waitFor({state:'visible'})
            await picture(dp,'bonus-paid')
           })
           await guarded('uat02d2b1-financial-oracle',dp,async()=>{
            const f=await readFin(),txs=await readTx(),r=f.result,br=r.expenseBreakdown
            const expected={income:44620000,invoice:7900000,installation:2000000,bonus:4462000,warehouseMaterials:0,delivery:0,invoiceFallback:0,expense:14362000,profit:30258000,receivable:0,payable:0,ledger:7900000,cashResult:36720000,stockIn:7900000,stockOut:7900000}
            const actual={income:kopecks(r.income),invoice:txs.filter(t=>t.type==='expense'&&t.invoiceId===invoice.id&&t.status==='confirmed').reduce((n,t)=>n+kopecks(t.amount),0),installation:kopecks(br.installation),bonus:kopecks(br.designerBonus),warehouseMaterials:kopecks(br.warehouseMaterials),delivery:kopecks(br.delivery),invoiceFallback:kopecks(br.invoiceFallback),expense:kopecks(r.expense),profit:kopecks(r.profit),receivable:kopecks(f.receivable),payable:kopecks(f.payable),ledger:kopecks(br.ledger),cashResult:kopecks(f.cashResult),stockIn:await (async()=>{
              const receipts=dbState().movements.filter(t=>t.type==='in')
              const bill=await snapInvoice()
              assert.equal(receipts.length,2)
              return receipts.reduce((n,t)=>{
               const line=bill.items.find(i=>i.id===t.deliveryInvoiceItemId)
               assert.ok(line&&line.bomItemId===t.bomItemId&&line.quantity===Number(t.quantity))
               return n+line.price*Number(t.quantity)
              },0)
             })(),stockOut:dbState().movements.filter(t=>t.type==='out').reduce((n,t)=>n+kopecks(t.unitCost)*Number(t.quantity),0)}
            evidence6('financial-oracle',expected,actual)
            // Existing money.percent contract: integer percentage, Math.round
            // convention, calculated from exact kopeck profit and income.
            const rawMargin=expected.profit/expected.income*100
            const expectedMargin=Math.round(rawMargin)
            assert.equal(expectedMargin,68)
            assert.equal(Number.isInteger(r.margin),true)
            evidence6('financial-margin',{margin:expectedMargin},{margin:r.margin})
            assert.deepEqual(dbState(),initial.stock)
            assert.deepEqual(await readProduction(),initial.production)
            assert.deepEqual(f.invoicePaymentMismatches,[])
            const readiness=await readClose()
            assert.equal(readiness.ready,false)
            assert.equal(flags(readiness).stages_completed,false)
            assert.equal((await readProject()).status,'active')
            report.uat02d2b1.financialOracle={...actual,margin:r.margin,expectedMargin,unroundedMargin:rawMargin,marginPolicy:'Nearest integer percentage, Math.round convention, from exact kopecks',limitations:'Project result includes recorded installation cost and declared bonus payout fallback; cashResult reflects ledger only. Synthetic installation cost 20000, no bank transfer.'}
            await picture(dp,'financial-oracle')
           })

           if(report.results.length===229&&report.results.every(x=>x.status==='pass')){
            const canonical=await snapshot(),bonus=await readAs(director,projectRoute+'/designer-bonus')
            for(const role of [...Object.keys(roles),'foreign_manager']){
             const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
             await check('uat03-installation-act-finance-'+role,actor?.page,async()=>{
              const scope=['admin','director','manager_designer','technologist','supply'].includes(role)
              const section=!['accountant','storekeeper'].includes(role)
              const createInstall=['admin','director','manager_designer','supply'].includes(role)
              const mutateInstall=['admin','manager_designer'].includes(role)
              const statusInstall=['admin','director','manager_designer'].includes(role)
              const readAct=scope||role==='installer'
              const signAct=['admin','director','manager_designer','installer'].includes(role)
              const editAct=['admin','manager_designer'].includes(role)
              const close=['admin','director','manager_designer'].includes(role)
              const finance=['admin','director','manager_designer','supply','accountant'].includes(role)
              const record=['admin','director','accountant'].includes(role)
              const entry={role,checks:[],financialMetadata:null}
              report.uat02d2b1.access.push(entry)
              const probe=async(method,route,status,data)=>{
               const response=await actor.context.request.fetch(origin+route,{method,...(data===undefined?{}:{data})})
               const body=await response.json()
               entry.checks.push({method,route,expected:status,actual:response.status(),hasData:Object.hasOwn(body,'data')})
               assert.equal(response.status(),status,role+' '+method+' '+route+' '+JSON.stringify(body))
               if(status!==200)assert.equal(Object.hasOwn(body,'data'),false)
               return body
              }
              const absentProject='/api/projects/'+randomUUID(),absentInstall='/api/installations/'+randomUUID(),actRoot='/api/acceptance-acts/'+act.id,absentAct='/api/acceptance-acts/'+randomUUID()
              const missing=section?404:403
              for(const [route,absent,allowed] of [[installRoute,absentProject+'/installations',scope],[installRoot(),absentInstall,scope],[actRoute,absentProject+'/acceptance-act',readAct]]){
               const actual=await probe('GET',route,allowed?200:missing)
               const absentBody=await probe('GET',absent,missing)
               if(!allowed)assert.deepEqual(actual,absentBody)
              }
              for(const [method,route,absent,allowed,data,terminal] of [
               ['POST',installRoute,absentProject+'/installations',createInstall,{cost:0},null],
               ['PATCH',installRoot(),absentInstall,mutateInstall,{notes:'forbidden'},null],
               ['DELETE',installRoot(),absentInstall,mutateInstall,undefined,409],
               ['PATCH',installRoot()+'/status',absentInstall+'/status',statusInstall,{status:'completed'},409],
               ['POST',actRoute,absentProject+'/acceptance-act',signAct,{},200],
               ['PATCH',actRoot,absentAct,editAct,{notes:'forbidden'},409],
               ['DELETE',actRoot,absentAct,editAct,undefined,409],
               ['PATCH',actRoot+'/sign',absentAct+'/sign',signAct,{signMethod:'paper'},409]
              ]){
               const absentBody=await probe(method,absent,missing,data)
               if(!allowed)assert.deepEqual(await probe(method,route,missing,data),absentBody)
               else if(terminal!==null)await probe(method,route,terminal,data)
              }
              if(createInstall){
               const reject=await probe('POST',installRoute,404,{cost:0,workerId:tech.user.id})
               assert.equal(reject.message,'Монтажник не найден.')
              }
              const closeMissing=['admin','director'].includes(role)?404:403
              const readReady=await probe('GET',closeRoute,close?200:403)
              const missingReady=await probe('GET',absentProject+'/closure-readiness',closeMissing)
              if(!close)assert.deepEqual(readReady,missingReady)
              await probe('POST',projectRoute+'/complete',close?409:403,{})
              await probe('POST',absentProject+'/complete',closeMissing,{})
              const financeMissing=['admin','director','manager_designer','supply','accountant','foreign_manager'].includes(role)?404:403
              const financeBody=await probe('GET',finRoute,finance?200:financeMissing)
              const missingFin=await probe('GET',absentProject+'/finances',financeMissing)
              if(!finance)assert.deepEqual(financeBody,missingFin)
              for(const [method,route,absent,data,terminal] of [
               ['POST','/api/project-payments/'+finalId+'/record','/api/project-payments/'+randomUUID()+'/record',{amount:1,paymentMethod:'bank'},null],
               ['POST','/api/invoices/'+invoice.id+'/pay','/api/invoices/'+randomUUID()+'/pay',{},409],
               ['PATCH','/api/designer-bonuses/'+bonus.id+'/mark-paid','/api/designer-bonuses/'+randomUUID()+'/mark-paid',{},null]
              ]){
               const missingRecord=await probe(method,absent,record?404:403,data)
               if(!record)assert.deepEqual(await probe(method,route,403,data),missingRecord)
               else if(terminal!==null)await probe(method,route,terminal,data)
              }
              const history=await probe('GET',projectRoute+'/history',scope?200:missing)
              const missingHistory=await probe('GET',absentProject+'/history',missing)
              if(!scope)assert.deepEqual(history,missingHistory)
              if(scope){
               const detail=(await probe('GET',projectRoute,200)).data
               const crm=['admin','director','manager_designer'].includes(role)
               assert.equal(kopecks(detail.contractAmount),44620000)
               assert.equal(detail.marginTarget,canonical.project.marginTarget)
               for(const key of ['deal','contract']){
                assert.ok(detail[key]?.id)
                if(crm)assert.equal(kopecks(detail[key].amount),44620000)
                else assert.deepEqual(Object.keys(detail[key]).sort(),key==='deal'?['id','title']:['id','status','title'])
               }
               entry.financialMetadata={contractAmount:detail.contractAmount,marginTarget:detail.marginTarget,crmNestedFull:crm}
              }
              const list=await probe('GET','/api/projects?search='+encodeURIComponent(title),role==='storekeeper'?403:200)
              if(list.data){
               const row=list.data.find(x=>x.id===projectId)
               assert.equal(!!row,scope||role==='accountant')
               if(row){
                assert.equal(kopecks(row.contractAmount),44620000)
                assert.equal(row.marginTarget,canonical.project.marginTarget)
                assert.equal(Object.hasOwn(row,'deal')||Object.hasOwn(row,'contract'),false)
               }
              }
              assert.deepEqual(await snapshot(),canonical)
             })
            }
           }

           report.uat02d2b1.state=report.results.length===238&&report.results.every(x=>x.status==='pass')?'passed':'failed'

           report.uat02e={state:'blocked',reason:'all 238 prior cases must pass',transitions:[],access:[],entities:{...report.uat02a.entities,...report.uat02d2b1.entities,productionId:prod.id,deliveryId:delivery.id}}
           if(report.results.length===238&&report.uat02d2b1.state==='passed'&&report.results.every(x=>x.status==='pass')){
            report.uat02e.state='started'
            const ev=(step,expected,actual)=>{
             report.uat02e.transitions.push({step,at:new Date().toISOString(),entityIds:report.uat02e.entities,expected,actual})
             assert.deepEqual(actual,expected,step)
            }
            // Compare each related record independently. The delivery detail
            // embeds the mutable parent project; contract embeds the deal.
            // Those two parents have their own exact closure assertions.
            const deliveryRecord=async()=>{
             const {Project,...record}=await readAs(director,'/api/deliveries/'+delivery.id)
             assert.equal(Project.id,projectId)
             return record
            }
            const contractRecord=async()=>{
             const {deal,...record}=await readAs(director,contractRoute)
             assert.equal(deal.id,report.uat02a.entities.dealId)
             return record
            }
            const snap=async()=>({project:await readProject(),finances:await readFin(),transactions:await readTx(),stock:dbState(),production:await readProduction(),installation:await savedInstall(),delivery:await deliveryRecord(),act:await readAs(director,actRoute),contract:await contractRecord(),approvals:approvalSnapshot(),history:await readAs(director,projectRoute+'/history')})
            const prior=await snap(),dealRoute='/api/deals/'+report.uat02a.entities.dealId
            const prodStages=prior.production.ProductionStage
            const stageCodes=['measurement_2','specification','procurement','production','installation','acceptance','closure']
            const stageSnapshot=async()=>(await readProject()).ProjectStage.slice().sort((a,b)=>a.order-b.order)
            const capture=(page,name)=>page.screenshot({path:path.join(out,'uat02e-'+name+'.png'),animations:'disabled'})
            const stageRoot=id=>projectRoute+'/stages/'+id
            const paidFin=prior.finances
            const beforeDeal=await readAs(director,dealRoute)
            let finalState
            await guarded('uat02e-work-evidence-invariant',owner,async()=>{
             const readiness=await readClose()
             assert.equal(readiness.ready,false)
             assert.deepEqual(readiness.conditions.filter(c=>!c.met).map(c=>c.key),['stages_completed'])
             const downstream=prodStages.filter(x=>['DOSTAVKA','MONTAZH'].includes(x.code))
             ev('manufacture-versus-work',{production:'completed',progress:100,internal:['completed','completed','completed','completed','completed','completed'],external:['pending','pending'],externalTimestamps:[null,null],delivery:'delivered',installation:'completed',workCompleted:true,orderClosed:false},{production:prior.production.status,progress:prior.production.progress,internal:prodStages.filter(x=>!['DOSTAVKA','MONTAZH'].includes(x.code)).map(x=>x.status),external:downstream.map(x=>x.status),externalTimestamps:downstream.map(x=>x.completedAt),delivery:prior.delivery.status,installation:prior.installation.status,workCompleted:flags(readiness).work_completed,orderClosed:prior.project.status==='completed'})
             assert.ok(prior.delivery.actualDate&&prior.installation.actualEndDate&&prior.production.actualEndDate)
             report.uat02e.productionPolicy={manufacturingId:prod.id,deliveryId:delivery.id,installationId:inst.id,legacyStages:downstream,scope:'Recorded supplier receipt and completed installation at order level; no separate proof of finished-goods shipment per production. Advisory template rows remain unchanged; open actual delivery/installation blocks closure.'}
             await visit(owner,'/projects/'+projectId,true,'manager_designer')
             const card=owner.locator('[data-production-id="'+prod.id+'"]')
             await card.getByText('Этапы наряда',{exact:true}).click()
             await card.locator('[data-production-external-stages]').waitFor({state:'visible'})
             for(const stage of downstream){
              const row=card.locator('[data-production-stage-id="'+stage.id+'"]')
              await row.getByText('Ожидает',{exact:true}).waitFor({state:'visible'})
              assert.equal(await row.getByRole('button',{name:'Завершить этап',exact:true}).count(),0)
              const response=await admin.context.request.patch(origin+'/api/stages/'+stage.id,{data:{status:'completed'}})
              assert.equal(response.status(),409,await response.text())
             }
             assert.deepEqual(await readProduction(),prior.production)
             await capture(owner,'manufacturing-evidence')
            })
            await guarded('uat02e-project-stage-evidence-ui',owner,async()=>{
             // These are attestations to previously recorded synthetic work,
             // not new physical events or backdated stage completion.
             const measurement=(await readAs(director,'/api/tasks?projectId='+projectId)).find(t=>t.id===report.uat02c1.entities.taskId)
             assert.ok(measurement?.completedAt&&measurement.status==='done'&&measurement.type==='measurement_2'&&measurement.projectId===projectId)
             const spec=await readBom(),pr=await readAs(director,prRoot),purchaseItems=await readAs(director,prRoot+'/items')
             assert.equal(spec.status,'locked')
             assert.equal(pr.status,'closed')
             assert.deepEqual(purchaseItems.map(x=>x.itemStatus),['received','received'])
             assert.equal(prior.stock.movements.filter(x=>x.type==='out').reduce((n,x)=>n+kopecks(x.unitCost)*Number(x.quantity),0),7900000)
             assert.equal(prior.production.status,'completed')
             assert.equal(prior.installation.status,'completed')
             assert.equal(prior.act.status,'signed')
             assert.equal(prior.contract.status,'signed')
             assert.equal(kopecks(paidFin.received),44620000)
             assert.equal(kopecks(paidFin.receivable),0)
             assert.equal(kopecks(paidFin.payable),0)
             assert.ok(prior.approvals.invoice.paidAt)
             const bonus=await readAs(director,projectRoute+'/designer-bonus')
             assert.equal(bonus.status,'paid')
             const basis={measurement_2:{id:measurement.id,status:measurement.status,completedAt:measurement.completedAt},specification:{id:spec.id,status:spec.status,version:spec.version},procurement:{id:pr.id,status:pr.status,deliveryId:delivery.id,invoiceId:invoice.id},production:{id:prod.id,status:prior.production.status,actualEndDate:prior.production.actualEndDate,warehouseIssueIds:prior.stock.movements.filter(x=>x.type==='out').map(x=>x.id)},installation:{id:inst.id,status:prior.installation.status,actualEndDate:prior.installation.actualEndDate},acceptance:{id:act.id,status:prior.act.status,signedAt:prior.act.signedAt},closure:{invoiceId:invoice.id,bonusId:bonus.id,finalPaymentId:finalId,receivable:0,payable:0}}
             report.uat02e.stageBasis=basis
             const stages=await stageSnapshot()
             assert.deepEqual(stages.map(x=>x.code),stageCodes)
             assert.deepEqual(stages.map(x=>x.status),stageCodes.map(()=> 'pending'))
             report.uat02e.entities.projectStageIds=stages.map(x=>x.id)
             await visit(owner,'/projects/'+projectId,true,'manager_designer')
             const stageRows=owner.locator('[data-project-stage-id]')
             await stageRows.first().waitFor({state:'visible'})
             assert.deepEqual(await stageRows.evaluateAll(rows=>rows.map(row=>row.getAttribute('data-project-stage-id'))),stages.map(stage=>stage.id),'scoped detail must render all seven stages in order')
             for(const stage of stages){
              const row=owner.locator('[data-project-stage-id="'+stage.id+'"]')
              assert.equal(await row.count(),1)
              const start=row.getByRole('button',{name:'Начать',exact:true})
              await start.waitFor({state:'visible'})
              await action(owner,stageRoot(stage.id),'PATCH',()=>start.click(),200)
              const active=(await stageSnapshot()).find(x=>x.id===stage.id)
              ev('project-stage-active-'+stage.code,{id:stage.id,code:stage.code,status:'active',completedAt:null},{id:active.id,code:active.code,status:active.status,completedAt:active.completedAt})
              const finish=row.getByRole('button',{name:'Завершить',exact:true})
              await finish.waitFor({state:'visible'})
              await action(owner,stageRoot(stage.id),'PATCH',()=>finish.click(),200)
              const done=(await stageSnapshot()).find(x=>x.id===stage.id)
              assert.ok(done.completedAt)
              ev('project-stage-completed-'+stage.code,{id:stage.id,code:stage.code,status:'completed',completedAt:done.completedAt,basis:basis[stage.code]},{id:done.id,code:done.code,status:done.status,completedAt:done.completedAt,basis:basis[stage.code]})
              await owner.locator('[data-project-stage-id="'+stage.id+'"][data-stage-status="completed"]').waitFor({state:'visible'})
              await capture(owner,'stage-'+stage.code)
              const readiness=await readClose()
              assert.equal(readiness.ready,stage.code==='closure')
              assert.equal((await readProject()).status,'active')
             }
             assert.deepEqual(await readFin(),paidFin)
             assert.deepEqual(await readProduction(),prior.production)
            })
            await guarded('uat02e-close-order-ui',owner,async()=>{
             const ready=await readClose(),before=await snap()
             assert.equal(ready.ready,true)
             assert.equal(ready.conditions.length,7)
             assert.ok(ready.conditions.every(c=>c.met))
             assert.equal(before.project.status,'active')
             assert.equal(before.project.warrantyStartDate,null)
             assert.equal(before.project.warrantyEndDate,null)
             const existingClosure=before.history.filter(x=>x.toStatus==='completed')
             assert.equal(existingClosure.length,0)
             await visit(owner,'/projects/'+projectId,true,'manager_designer')
             const readinessResponse=owner.waitForResponse(r=>new URL(r.url()).pathname===closeRoute&&r.request().method()==='GET')
             await owner.getByRole('button',{name:'Закрыть заказ',exact:true}).click()
             const response=await readinessResponse
             assert.equal(response.status(),200)
             assert.deepEqual((await response.json()).data,ready)
             const modal=owner.getByRole('dialog',{name:'Закрыть заказ?',exact:true})
             await modal.waitFor({state:'visible'})
             await modal.locator('[data-closure-condition="contract_signed"]').waitFor({state:'visible'})
             assert.equal(await modal.locator('[data-closure-condition]').count(),7)
             for(const c of ready.conditions){
              const row=modal.locator('[data-closure-condition="'+c.key+'"]')
              assert.equal(await row.count(),1)
              assert.equal(await row.getAttribute('data-met'),'true')
              assert.equal((await row.locator('[data-closure-label]').innerText()).trim(),c.label)
              assert.equal((await row.locator('[data-closure-detail]').innerText()).trim(),c.detail)
             }
             const confirm=modal.getByRole('button',{name:'Закрыть заказ',exact:true})
             assert.equal(await confirm.isEnabled(),true)
             await capture(owner,'ready-to-close')
             const completed=await action(owner,projectRoute+'/complete','POST',()=>confirm.click(),200)
             await modal.waitFor({state:'hidden'})
             await owner.locator('[data-order-warranty]').waitFor({state:'visible'})
             const after=await snap(),actualDeal=await readAs(director,dealRoute)
             const wonStage=actualDeal.DealStage??actualDeal.stage
             assert.ok(wonStage?.isWonStage===true,'deal must remain on won stage')
             assert.ok(actualDeal.closedAt&&actualDeal.actualCloseDate)
             assert.equal(actualDeal.projectId,projectId)
             assert.equal(actualDeal.lossReason,null)
             assert.equal(completed.deal.id,actualDeal.id)
             assert.equal(completed.deal.stageId,actualDeal.stageId)
             assert.ok(after.project.completedAt)
             const warrantyEnd=new Date(after.project.completedAt)
             warrantyEnd.setUTCFullYear(warrantyEnd.getUTCFullYear()+2)
             const closeHistory=after.history.filter(x=>x.toStatus==='completed')
             assert.equal(closeHistory.length,1)
             assert.ok(closeHistory[0].id&&closeHistory[0].changedAt)
             ev('order-closed',{id:projectId,status:'completed',completedAt:after.project.completedAt,warrantyStart:after.project.completedAt,warrantyEnd:warrantyEnd.toISOString(),warrantyNotes:'2 года; фурнитура — по гарантии производителя',historyActor:manager.user.id,historyFrom:'active',historyTo:'completed',historyTime:after.project.completedAt,dealId:beforeDeal.id,dealStageId:actualDeal.stageId,dealWon:true,actId:act.id,actStatus:'signed',contractId,contractStatus:'signed'},{id:after.project.id,status:after.project.status,completedAt:completed.project.completedAt,warrantyStart:after.project.warrantyStartDate,warrantyEnd:after.project.warrantyEndDate,warrantyNotes:after.project.warrantyNotes,historyActor:closeHistory[0].changedById,historyFrom:closeHistory[0].fromStatus,historyTo:closeHistory[0].toStatus,historyTime:closeHistory[0].changedAt,dealId:actualDeal.id,dealStageId:completed.deal.stageId,dealWon:wonStage.isWonStage,actId:after.act.id,actStatus:after.act.status,contractId:after.contract.id,contractStatus:after.contract.status})
             if(beforeDeal.stageId===actualDeal.stageId){
              assert.equal(actualDeal.closedAt,beforeDeal.closedAt)
              assert.equal(actualDeal.actualCloseDate,beforeDeal.actualCloseDate)
             }
             report.uat02e.dealClosure={before:{stageId:beforeDeal.stageId,closedAt:beforeDeal.closedAt,actualCloseDate:beforeDeal.actualCloseDate},after:{stageId:actualDeal.stageId,closedAt:actualDeal.closedAt,actualCloseDate:actualDeal.actualCloseDate},alreadyWon:beforeDeal.stageId===actualDeal.stageId}
             assert.deepEqual(after.finances,paidFin)
             for(const key of ['transactions','stock','production','installation','delivery','act','contract','approvals'])assert.deepEqual(after[key],before[key],key+' changed during closure')
             assert.deepEqual(after.project.ProjectStage,before.project.ProjectStage)
             assert.equal(await owner.getByRole('button',{name:'Закрыть заказ',exact:true}).count(),0)
             assert.equal(await owner.locator('[data-project-stage-id]').getByRole('button',{name:'Начать',exact:true}).count(),0)
             await owner.locator('[data-order-warranty]').getByText('На гарантии',{exact:true}).waitFor({state:'visible'})
             await capture(owner,'closed-warranty')
             report.uat02e.documents={contractId,contractStatus:after.contract.status,signedFileId:after.contract.signedFileId??null,acceptanceActId:act.id,actStatus:after.act.status,actFileId:after.act.actFileId??null,signMethod:after.act.signMethod,scope:'Status evidence; no physical or qualified e-signature file was created.'}
             finalState={...after,deal:actualDeal}
            })
            await guarded('uat02e-post-close-immutability',dp,async()=>{
             assert.ok(finalState)
             const probes=[
              [director,'POST',projectRoute+'/complete',{}],
              [manager,'PATCH',projectRoute,{status:'active'}],
              [director,'PATCH',projectRoute,{contractAmount:1}],
              [manager,'PATCH',stageRoot(finalState.project.ProjectStage[0].id),{status:'blocked'}],
              [supply,'POST',projectRoute+'/productions',{title:'Запрещённый новый наряд'}],
              [supply,'PATCH','/api/productions/'+prod.id,{notes:'Запрещённое изменение'}],
              [supply,'POST','/api/productions/'+prod.id+'/mail',{action:'confirm-date',date:'2099-06-20'}],
              [manager,'POST',installRoute,{cost:0}],
              [manager,'PATCH',installRoot(),{cost:1}],
              [supply,'POST','/api/deliveries',{projectId,supplierId:supplier.id,cost:0}],
              [manager,'PATCH','/api/acceptance-acts/'+act.id,{notes:'Запрещённое изменение'}],
              [manager,'PATCH','/api/acceptance-acts/'+act.id+'/sign',{signMethod:'paper'}],
              [director,'POST','/api/project-payments/'+finalId+'/record',{amount:1,paymentMethod:'bank'}],
              [director,'POST','/api/invoices/'+invoice.id+'/pay',{}]
             ]
             const rejected=[]
             for(const [actor,method,route,data] of probes){
              const response=await actor.context.request.fetch(origin+route,{method,data})
              const body=await response.json()
              assert.equal(response.status(),409,method+' '+route+' '+JSON.stringify(body))
              assert.equal(Object.hasOwn(body,'data'),false)
              rejected.push({method,route,expected:409,actual:response.status(),message:body.message})
             }
             assert.deepEqual({...await snap(),deal:await readAs(director,dealRoute)},finalState)
             report.uat02e.postClose=rejected
             ev('closed-financial-oracle',{received:44620000,expense:14362000,profit:30258000,margin:68,receivable:0,payable:0,ledgerCashResult:36720000},{received:kopecks(finalState.finances.received),expense:kopecks(finalState.finances.result.expense),profit:kopecks(finalState.finances.result.profit),margin:finalState.finances.result.margin,receivable:kopecks(finalState.finances.receivable),payable:kopecks(finalState.finances.payable),ledgerCashResult:kopecks(finalState.finances.cashResult)})
             await visit(dp,'/projects/'+projectId,true,'director')
             await capture(dp,'closed-finance')
            })
            if(report.results.every(x=>x.status==='pass')){
             for(const role of [...Object.keys(roles),'foreign_manager']){
              const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
              await check('uat03-closed-order-'+role,actor?.page,async()=>{
               const readScope=['admin','director','manager_designer','technologist','supply'].includes(role)
               const section=!['accountant','storekeeper'].includes(role)
               const edit=['admin','director','manager_designer'].includes(role)
               const crm=edit
               const actRead=readScope||role==='installer'
               const absentProject='/api/projects/'+randomUUID(),absentContract='/api/contracts/'+randomUUID()
               const stageId=finalState.project.ProjectStage[0].id,absentStage=randomUUID()
               const row={role,checks:[]}
               report.uat02e.access.push(row)
               const probe=async(method,route,expected,data)=>{
                const response=await actor.context.request.fetch(origin+route,{method,...(data===undefined?{}:{data})})
                const body=await response.json()
                row.checks.push({method,route,expected,actual:response.status(),hasData:Object.hasOwn(body,'data')})
                assert.equal(response.status(),expected,role+' '+method+' '+route+' '+JSON.stringify(body))
                if(expected!==200)assert.equal(Object.hasOwn(body,'data'),false)
                return body
               }
               const missing=section?404:403
               for(const [real,absent,allowed] of [[projectRoute,absentProject,readScope],[projectRoute+'/history',absentProject+'/history',readScope],[actRoute,absentProject+'/acceptance-act',actRead]]){
                const result=await probe('GET',real,allowed?200:missing)
                const nonexistent=await probe('GET',absent,missing)
                if(!allowed)assert.deepEqual(result,nonexistent)
                if(real===projectRoute&&allowed){
                 const p=result.data
                 assert.equal(p.status,'completed')
                 assert.equal(p.warrantyStartDate,finalState.project.warrantyStartDate)
                 assert.equal(p.warrantyEndDate,finalState.project.warrantyEndDate)
                 assert.equal(p.ProjectStage.length,7)
                 assert.ok(p.ProjectStage.every(s=>s.status==='completed'&&s.completedAt))
                 assert.equal(kopecks(p.contractAmount),44620000)
                 if(!crm)assert.deepEqual(Object.keys(p.contract).sort(),['id','status','title'])
                }
               }
               for(const [real,absent] of [[contractRoute,absentContract],[contractRoute+'/versions',absentContract+'/versions']]){
                const deny=role==='foreign_manager'?404:403
                const result=await probe('GET',real,crm?200:deny)
                const nonexistent=await probe('GET',absent,crm||role==='foreign_manager'?404:403)
                if(!crm)assert.deepEqual(result,nonexistent)
               }
               for(const [real,absent,data] of [[projectRoute,absentProject,{status:'active'}],[stageRoot(stageId),absentProject+'/stages/'+stageId,{status:'blocked'}]]){
                const result=await probe('PATCH',real,edit?409:missing,data)
                const nonexistent=await probe('PATCH',absent,missing,data)
                if(!edit)assert.deepEqual(result,nonexistent)
               }
               await probe('PATCH',stageRoot(absentStage),missing,{status:'blocked'})
               const closeMissing=['admin','director'].includes(role)?404:403
               const result=await probe('POST',projectRoute+'/complete',edit?409:403,{})
               const nonexistent=await probe('POST',absentProject+'/complete',closeMissing,{})
               if(!edit)assert.deepEqual(result,nonexistent)
               if(readScope){
                await visit(actor.page,'/projects/'+projectId,true,role)
                await actor.page.locator('[data-order-warranty]').waitFor({state:'visible'})
                const rows=actor.page.locator('[data-project-stage-id]')
                assert.equal(await rows.count(),7)
                assert.equal(await actor.page.locator('[data-project-stage-id][data-stage-status="completed"]').count(),7)
                assert.equal(await actor.page.getByRole('button',{name:'Закрыть заказ',exact:true}).count(),0)
                assert.equal(await actor.page.locator('[data-project-stage-id]').getByRole('button',{name:'Начать',exact:true}).count(),0)
                assert.equal(await actor.page.locator('[data-project-stage-id]').getByRole('button',{name:'Завершить',exact:true}).count(),0)
                await capture(actor.page,'role-'+role)
               }
               assert.deepEqual({...await snap(),deal:await readAs(director,dealRoute)},finalState)
              })
             }
            }
            report.uat02e.state=report.results.length===251&&report.results.every(x=>x.status==='pass')?'passed':'failed'
           }

          }

         }

        }

       }

      }


     }

    }

   }
  }
 }
 if(report.results.length===251&&report.uat02e?.state==='passed'&&report.results.every(x=>x.status==='pass')){
  await runMultiSupplier({origin,out,report,check,visit,makeBomWorkbook,actors,admin,manager,foreign,roles,stamp,surname})
 }
 if(report.results.length===284&&report.uat02f?.state==='passed'&&report.results.every(x=>x.status==='pass')){
  await runMultiSupplier({origin,out,report,check,visit,makeBomWorkbook,actors,admin,manager,foreign,roles,stamp:stamp+'-R',surname,exception:true})
 }
 if(report.results.length===327&&report.uat04?.state==='passed'&&report.results.every(x=>x.status==='pass')){
  report.baselineObservations=report.observations.map(o=>({...o}))
  await runLoad({origin,out,report,check,visit,makeBomWorkbook,actors,admin,manager,foreign,roles,stamp,surname,browser,runMultiSupplier})
 }
 if(report.results.length===347&&report.uat06?.integrity==='pass'&&report.results.every(x=>x.status==='pass')){
  await runUX({origin,out,report,check,browser,actors,admin,manager})
 }
 // Additional isolated ChangeOrder security/integrity cases; run only after all 383 pass.
 if(report.results.length===383&&report.results.every(x=>x.status==='pass')){
  const fixture=report.uat06.tiers[0].fixture
  const projectId=fixture.projectId,contractId=fixture.contractId
  const collection='/api/projects/'+projectId+'/change-orders',url='/projects/'+projectId
  const director=actors.get('director'),p=manager.page
  const scope=report.changeOrderSecurity={state:'started',projectId,contractId,steps:[],planned:6}
  const missingProject='/api/projects/'+randomUUID()+'/change-orders',missingDetail='/api/change-orders/'+randomUUID()
  const call=async(actor,method,route,expected,data)=>{
   const response=await actor.context.request.fetch(origin+route,{method,...(data===undefined?{}:{data})})
   const body=await response.json()
   scope.steps.push({actor:actor.user.id,method,route,expected,actual:response.status(),hasData:Object.hasOwn(body,'data')})
   assert.equal(response.status(),expected,method+' '+route+' '+JSON.stringify(body))
   if(expected>=400)assert.equal(Object.hasOwn(body,'data'),false)
   return body
  }
  const read=async(route)=>(await call(director,'GET',route,200)).data
  const capture=async(page,key)=>{
   await page.screenshot({path:path.join(out,'change-order-'+key+'.png'),animations:'disabled'})
   await fs.writeFile(path.join(out,'change-order-'+key+'.html'),await page.content())
  }
  const db=()=>{
   const container=process.env.CRM_UAT_POSTGRES_CONTAINER
   assert.ok(container&&/^[a-f0-9]{12,64}$/.test(container))
   assert.match(projectId,/^[a-f0-9-]{36}$/)
   const sql=`BEGIN READ ONLY; SELECT json_build_object('orders',(SELECT coalesce(json_agg(c),'[]'::json) FROM (SELECT * FROM "ChangeOrder" WHERE "projectId"='${projectId}' ORDER BY id)c),'audit',(SELECT coalesce(json_agg(a),'[]'::json) FROM (SELECT * FROM "AuditLog" WHERE "entityType"='change_order' AND (changes->'before'->>'projectId'='${projectId}' OR changes->'after'->>'projectId'='${projectId}') ORDER BY "createdAt",id)a)); COMMIT;`
   return JSON.parse(execFileSync('docker',['exec',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','crm_uat','-c',sql],{encoding:'utf8'}).trim())
  }
  const uiCreate=async(page,title,amount)=>{
   await page.goto(origin+url,{waitUntil:'domcontentloaded'})
   const create=page.getByRole('button',{name:'Добавить доп. работу',exact:true})
   await create.click()
   const modal=page.getByRole('dialog',{name:'Новая доп. работа'})
   await modal.getByLabel('Название *',{exact:true}).fill(title)
   await modal.getByLabel('Сумма (₽) *',{exact:true}).fill(String(amount))
   const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===collection&&r.request().method()==='POST'),modal.getByRole('button',{name:'Создать',exact:true}).click()])
   assert.equal(response.status(),201,await response.text())
   const row=(await response.json()).data
   await modal.waitFor({state:'hidden'})
   await page.locator('[data-change-order-id="'+row.id+'"]').waitFor()
   return row
  }
  const rowLocator=(page,id)=>page.locator('[data-change-order-id="'+id+'"]')
  const baseline=await db()
  let original,extra=[]
  await check('change-order-ui-create',p,async()=>{
   const title='УАТ дополнительная работа '+stamp
   original=await uiCreate(p,title,1234)
   const detail='/api/change-orders/'+original.id
   const stored=await read(detail)
   assert.equal(stored.projectId,projectId);assert.equal(stored.contractId,contractId);assert.equal(stored.title,title)
   assert.equal(Number(stored.amount),1234);assert.equal(stored.status,'draft')
   assert.deepEqual(Object.keys(stored.Contract).sort(),['id','number','title'])
   const after=db();assert.equal(after.orders.length,baseline.orders.length+1)
   const audit=after.audit.filter(x=>x.entityId===original.id)
   assert.equal(audit.length,1);assert.equal(audit[0].userId,manager.user.id);assert.equal(audit[0].action,'create')
   assert.equal(audit[0].changes.before,null);assert.equal(audit[0].changes.after.amount,'1234.00')
   await capture(p,'created')
  })
  await check('change-order-scoped-access',p,async()=>{
   assert.ok(original?.id)
   const detail='/api/change-orders/'+original.id,prior=db()
   for(const role of [...Object.keys(roles),'foreign_manager']){
    const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
    const section=!['accountant','storekeeper'].includes(role)
    const readable=['admin','director','manager_designer','technologist','supply'].includes(role)
    const writable=['admin','manager_designer'].includes(role)
    const absent=section?404:403
    for(const [real,missing] of [[collection,missingProject],[detail,missingDetail]]){
     const result=await call(actor,'GET',real,readable?200:absent)
     const notFound=await call(actor,'GET',missing,absent)
     if(!readable)assert.deepEqual(result,notFound)
     else if(real===collection)assert.ok(result.data.some(x=>x.id===original.id))
     else assert.equal(result.data.id,original.id)
    }
    const create={title:'DENIED',amount:1}
    const patch={title:'DENIED'}
    for(const [method,real,missing,data] of [['POST',collection,missingProject,create],['PATCH',detail,missingDetail,patch],['DELETE',detail,missingDetail,undefined]]){
     const notFound=await call(actor,method,missing,absent,data)
     if(!writable)assert.deepEqual(await call(actor,method,real,absent,data),notFound)
    }
   }
   assert.deepEqual(db(),prior)
   // Real project page for an authorized global reader: no write controls.
   const reader=actors.get('technologist').page
   await reader.goto(origin+url,{waitUntil:'domcontentloaded'})
   await rowLocator(reader,original.id).waitFor()
   assert.equal(await reader.getByRole('button',{name:'Добавить доп. работу',exact:true}).count(),0)
   assert.equal(await rowLocator(reader,original.id).getByRole('button').count(),0)
   await capture(reader,'read-only')
   const foreignPage=foreign.page
   await foreignPage.goto(origin+url,{waitUntil:'networkidle'})
   assert.equal(await rowLocator(foreignPage,original.id).count(),0)
   assert.equal(await foreignPage.getByRole('button',{name:'Добавить доп. работу',exact:true}).count(),0)
   await capture(foreignPage,'foreign-page')
  })
  await check('change-order-rollback-invalid',p,async()=>{
   assert.ok(original?.id)
   const prior=db(),detail='/api/change-orders/'+original.id
   await call(manager,'PATCH',detail,400,{title:'MUST NOT PERSIST',amount:999,status:'completed'})
   await call(manager,'PATCH',detail,400,{title:'MUST NOT PERSIST',status:'invalid'})
   const foreignContract=report.uat02g.entities.contractId
   const denied=await call(manager,'PATCH',detail,404,{title:'MUST NOT PERSIST',contractId:foreignContract})
   assert.deepEqual(denied,await call(manager,'PATCH',detail,404,{title:'MUST NOT PERSIST',contractId:randomUUID()}))
   const create={title:'MUST NOT PERSIST',amount:1,contractId:foreignContract}
   assert.deepEqual(await call(manager,'POST',collection,404,create),await call(manager,'POST',collection,404,{...create,contractId:randomUUID()}))
   assert.deepEqual(db(),prior)
  })
  await check('change-order-ui-transition',p,async()=>{
   assert.ok(original?.id)
   await p.goto(origin+url,{waitUntil:'domcontentloaded'})
   const detail='/api/change-orders/'+original.id
   for(const [name,status] of [['Утвердить','approved'],['Выполнено','completed']]){
    const [response]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname===detail&&r.request().method()==='PATCH'),rowLocator(p,original.id).getByRole('button',{name,exact:true}).click()])
    assert.equal(response.status(),200,await response.text())
    const stored=await read(detail);assert.equal(stored.status,status);assert.ok(stored.approvedAt)
    if(status==='completed')assert.ok(stored.completedAt)
    await rowLocator(p,original.id).getByText(status==='approved'?'Утверждён':'Выполнен',{exact:true}).waitFor()
    await capture(p,status)
   }
   const audit=db().audit.filter(a=>a.entityId===original.id)
   assert.equal(audit.length,3);assert.ok(audit.every(a=>a.userId===manager.user.id))
   assert.deepEqual(audit.map(a=>a.changes.after.status),['draft','approved','completed'])
  })
  await check('change-order-concurrent-create',p,async()=>{
   assert.ok(original?.id)
   const before=db(),other=await manager.context.newPage()
   try{
    extra=await Promise.all([uiCreate(p,'УАТ параллель A '+stamp,100),uiCreate(other,'УАТ параллель B '+stamp,200)])
    assert.equal(new Set(extra.map(x=>x.id)).size,2)
    assert.equal(new Set(extra.map(x=>x.number)).size,2)
    const after=db()
    assert.equal(after.orders.length,before.orders.length+2);assert.equal(after.audit.length,before.audit.length+2)
    assert.equal(new Set(after.orders.map(x=>x.number)).size,after.orders.length)
    for(const item of extra){const a=after.audit.filter(x=>x.entityId===item.id);assert.equal(a.length,1);assert.equal(a[0].userId,manager.user.id)}
    await capture(p,'parallel-a');await capture(other,'parallel-b')
   }finally{await other.close()}
  })
  await check('change-order-concurrent-status-and-delete',p,async()=>{
   assert.equal(extra.length,2)
   const detail='/api/change-orders/'+extra[0].id,prior=db()
   // Technical concurrent API probes, not a fixture or substitute for the UI path.
   const outcomes=await Promise.all(['approved','cancelled'].map(async status=>{
    const response=await manager.context.request.patch(origin+detail,{data:{status,title:'race '+status}})
    const body=await response.json();return {status,http:response.status(),body}
   }))
   // If approval wins first, cancellation is also legal from approved.
   // If cancellation wins first, approval must be rejected atomically.
   const successes=outcomes.filter(x=>x.http===200)
   assert.ok(successes.length===1||successes.length===2)
   assert.ok(outcomes.every(x=>[200,400].includes(x.http)))
   const stored=await read(detail),after=db(),audit=after.audit.filter(a=>a.entityId===extra[0].id)
   assert.equal(stored.status,'cancelled');assert.equal(stored.title,'race cancelled')
   assert.equal(after.audit.length,prior.audit.length+successes.length)
   assert.equal(audit.length,1+successes.length)
   assert.deepEqual(audit.map(x=>x.changes.after.status),successes.length===2?['draft','approved','cancelled']:['draft','cancelled'])
   scope.race=outcomes
   await call(manager,'DELETE','/api/change-orders/'+extra[1].id,200)
   await call(manager,'GET','/api/change-orders/'+extra[1].id,404)
   const deleted=db().audit.filter(a=>a.entityId===extra[1].id).at(-1)
   assert.equal(deleted.action,'delete');assert.equal(deleted.userId,manager.user.id);assert.equal(deleted.changes.after,null)
   scope.final=db()
  })
  scope.state=report.results.filter(x=>x.id.startsWith('change-order-')).length===6&&report.results.filter(x=>x.id.startsWith('change-order-')).every(x=>x.status==='pass')?'passed':'failed'
  await save()
 }
 const bomEvents=[
  {projectId:report.uat02a?.entities?.projectId,created:report.uat02c1?.transitions?.find(t=>t.step==='bom-created')?.at},
  ...[report.uat02f,report.uat02g,...[5,10,20,50].map(n=>report['uat06-setup-'+n])].map(s=>({projectId:s?.entities?.projectId,created:s?.transitions?.find(t=>t.step==='bom')?.at}))
 ]
 report.observationClassification=report.observations.map(o=>{
  const event=bomEvents.find(e=>e.projectId&&o.route==='/projects/'+e.projectId)
  const expected=o.path==='/api/bom'&&o.status===404&&event?.created&&o.at<=event.created
  return {...o,classification:expected?'expected-empty-BOM-before-import':'review-required'}
 })
 await save()
}finally{
 for(const c of contexts)await c.close()
 await browser.close()
 await save()
}
const failed=report.results.filter(x=>x.status==='fail')
console.log(JSON.stringify({total:report.results.length,passed:report.results.length-failed.length,failed:failed.length,observations:report.observations.length}))
assert.equal(failed.length,0,'UAT failures; see results.json')
assert.equal(report.results.filter(x=>!x.id.startsWith('uat07-')&&!x.id.startsWith('change-order-')).length,347,'Preserve every accepted baseline and load case')
assert.equal(report.results.filter(x=>!x.id.startsWith('change-order-')).length,383,'All 347 accepted checks and 36 UAT-07 cases must run')
assert.equal(report.results.length,389)
assert.equal(report.changeOrderSecurity?.state,'passed')
assert.equal(report.uat07?.state,'executed')
assert.equal(report.results.filter(x=>x.id.startsWith('uat06-')).length,20)
assert.equal(report.uat06?.state,'executed')
assert.equal(report.uat06?.integrity,'pass')
assert.equal(report.uat04?.state,'passed')
assert.equal(report.results.filter(x=>!x.id.startsWith('uat04-')&&!x.id.startsWith('uat06-')&&!x.id.startsWith('uat07-')&&!x.id.startsWith('change-order-')).length,321)
assert.equal(report.uat02f?.state,'passed')
assert.equal(report.uat02g?.state,'passed')
