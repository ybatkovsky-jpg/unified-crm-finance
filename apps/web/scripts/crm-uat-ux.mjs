import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createRequire} from 'node:module'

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
  const file='uat07-'+key+'.png'
  await p.screenshot({path:path.join(out,file),animations:'disabled'})
  const item={key,url,theme:themeName,viewport:p.viewportSize(),screenshot:file,geometry,axe:result}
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
    for(let i=0;i<tabCount+3;i++){
     await p.keyboard.press(i%2?'Shift+Tab':'Tab')
     assert.equal(await drawer.evaluate(el=>el.contains(document.activeElement)),true)
    }
    await within(p,drawer)
    await audit(p,v.width+'-menu','/deals')
    await p.keyboard.press('Escape');await drawer.waitFor({state:'hidden'});await focused(p,trigger)
    assert.equal(await trigger.getAttribute('aria-expanded'),'false')
    assert.equal(await p.locator('main').evaluate(el=>!!el.closest('[inert]')),false)
    await trigger.click();await drawer.waitFor()
    const link=drawer.locator('nav a[href="/projects"]')
    await link.click();await p.waitForURL(u=>u.pathname==='/projects');await drawer.waitFor({state:'hidden'})
    scope.interactions.push({case:'mobile-navigation',viewport:v,focusTrap:true,escape:true,restore:true,navigate:true})
    await save()
   })
  }
  for(const v of [viewports[0],viewports[2]])await check('uat07-'+v.width+'-deal-dialog',null,async()=>{
   const p=await newPage(v,managerState);await go(p,'/deals');await theme(p,v.width===1440?'dark':'light')
   const trigger=p.getByRole('button',{name:'Создать сделку',exact:true})
   await trigger.focus();await p.keyboard.press('Enter')
   const modal=p.getByRole('dialog',{name:'Новая сделка',exact:true})
   await modal.waitFor();await within(p,modal)
   const field=modal.getByLabel('Название *',{exact:true})
   await field.waitFor();assert.equal(await field.getAttribute('required'),'')
   assert.equal(await modal.evaluate(el=>el.contains(document.activeElement)),true)
   await field.fill('УАТ07 — проверка формы без сохранения')
   for(let i=0;i<16;i++){
    await p.keyboard.press('Tab')
    assert.equal(await modal.evaluate(el=>el.contains(document.activeElement)),true,'dialog focus escaped')
   }
   await audit(p,v.width+'-deal-dialog','/deals',v.width===1440?'dark':'light')
   await p.keyboard.press('Escape');await modal.waitFor({state:'hidden'})
   await focused(p,trigger)
   scope.interactions.push({case:'deal-dialog',viewport:v,focusTrap:true,escape:true,restore:true,requiredLabel:true,noWrite:true});await save()
  })
  await check('uat07-360-warehouse-states',null,async()=>{
   const p=await newPage(viewports[0])
   const url='/procurement/warehouse',api=origin+'/api/warehouse'
   let mode='hold',held=false,release
   const gate=new Promise(resolve=>{release=resolve})
   await p.route(u=>u.origin===origin&&u.pathname==='/api/warehouse',async route=>{
    if(route.request().method()!=='GET')return route.continue()
    if(mode==='hold'){held=true;await gate;return route.continue()}
    if(mode==='error')return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'UAT07 synthetic read failure',message:'UAT07 synthetic read failure'})})
    return route.continue()
   })
   await p.goto(origin+url,{waitUntil:'domcontentloaded'})
   try{
    await p.getByRole('status').filter({hasText:'Загрузка...'}).waitFor()
    assert.equal(held,true)
    await p.screenshot({path:path.join(out,'uat07-360-warehouse-loading.png'),animations:'disabled'})
   }finally{mode='normal';release()}
   await p.waitForLoadState('networkidle')
   const search=p.getByRole('textbox',{name:'Поиск',exact:true})
   await search.fill('UAT07-NO-MATCH-'+report.sha)
   await p.getByRole('status').filter({hasText:'Позиции не найдены'}).waitFor()
   await p.screenshot({path:path.join(out,'uat07-360-warehouse-empty.png'),animations:'disabled'})
   mode='error';await search.fill('UAT07-ERROR')
   await p.getByRole('alert').waitFor()
   await p.getByRole('button',{name:'Повторить',exact:true}).waitFor()
   await p.screenshot({path:path.join(out,'uat07-360-warehouse-error.png'),animations:'disabled'})
   mode='normal';await p.getByRole('button',{name:'Повторить',exact:true}).click()
   await p.getByRole('status').filter({hasText:'Позиции не найдены'}).waitFor()
   assert.equal(await p.getByRole('alert').count(),0)
   scope.interactions.push({case:'warehouse-states',viewport:viewports[0],loading:true,empty:true,syntheticRead503:true,retry:true,noWrite:true});await save()
  })
  await check('uat07-360-table-keyboard-dark',null,async()=>{
   const p=await newPage(viewports[0]);await go(p,'/finance/transactions');await theme(p,'dark')
   const regions=p.locator('[data-slot="table-container"][tabindex="0"]')
   const count=await regions.count();assert.ok(count>0,'expected overflowing finance table on 360px')
   const table=regions.first();await table.focus();await focused(p,table)
   await table.evaluate(el=>{el.scrollLeft=0})
   await p.keyboard.press('ArrowRight')
   // Browser scrolling is asynchronous; use a predicate, not a fixed wait.
   await p.waitForFunction(()=>document.activeElement?.scrollLeft>0)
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
  scope.summary={functionalPassed:cases.filter(x=>x.status==='pass').length,functionalFailed:cases.filter(x=>x.status==='fail').length,axeRuns:scope.pages.length,violations:scope.findings.filter(x=>x.kind==='violations').length,incomplete:scope.findings.filter(x=>x.kind==='incomplete').length,accessibilityConformance:'not established'}
  await save()
  console.log('UAT07 '+JSON.stringify({state:scope.state,...scope.summary}))
 }
}
