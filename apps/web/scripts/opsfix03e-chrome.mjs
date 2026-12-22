import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
const env=process.env
const origin='http://127.0.0.1:3173'
assert.equal(env.OPS03E_ORIGIN,origin)
assert.ok(env.DATABASE_URL && env.DATABASE_URL===env.OPS03E_DSN)
const dsn=new URL(env.DATABASE_URL)
assert.equal(dsn.hostname,'127.0.0.1')
assert.equal(dsn.pathname,'/unified_crm_03e_verify')
assert.ok(!dsn.search&&!dsn.hash)
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()
assert.equal(sha,env.OPS03E_SHA)
const projects=[env.OPS03E_PROJECT_ID,env.OPS03E_PROJECT_ID_FOREIGN,env.OPS03E_PROJECT_ID_INSTALLER]
assert.ok(projects.every(x=>x&&/^[a-f0-9-]{36}$/i.test(x)))
const roles=[['ADMIN','admin'],['OPS03E_D','director'],['OPS03E_M','manager_designer'],['OPS03E_M2','manager_designer'],['OPS03E_T','technologist'],['OPS03E_S','supply'],['OPS03E_W','storekeeper'],['OPS03E_I','installer'],['OPS03E_B','accountant']]
const out=resolve('.crm-monitor','opsfix03e-chrome-'+sha.slice(0,8)+'-'+randomUUID())
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const report=[]
async function login(context,prefix,role){
 const email=env[prefix+'_EMAIL'],password=env[prefix+'_PASSWORD']
 assert.ok(email?.endsWith('@example.test')&&password)
 const response=await context.request.post(origin+'/api/auth/login',{data:{email,password},headers:{Origin:origin}})
 assert.equal(response.status(),200)
 const me=await context.request.get(origin+'/api/auth/me')
 assert.equal(me.status(),200)
 assert.deepEqual((await me.json()).user.roleCodes,[role])
}
async function call(context,method,url,data){
 const response=await context.request.fetch(origin+url,{method,data,headers:{Origin:origin}})
 assert.ok(response.ok(),method+' '+url+' HTTP '+response.status())
 return (await response.json()).data
}
try{
 const setup=await browser.newContext()
 let fixtures=[]
 try{
  await login(setup,'ADMIN','admin')
  for(const project of projects){
   const p=await call(setup,'POST','/api/projects/'+project+'/productions',{title:'E3 Chrome '+randomUUID(),type:'PLATE',materialMode:'our_materials',idempotencyKey:randomUUID()})
   const detail=await call(setup,'GET','/api/productions/'+p.id)
   const stage=detail.ProductionStage[0]
   assert.ok(stage?.id)
   await call(setup,'PATCH','/api/production-stages/'+stage.id,{assigneeId:env.OPS03E_T_ID})
   fixtures.push({project,id:p.id,stage:stage.id})
  }
 }finally{await setup.close()}
 for(const [prefix,role] of roles)for(const width of [360,768,1440]){
  const context=await browser.newContext({viewport:{width,height:900},locale:'ru-RU'})
  try{
   await login(context,prefix,role)
   const page=await context.newPage()
   const errors=[],requests=[]
   page.on('pageerror',()=>errors.push('pageerror'))
   page.on('request',r=>{const u=new URL(r.url());if(u.origin===origin&&/production/i.test(u.pathname)&&u.pathname.startsWith('/api/'))requests.push({path:u.pathname,method:r.method()})})
   const leader=['admin','director'].includes(role),supply=role==='supply',manager=role==='manager_designer',tech=role==='technologist',installer=role==='installer'
   const visible=leader||supply||manager||tech||installer
   const fixture=fixtures[prefix==='OPS03E_M2'?1:installer?2:0]
   await page.goto(origin+'/projects/'+fixture.project,{waitUntil:'networkidle'})
   const section=page.locator('#order-production')
   if(visible){
    await section.waitFor({state:'visible'})
    const card=section.locator('[data-production-id="'+fixture.id+'"]')
    await card.waitFor()
    await card.scrollIntoViewIfNeeded()
    assert.equal(await card.getByRole('button',{name:'Запустить производство',exact:true}).count(),leader?1:0)
    assert.equal(await card.getByRole('button',{name:'Материалы доставлены',exact:true}).count(),leader||supply?1:0)
    assert.equal(await card.getByRole('button',{name:/Удалить наряд/}).count(),leader?1:0)
    assert.equal(await card.getByRole('button',{name:'Сохранить плановые даты'}).count(),leader||manager?1:0)
    await card.getByText('Этапы наряда',{exact:true}).click()
    const stage=card.locator('[data-production-stage-id="'+fixture.stage+'"]')
    assert.equal(await stage.getByRole('button',{name:'Сохранить исполнителя'}).count(),leader?1:0)
    assert.equal(await stage.getByRole('button',{name:'Начать этап'}).count(),leader||tech?1:0)
    assert.equal(await section.getByRole('button',{name:'Добавить наряд'}).count(),leader||manager||supply?1:0)
   }else{
    assert.equal(await section.count(),0)
    assert.equal(requests.length,0,'Forbidden production requests')
   }
   assert.ok(requests.every(r=>r.method==='GET'),'Unexpected mutation during read-only matrix')
   assert.equal(errors.length,0)
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'Horizontal overflow')
   await page.screenshot({path:join(out,prefix+'-'+width+'.png'),animations:'disabled'})
   report.push({role:prefix,width,status:'PASS',productionRequests:requests.length})
  }finally{await context.close()}
 }
 console.log('E3_CHROME_ROLE_VIEWPORT_MATRIX_PASS',report.length)
}finally{
 await browser.close()
 await writeFile(join(out,'report.json'),JSON.stringify({sha,report},null,2))
}
