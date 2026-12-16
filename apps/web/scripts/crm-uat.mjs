import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

const origin='http://127.0.0.1:3038'
assert.equal(process.env.GITHUB_ACTIONS,'true','isolated CI only')
assert.equal(process.env.GITHUB_REF,'refs/heads/feature/crm-engineering')
assert.ok(process.env.RUNNER_TEMP && process.env.CRM_BOOTSTRAP_ADMIN_PASSWORD)
const out=path.join(process.env.RUNNER_TEMP,'uat-report')
await fs.mkdir(out,{recursive:true})
const report={sha:process.env.GITHUB_SHA,scope:'UAT-01/03 regression + gated UAT-02a sales UI + UAT-02b payment/kickoff + object-access matrix',results:[],observations:[]}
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
 const response=r=>{const u=new URL(r.url());if(u.origin!==origin||!u.pathname.startsWith('/api/'))return;if(r.status()>=500||r.status()===401||(role==='admin'&&r.status()>=400))problems.push(u.pathname+' '+r.status());else if(r.status()>=400)report.observations.push({role,route:url,path:u.pathname,status:r.status()})}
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
   await modal.getByPlaceholder('Поиск контакта...', {exact:true}).fill(surname)
   await p.locator('[data-slot="entity-search-content"]').getByText('УАТ '+surname,{exact:true}).click()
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
     const projectStatus=isLeadership||['manager_designer','technologist','supply'].includes(role)?200:403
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
   }
  }
 }
 await save()
}finally{
 for(const c of contexts)await c.close()
 await browser.close()
 await save()
}
const failed=report.results.filter(x=>x.status==='fail')
console.log(JSON.stringify({total:report.results.length,passed:report.results.length-failed.length,failed:failed.length,observations:report.observations.length}))
assert.equal(failed.length,0,'UAT failures; see results.json')
