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
const report={sha:process.env.GITHUB_SHA,scope:'UAT-01 navigation + UAT-03 role matrix + first UI writes',results:[],observations:[]}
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
 await page.goto(origin+'/login?next='+encodeURIComponent(landing))
 await page.getByLabel('Электронная почта',{exact:true}).fill(credential.email)
 await page.getByLabel('Пароль',{exact:true}).fill(credential.password)
 const [login]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/auth/login'&&r.request().method()==='POST'),page.getByRole('button',{name:'Войти',exact:true}).click()])
 assert.equal(login.status(),200)
 await page.waitForURL(u=>u.pathname===landing)
 const me=await context.request.get(origin+'/api/auth/me')
 assert.equal(me.status(),200)
 const j=await me.json()
 assert.ok((j.data??j).user.roleCodes.includes(role))
 return {context,page,user:(j.data??j).user}
}
async function visit(page,url,allowed,role){
 const problems=[]
 const observe=e=>problems.push('pageerror: '+String(e).slice(0,300))
 const response=r=>{const u=new URL(r.url());if(u.origin!==origin||!u.pathname.startsWith('/api/'))return;if(r.status()>=500||r.status()===401||(role==='admin'&&r.status()>=400))problems.push(u.pathname+' '+r.status());else if(r.status()>=400)report.observations.push({role,route:url,path:u.pathname,status:r.status()})}
 page.on('pageerror',observe);page.on('response',response)
 try{
  const res=await page.goto(origin+url,{waitUntil:'domcontentloaded',timeout:30000})
  assert.ok(res?.ok(),'navigation HTTP '+res?.status())
  const target=url==='/settings'?'/settings/general':url
  if(allowed){await page.waitForURL(u=>u.pathname===target)}
  else{await page.waitForURL(u=>u.pathname===home[roles[role][0]],{timeout:10000});assert.notEqual(pathname(page),url,'forbidden section did not redirect');assert.notEqual(pathname(page),'/login','authenticated session unexpectedly lost')}
  await page.locator('main').waitFor({state:'visible'})
  await page.waitForLoadState('networkidle',{timeout:12000})
  assert.deepEqual(problems,[])
  const layout=await page.evaluate(()=>({width:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}))
  assert.ok(layout.width<=layout.client+1,'document horizontal overflow '+JSON.stringify(layout))
 }finally{page.off('pageerror',observe);page.off('response',response)}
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
  assert.equal(await actor.page.locator('a[href="/analytics/team"]').count(),0)
 })
 await check('storekeeper-procurement-home-accessible',actors.get('storekeeper')?.page,async()=>{
  const actor=actors.get('storekeeper');assert.ok(actor)
  await visit(actor.page,'/procurement',true,'storekeeper')
  await actor.page.getByText('Нет доступа к сводным показателям закупок.',{exact:true}).waitFor({state:'visible'})
  await actor.page.locator('main a[href="/procurement/warehouse"]').first().waitFor({state:'visible'})
  assert.equal(await actor.page.getByText('Не удалось загрузить панель закупок.',{exact:true}).count(),0)
 })
}finally{
 for(const c of contexts)await c.close()
 await browser.close()
 await save()
}
const failed=report.results.filter(x=>x.status==='fail')
console.log(JSON.stringify({total:report.results.length,passed:report.results.length-failed.length,failed:failed.length,observations:report.observations.length}))
assert.equal(failed.length,0,'UAT failures; see results.json')
