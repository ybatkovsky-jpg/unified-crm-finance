import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pollState} from './crm-uat-wait.mjs'

const require=createRequire(import.meta.url)
const axePath=require.resolve('axe-core/axe.min.js')
const viewports=[{width:360,height:800},{width:768,height:1024},{width:1440,height:900}]
export async function runUX({origin,out,report,check,browser,actors,admin,manager}){
 assert.equal(origin,'http://127.0.0.1:3038')
 assert.equal(process.env.GITHUB_ACTIONS,'true')
 assert.equal(process.env.GITHUB_REF,'refs/heads/feature/crm-engineering')
 const id=report.uat02g.entities.projectId,deal=report.uat02g.entities.dealId,stock=report.uat02g.entities.lines[0].stockId
 const screens=[
  ['deals','/deals'],['contacts','/crm/contacts'],['deal','/deals/'+deal],['order','/projects/'+id],
  ['finance','/finance/transactions'],['warehouse','/procurement/warehouse'],['stock','/procurement/warehouse/'+stock],
  ['purchases','/procurement/purchase-requests'],['tasks','/tasks'],['periods','/accounting/periods']
 ]
 const scope=report.uat07={state:'started',planned:36,method:{viewports,engine:'Chromium/Playwright',axeVersion:'4.10.3',tags:['wcag2a','wcag2aa','wcag21a','wcag21aa'],theme:'light all routes; dark representative stock/finance and deal modal',syntheticStates:'Only read-only warehouse GET delayed or intercepted in isolated browser; no persistent writes.'},pages:[],interactions:[],findings:[],limitations:['Automated axe findings do not establish WCAG conformance; unresolved violations and incomplete nodes require triage.','No physical mobile devices, touch gestures, screen reader or real-user usability testing; no production/staff acceptance.','No manual pixel-by-pixel visual inspection or reliable contrast analysis on all gradients, charts, canvas or images. Screenshots retained for visual review.']}
 const save=()=>fs.writeFile(path.join(out,'uat07-ux.json'),JSON.stringify({sha:report.sha,...scope},null,2))
 const snapshot=async(p,key)=>{
  const html='uat07-'+key+'.html',screenshot='uat07-'+key+'.png'
  await fs.writeFile(path.join(out,html),await p.content())
  await p.screenshot({path:path.join(out,screenshot),animations:'disabled'})
  return {html,screenshot}
 }
 const active=async(p)=>p.evaluate(()=>{const e=document.activeElement;return e?{tag:e.tagName,id:e.id,role:e.getAttribute('role'),name:e.getAttribute('aria-label'),text:e.textContent?.trim().slice(0,100),slot:e.getAttribute('data-slot')}:null})
 const evidence=async(p,item,key,expected,actual)=>{
  item.steps??=[]
  item.steps.push({key,expected,actual,...await snapshot(p,key)})
  await save()
 }
 const state=await actors.get('director').context.storageState()
 const managerState=await manager.context.storageState()
 const ctxs=[]
 const newPage=async(v,auth=state)=>{
  const ctx=await browser.newContext({viewport:v,locale:'ru-RU',reducedMotion:'reduce',colorScheme:'light',storageState:auth,serviceWorkers:'block'})
  ctxs.push(ctx)
  await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
  const p=await ctx.newPage();p.setDefaultTimeout(15000)
  return p
 }
 const go=async(p,url)=>{
  const response=await p.goto(origin+url,{waitUntil:'domcontentloaded',timeout:30000})
  assert.ok(response?.ok(),url+' HTTP '+response?.status())
  await p.waitForURL(u=>u.pathname===url)
  await p.locator('main').waitFor({state:'visible'})
  await p.waitForLoadState('networkidle',{timeout:20000})
 }
 const theme=async(p,wanted)=>{
  for(let i=0;i<3;i++){
   const actual=await p.locator('html').evaluate(e=>e.classList.contains('dark')?'dark':'light')
   if(actual===wanted)return
   await p.getByRole('button',{name:/^Тема:/}).click()
   await p.waitForTimeout(100)
  }
  assert.equal(await p.locator('html').evaluate(e=>e.classList.contains('dark')?'dark':'light'),wanted)
 }
 const audit=async(p,key,url,themeName='light')=>{
  await p.addScriptTag({path:axePath})
  const result=await p.evaluate(async()=>{
   const r=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']},resultTypes:['violations','incomplete','passes','inapplicable']})
   const compact=xs=>xs.map(x=>({id:x.id,impact:x.impact,description:x.description,help:x.help,helpUrl:x.helpUrl,nodes:x.nodes.map(n=>({target:n.target,html:n.html.slice(0,400),failureSummary:n.failureSummary,impact:n.impact}))}))
   return {engine:r.testEngine,violations:compact(r.violations),incomplete:compact(r.incomplete),passes:r.passes.map(x=>x.id),inapplicable:r.inapplicable.map(x=>x.id)}
  })
  const geometry=await p.evaluate(()=>{
   const root=document.documentElement
   return {width:root.clientWidth,scrollWidth:root.scrollWidth,mainWidth:document.querySelector('main')?.getBoundingClientRect().width,headings:[...document.querySelectorAll('h1')].map(e=>e.textContent?.trim()),tables:[...document.querySelectorAll('[data-slot="table-container"]')].map(e=>({width:e.clientWidth,scrollWidth:e.scrollWidth,tabIndex:e.tabIndex,role:e.getAttribute('role'),label:e.getAttribute('aria-label')})),horizontalOverflow:Math.max(0,root.scrollWidth-root.clientWidth)}
  })
  const files=await snapshot(p,key)
  const item={key,url,theme:themeName,viewport:p.viewportSize(),...files,geometry,axe:result}
  scope.pages.push(item)
  for(const kind of ['violations','incomplete'])for(const x of result[kind])scope.findings.push({key,url,theme:themeName,viewport:p.viewportSize(),kind,rule:x.id,impact:x.impact,help:x.help,nodes:x.nodes})
  await save()
  assert.ok(geometry.horizontalOverflow<=1,'document overflow '+key+' '+JSON.stringify(geometry))
  for(const t of geometry.tables.filter(t=>t.scrollWidth>t.width+1))assert.ok(t.tabIndex===0&&t.role==='region'&&t.label,'overflowing table inaccessible '+key)
  return item
 }
 const within=async(p,locator)=>{
  const rect=await locator.boundingBox(),v=p.viewportSize()
  assert.ok(rect&&rect.x>=-1&&rect.x+rect.width<=v.width+1&&rect.y>=-1&&rect.y+rect.height<=v.height+1,JSON.stringify({rect,v}))
 }
 const focused=async(p,locator)=>assert.equal(await locator.evaluate(el=>el===document.activeElement),true,'focus mismatch')
 try{
  for(const v of viewports){
   const p=await newPage(v)
   for(const [key,url] of screens){
    await check('uat07-'+v.width+'-'+key,p,async()=>{
     const failures=[],onError=e=>failures.push(String(e)),onResponse=r=>{if(new URL(r.url()).pathname.startsWith('/api/')&&r.status()>=500)failures.push('HTTP '+r.status()+' '+new URL(r.url()).pathname)}
     p.on('pageerror',onError);p.on('response',onResponse)
     try{
      await go(p,url);await theme(p,'light')
      if(key==='warehouse')await p.getByRole('textbox',{name:'Поиск',exact:true}).waitFor()
      if(key==='stock')await p.getByRole('combobox',{name:'Тип операции',exact:true}).waitFor()
      if(key==='finance'){
       await p.getByRole('combobox',{name:'Тип транзакции',exact:true}).waitFor()
       await p.getByRole('combobox',{name:'Статус транзакции',exact:true}).waitFor()
      }
      await audit(p,v.width+'-'+key,url)
      assert.deepEqual(failures,[])
     }finally{p.off('pageerror',onError);p.off('response',onResponse)}
    })
   }
   if(v.width<1024)await check('uat07-'+v.width+'-mobile-navigation',p,async()=>{
    await go(p,'/deals')
    const trigger=p.getByRole('button',{name:'Открыть меню',exact:true})
    await trigger.focus();await p.keyboard.press('Enter')
    const drawer=p.getByRole('dialog',{name:'Основное меню',exact:true}),close=drawer.getByRole('button',{name:'Закрыть меню',exact:true})
    await drawer.waitFor();await focused(p,close)
    assert.equal(await trigger.getAttribute('aria-expanded'),'true')
    assert.equal(await p.locator('main').evaluate(el=>!!el.closest('[inert]')),true)
    const tabCount=await drawer.locator('a[href],button:not([disabled])').count()
    for(const key of ['Tab','Shift+Tab'])for(let i=0;i<tabCount+3;i++){
     await p.keyboard.press(key)
     assert.equal(await drawer.evaluate(el=>el.contains(document.activeElement)),true)
    }
    await within(p,drawer)
    await audit(p,v.width+'-menu','/deals')
    await p.keyboard.press('Escape');await drawer.waitFor({state:'hidden'});await focused(p,trigger)
    assert.equal(await trigger.getAttribute('aria-expanded'),'false')
    assert.equal(await p.locator('main').evaluate(el=>!!el.closest('[inert]')),false)
    const item={case:'mobile-navigation',viewport:v,focusTrap:true,escape:true,restore:true,navigate:false}
    scope.interactions.push(item)
    await trigger.click();await drawer.waitFor()
    try{
     const section=drawer.getByRole('link',{name:'Клиенты и продажи',exact:true})
     await section.waitFor()
     await evidence(p,item,v.width+'-menu-section','Доступна ссылка Клиенты и продажи',{href:await section.getAttribute('href')})
     await section.click()
     await p.waitForURL(u=>u.pathname==='/deals')
     await drawer.waitFor({state:'hidden'})
     const subnav=p.getByRole('navigation',{name:'Разделы текущего меню'})
     const link=subnav.getByRole('link',{name:'Заказы',exact:true})
     await link.waitFor()
     await evidence(p,item,v.width+'-menu-subnav','Доступна ссылка Заказы /projects',{href:await link.getAttribute('href')})
     assert.equal(await link.getAttribute('href'),'/projects')
     await link.click()
     await p.waitForURL(u=>u.pathname==='/projects')
     await p.locator('main').waitFor({state:'visible'})
     await evidence(p,item,v.width+'-menu-orders','/projects, drawer closed',{path:new URL(p.url()).pathname,drawerVisible:await drawer.isVisible()})
     assert.equal(await drawer.isVisible(),false)
     item.navigate=true
    }finally{await save()}
   })
  }
  for(const v of [viewports[0],viewports[2]]){
   const p=await newPage(v,managerState)
   await check('uat07-'+v.width+'-deal-dialog',p,async()=>{
    const item={case:'deal-dialog',viewport:v,focusTrap:false,escape:false,restore:false,requiredLabel:false,noWrite:true,focusTrace:[]}
    scope.interactions.push(item)
    try{
     await go(p,'/deals');await theme(p,v.width===1440?'dark':'light')
     const trigger=p.getByRole('button',{name:'Создать сделку',exact:true})
     const triggerId=await trigger.getAttribute('id')
     await trigger.focus();await p.keyboard.press('Enter')
     const modal=p.getByRole('dialog',{name:'Новая сделка',exact:true})
     await modal.waitFor();await within(p,modal)
     const field=modal.getByLabel('Название *',{exact:true})
     await field.waitFor();assert.equal(await field.getAttribute('required'),'')
     item.requiredLabel=true
     assert.equal(await modal.evaluate(el=>el.contains(document.activeElement)),true)
     assert.equal(await p.locator('main').evaluate(el=>!!el.closest('[inert]')),true,'background must be inert')
     const before=await active(p)
     await p.evaluate(id=>document.getElementById(id)?.focus(),triggerId)
     assert.deepEqual(await active(p),before,'inert background received focus')
     await field.fill('УАТ07 — проверка формы без сохранения')
     for(const key of ['Tab','Shift+Tab'])for(let i=0;i<16;i++){
      await p.keyboard.press(key)
      const actual={key,index:i,inside:await modal.evaluate(el=>el.contains(document.activeElement)),active:await active(p)}
      item.focusTrace.push(actual)
      assert.equal(actual.inside,true,'dialog focus escaped '+JSON.stringify(actual))
     }
     const close=modal.getByRole('button',{name:'Закрыть',exact:true})
     await close.focus();await p.keyboard.press('Tab');await focused(p,field)
     await p.keyboard.press('Shift+Tab');await focused(p,close)
     item.focusTrap=true
     await audit(p,v.width+'-deal-dialog','/deals',v.width===1440?'dark':'light')
     await evidence(p,item,v.width+'-deal-dialog-focus','Tab and Shift+Tab wrap inside dialog; background inert',{focus:await active(p),inert:await p.locator('main').evaluate(el=>!!el.closest('[inert]'))})
     await p.keyboard.press('Escape');await modal.waitFor({state:'hidden'});item.escape=true
     await trigger.and(p.locator(':focus')).waitFor({state:'attached',timeout:15000})
     assert.equal(await trigger.getAttribute('id'),triggerId)
     await focused(p,trigger)
     assert.equal(await p.locator('main').evaluate(el=>!!el.closest('[inert]')),false)
     item.restore=true
     await evidence(p,item,v.width+'-deal-dialog-closed','Dialog closed, focus on trigger, shell interactive',{focus:await active(p),inert:await p.locator('main').evaluate(el=>!!el.closest('[inert]'))})
    }catch(error){item.failure=String(error);item.failureEvidence=await snapshot(p,v.width+'-deal-dialog-failure-detail').catch(()=>null);throw error}
    finally{await save()}
   })
  }
  {
   const p=await newPage(viewports[0])
   await check('uat07-360-warehouse-states',p,async()=>{
    const url='/procurement/warehouse'
    const item={case:'warehouse-states',viewport:viewports[0],loading:false,empty:false,syntheticRead503:false,retry:false,noWrite:true}
    scope.interactions.push(item)
    let mode='hold',release,markHeld
    const gate=new Promise(resolve=>{release=resolve})
    const held=new Promise(resolve=>{markHeld=resolve})
    const isGet=r=>r.request().method()==='GET'&&new URL(r.url()).origin===origin&&new URL(r.url()).pathname==='/api/warehouse'
    const matching=(r,search)=>isGet(r)&&new URL(r.url()).searchParams.get('search')===search
    await p.route(u=>u.origin===origin&&u.pathname==='/api/warehouse',async route=>{
     if(route.request().method()!=='GET')return route.continue()
     if(mode==='hold'){markHeld(route.request().url());await gate;return route.continue()}
     if(mode==='error'&&new URL(route.request().url()).searchParams.get('search')==='UAT07-ERROR')return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'UAT07 synthetic read failure',message:'UAT07 synthetic read failure'})})
     return route.continue()
    })
    try{
     const initial=p.waitForResponse(r=>matching(r,null))
     // Attach the rejection handler immediately; a failed assertion must not
     // leave a rejected response promise unhandled after context teardown.
     initial.catch(()=>{})
     await p.goto(origin+url,{waitUntil:'domcontentloaded'})
     try{
      const requestUrl=await Promise.race([held,p.waitForTimeout(15000).then(()=>{throw Error('warehouse GET not intercepted')})])
      const loading=p.getByRole('status').filter({hasText:'Загрузка...'})
      await loading.waitFor()
      await evidence(p,item,'360-warehouse-loading','GET intercepted and pending; live status visible',{requestUrl,role:await loading.getAttribute('role'),text:await loading.innerText()})
      item.loading=true
     }finally{mode='normal';release()}
     assert.equal((await initial).status(),200)
     await p.getByRole('status').filter({hasText:'Загрузка...'}).waitFor({state:'hidden'})
     const search=p.getByRole('textbox',{name:'Поиск',exact:true})
     const noMatch='UAT07-NO-MATCH-'+report.sha
     const [emptyResponse]=await Promise.all([p.waitForResponse(r=>matching(r,noMatch)),search.fill(noMatch)])
     assert.equal(emptyResponse.status(),200)
     assert.deepEqual((await emptyResponse.json()).data,[])
     const empty=p.getByRole('status').filter({hasText:'Позиции не найдены'})
     await empty.waitFor()
     item.empty=true
     await evidence(p,item,'360-warehouse-empty','GET 200 empty; live status visible',{http:emptyResponse.status(),role:await empty.getAttribute('role'),text:await empty.innerText()})
     mode='error'
     const [failedResponse]=await Promise.all([p.waitForResponse(r=>matching(r,'UAT07-ERROR')),search.fill('UAT07-ERROR')])
     assert.equal(failedResponse.status(),503)
     // Scope the warehouse alert to main; Next.js has a separate route announcer.
     const main=p.getByRole('main')
     const warehouseAlerts=main.getByRole('alert')
     const alert=warehouseAlerts.filter({hasText:/^UAT07 synthetic read failure$/})
     const retry=main.getByRole('button',{name:'Повторить',exact:true})
     await alert.waitFor();await retry.waitFor()
     assert.equal(await warehouseAlerts.count(),1)
     assert.equal(await alert.innerText(),'UAT07 synthetic read failure')
     item.syntheticRead503=true
     await evidence(p,item,'360-warehouse-error','GET 503; alert and retry visible',{http:failedResponse.status(),role:await alert.getAttribute('role'),text:await alert.innerText(),retryVisible:await retry.isVisible()})
     mode='normal'
     const [retryResponse]=await Promise.all([p.waitForResponse(r=>matching(r,'UAT07-ERROR')),retry.click()])
     assert.equal(retryResponse.status(),200)
     assert.deepEqual((await retryResponse.json()).data,[])
     await empty.waitFor()
     await alert.waitFor({state:'hidden'})
     assert.equal(await warehouseAlerts.count(),0)
     assert.equal(await retry.count(),0)
     item.retry=true
     await evidence(p,item,'360-warehouse-retry','GET 200 empty; alert absent',{http:retryResponse.status(),role:await empty.getAttribute('role'),alertCount:await warehouseAlerts.count()})
    }catch(error){item.failure=String(error);item.failureEvidence=await snapshot(p,'360-warehouse-failure-detail').catch(()=>null);throw error}
    finally{release();await save()}
   })
  }
  await check('uat07-360-table-keyboard-dark',null,async()=>{
   const p=await newPage(viewports[0]);await go(p,'/finance/transactions');await theme(p,'dark')
   const regions=p.locator('[data-slot="table-container"][tabindex="0"]')
   const count=await regions.count();assert.ok(count>0,'expected overflowing finance table on 360px')
   const table=regions.first();await table.focus();await focused(p,table)
   await table.evaluate(el=>{el.scrollLeft=0})
   await p.keyboard.press('ArrowRight')
   // Observe the exact focused table, not a page-compiled polling expression.
   await pollState('focused finance table horizontal scroll',
    timeout=>table.evaluate(el=>({focused:el===document.activeElement,left:el.scrollLeft}),undefined,{timeout}),
    state=>state.focused&&state.left>0)
   await focused(p,table)
   assert.ok(await table.evaluate(el=>el.scrollLeft)>0)
   await audit(p,'360-finance-dark','/finance/transactions','dark')
   await go(p,'/procurement/warehouse/'+stock);await theme(p,'dark')
   await audit(p,'360-stock-dark','/procurement/warehouse/'+stock,'dark')
   scope.interactions.push({case:'table-keyboard',viewport:viewports[0],scroll:true,dark:true});await save()
  })
 }finally{
  for(const ctx of ctxs)await ctx.close()
  const cases=report.results.filter(x=>x.id.startsWith('uat07-'))
  scope.executed=cases.length
  scope.state=cases.length===scope.planned&&cases.every(x=>x.status==='pass')?'executed':'incomplete'
  scope.findingClassification=scope.findings.map(f=>({key:f.key,rule:f.rule,kind:f.kind,impact:f.impact,nodeCount:f.nodes.length,disposition:f.kind==='violations'?'open-engineering-accessibility-review':f.rule==='color-contrast'?'manual-contrast-review':f.rule==='bypass'?'manual-keyboard-bypass-review':'manual-assistive-technology-review'}))
  scope.summary={functionalPassed:cases.filter(x=>x.status==='pass').length,functionalFailed:cases.filter(x=>x.status==='fail').length,axeRuns:scope.pages.length,violations:scope.findings.filter(x=>x.kind==='violations').length,incomplete:scope.findings.filter(x=>x.kind==='incomplete').length,accessibilityConformance:'not established'}
  await save()
  console.log('UAT07 '+JSON.stringify({state:scope.state,...scope.summary}))
 }
}
