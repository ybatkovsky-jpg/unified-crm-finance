import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {performance} from 'node:perf_hooks'
import {setTimeout as delay} from 'node:timers/promises'

const exec=promisify(execFile)
const cents=v=>{assert.ok(Number.isFinite(Number(v)));return Math.round(Number(v)*100)}
const sorted=rows=>[...rows].sort((a,b)=>a.id.localeCompare(b.id))
const percentile=(v,p)=>v.length?Math.round(v.slice().sort((a,b)=>a-b)[Math.ceil(p*v.length)-1]*100)/100:null
const statistics=rows=>{
 const v=rows.map(r=>r.ms)
 return {count:v.length,p50:percentile(v,.5),p95:percentile(v,.95),p99:percentile(v,.99),max:v.length?Math.max(...v):null}
}
export async function runLoad(args){
 const {origin,out,report,check,visit,actors,manager,browser,runMultiSupplier,stamp,surname}=args
 assert.equal(origin,'http://127.0.0.1:3038')
 assert.equal(process.env.GITHUB_ACTIONS,'true')
 assert.equal(process.env.GITHUB_REF,'refs/heads/feature/crm-engineering')
 const db=process.env.CRM_UAT_POSTGRES_CONTAINER
 assert.match(db??'',/^[a-f0-9]{64}$/i)
 const sql=async(q)=>{
  const {stdout}=await exec('docker',['exec',db,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','crm_uat','-c','BEGIN READ ONLY; '+q+'; COMMIT;'],{timeout:10000,maxBuffer:1024*1024})
  return JSON.parse(stdout.trim())
 }
 const environment=await sql("SELECT json_build_object('database',current_database(),'serverVersion',current_setting('server_version'),'maxConnections',current_setting('max_connections'),'sharedBuffers',current_setting('shared_buffers'))")
 assert.equal(environment.database,'crm_uat')
 const scope=report.uat06={state:'started',integrity:'pending',environment:{...environment,runner:os.platform(),release:os.release(),cpuModel:os.cpus()[0]?.model,logicalCpu:os.availableParallelism(),ramBytes:os.totalmem(),node:process.version},method:{
  levels:[5,10,20,50],repetitions:1,minimumMeasuredMs:20000,thinkMs:150,requestTimeoutMs:10000,uiTimeoutMs:30000,
  clients:'Independent browser contexts/cookie jars cloned from existing isolated test users; shared authenticated identities, not 50 distinct employees or logins.',
  mix:'Five browser writers (two full final-payment attempts, two reserve attempts on one unit, one task + two supplier requests + project-stage update); other clients direct read-only API. Writers continue as readers after their operations. Real order creation/signing/prepayment and locked BOM prepared separately via UI per tier.',
  timing:'HTTP API start to full response: browser requestfinished and direct API body read. Browser action click-to-JSON recorded separately. No navigation asset timings. Warmup/setup/cleanup excluded from measured throughput. Two expected race conflicts and strictly evidenced browser navigation GET cancellations are classified separately; all remain in raw samples, latency and status counts. Never exclude aborted writes, HTTP errors or unproven cancellations.',
  locks:'Read-only pg_stat_activity samples approximately every 250ms; sampled waits, not complete lock tracing. Query age is upper bound on lock wait, not lock duration. Deadlock delta from pg_stat_database.',
  targets:{readP95Ms:500,writeP95Ms:2000,unexpectedErrors:0,integrityViolations:0,classification:'Engineering reference only; not agreed SLA. Missed latency target is reported, not converted to a pass.'}
 },tiers:[],gates:['Single CI runner, short burst only, one repetition per tier, no distinct-user login storm, no sustained soak, no approved SLA or production sizing.','Semantic duplicate active purchase identity, partial receipt allocation, returns/storno and multiple physical warehouses remain business gates.']}
 const d=actors.get('director'),s=actors.get('supply')
 const read=async(route,actor=d)=>{const res=await actor.context.request.get(origin+route,{timeout:10000});const body=await res.json();assert.equal(res.status(),200,route+' '+JSON.stringify(body));return body.data}
 const act=async(page,route,method,click,status)=>{
  const started=performance.now()
  const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()===method,{timeout:30000}),click()])
  const body=await res.json()
  assert.ok([status].flat().includes(res.status()),route+' '+res.status()+' '+JSON.stringify(body))
  return {status:res.status(),body,ms:performance.now()-started}
 }
 const goto=async(p,url)=>{
  const response=await p.goto(origin+url,{waitUntil:'domcontentloaded',timeout:30000})
  assert.ok(response?.ok(),url+' HTTP '+response?.status())
  await p.locator('main').waitFor({state:'visible',timeout:30000})
  await p.waitForLoadState('networkidle',{timeout:30000})
 }
 const stockId=report.uat02g.entities.lines[0].stockId
 const stockRoute='/api/warehouse/'+stockId,stockUrl='/procurement/warehouse/'+stockId
 const stockTx=stockRoute+'/transactions'
 const stockFields=x=>({quantity:Number(x.quantity),reserved:Number(x.reservedQty),available:Number(x.availableQty)})
 const stockSetup=async(page,type,label,note)=>{
  await goto(page,stockUrl)
  const combo=page.locator('main').getByRole('combobox')
  assert.equal(await combo.count(),1)
  await combo.click();await page.getByRole('option',{name:label,exact:true}).click()
  await page.locator('#qty').fill('1')
  await page.locator('#notes').fill(note)
  const click=()=>page.getByRole('button',{name:'Применить',exact:true}).click()
  return click
 }
 const protectedProjects=[report.uat02a.entities.projectId,report.uat02f.entities.projectId,report.uat02g.entities.projectId]
 const protectedState=async()=>Promise.all(protectedProjects.map(async id=>({
  project:await read('/api/projects/'+id),
  finance:await read('/api/projects/'+id+'/finances'),
  transactions:sorted(await read('/api/transactions?projectId='+id)),
  payments:await read('/api/projects/'+id+'/payments')
 })))
 const baseProtected=await protectedState()
 const save=()=>fs.writeFile(path.join(out,'uat06-load.json'),JSON.stringify({sha:report.sha,...scope},null,2))
 const monitor=()=>sql("SELECT json_build_object('connections',count(*),'active',count(*) FILTER(WHERE state='active'),'lockWaiting',count(*) FILTER(WHERE wait_event_type='Lock'),'blocked',count(*) FILTER(WHERE cardinality(pg_blocking_pids(pid))>0),'maxBlockedQueryAgeMs',coalesce(max(extract(epoch from (clock_timestamp()-query_start))*1000) FILTER(WHERE wait_event_type='Lock'),0),'deadlocks',(SELECT deadlocks FROM pg_stat_database WHERE datname=current_database())) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()")
 for(const n of [5,10,20,50]){
  if(report.results.some(x=>x.status!=='pass'))break
  const fixture=await runMultiSupplier({...args,stamp:stamp+'-L'+n,surname,exception:false,loadFixture:n})
  if(fixture.state!=='prepared')break
  const tier={sessions:n,state:'preparing',fixture:fixture.entities,requests:[],actions:[],locks:[],errors:[],invariants:[],perClient:[],navigations:[],taskRefresh:null,setupExcluded:true}
  scope.tiers.push(tier);await save()
  await check('uat06-tier-'+n,manager.page,async()=>{
   const E=fixture.entities,pr='/api/projects/'+E.projectId,url='/projects/'+E.projectId,deal='/api/deals/'+E.dealId
   const pay=(await read(pr+'/payments')).find(x=>x.paymentType==='final')
   assert.equal(pay.status,'planned');assert.equal(cents(pay.plannedAmount),18000000)
   const initialFinance=await read(pr+'/finances'),initialPayments=await read(pr+'/payments'),initialTx=sorted(await read('/api/transactions?projectId='+E.projectId))
   assert.equal(cents(initialFinance.received),42000000)
   assert.equal(initialTx.filter(x=>x.type==='income'&&x.status==='confirmed').length,1)
   const startStage=(await read(pr)).ProjectStage.find(x=>x.status==='pending')
   assert.ok(startStage)
   const initialStock=await read(stockRoute)
   assert.deepEqual(stockFields(initialStock),{quantity:0,reserved:0,available:0})
   const initialMoves=sorted(initialStock.transactions)
   assert.deepEqual(await read('/api/purchase-requests?projectId='+E.projectId),[])
   const seedNote='UAT06-'+stamp+'-'+n+'-seed'
   await act(s.page,stockTx,'POST',await stockSetup(s.page,'in','Приём',seedNote),201)
   assert.deepEqual(stockFields(await read(stockRoute)),{quantity:1,reserved:0,available:1})
   const contexts=[],pages=[],pending=new Map(),finishes=[],workerErrors=[],activeNavigation=new WeakMap()
   const dState=await d.context.storageState(),sState=await s.context.storageState()
   let measuring=false,t0=0,active=0,peakClients=0,inflight=0,peakHTTP=0,sampling=false,samplePromise
   const startHTTP=()=>{inflight++;peakHTTP=Math.max(peakHTTP,inflight)}
   const finishHTTP=()=>{inflight--}
   const watch=(page,client)=>{
    page.on('request',req=>{
     if(!measuring)return
     const u=new URL(req.url())
     if(u.origin!==origin||!u.pathname.startsWith('/api/'))return
     pending.set(req,{source:'ui',client,method:req.method(),route:u.pathname,documentUrl:page.url(),atMs:performance.now()-t0,started:performance.now()});startHTTP()
    })
    page.on('response',res=>{
     const x=pending.get(res.request())
     if(x)x.responseStatus=res.status()
    })
    page.on('requestfinished',req=>{
     const x=pending.get(req);if(!x)return
     pending.delete(req);finishHTTP()
     const ms=performance.now()-x.started;delete x.started
     finishes.push(req.response().then(res=>tier.requests.push({...x,status:res?.status()??0,ms})))
    })
    page.on('requestfailed',req=>{
     const x=pending.get(req);if(!x)return
     pending.delete(req);finishHTTP();const ms=performance.now()-x.started;delete x.started
     const nav=activeNavigation.get(page)
     tier.requests.push({...x,status:0,ms,failedAtMs:performance.now()-t0,error:req.failure()?.errorText??'requestfailed',...(nav?{navigationId:nav.id}:{})})
    })
    page.on('pageerror',e=>{if(measuring)workerErrors.push({client,error:'pageerror '+String(e).slice(0,300)})})
   }
   // Only explicit, successful document navigation can justify a client
   // cancellation. A network error, server response, timeout, aborted write,
   // same-document refresh or context teardown is never exempted.
   const trackedGoto=async(page,client,url)=>{
    const from=page.url(),to=origin+url
    const nav={id:tier.navigations.length+1,client,from,to,startMs:performance.now()-t0,success:false}
    tier.navigations.push(nav);activeNavigation.set(page,nav)
    try{
     await goto(page,url)
     nav.actualUrl=page.url()
     nav.success=nav.actualUrl===to&&from!==to
    }finally{
     nav.endMs=performance.now()-t0;activeNavigation.delete(page)
    }
   }
   const direct=async(ctx,client,route)=>{
    const started=performance.now();startHTTP()
    let status=0,error
    try{const res=await ctx.request.get(origin+route,{timeout:10000});status=res.status();await res.body();await res.dispose()}
    catch(e){error=String(e).slice(0,300)}
    finally{finishHTTP();tier.requests.push({source:'api-read',client,method:'GET',route:route.split('?')[0],atMs:started-t0,ms:performance.now()-started,status,...(error?{error}:{})})}
   }
   const record=async(client,label,page,route,method,click,status)=>{
    const result=await act(page,route,method,click,status)
    tier.actions.push({client,label,route,method,status:result.status,ms:result.ms})
    return result
   }
   const payRoute='/api/project-payments/'+pay.id+'/record'
   const stockNotes=[2,3].map(i=>'UAT06-'+stamp+'-'+n+'-reserve-'+i)
   const taskTitle='УАТ06 задача '+stamp+' '+n
   const payClicks=[],reserveClicks=[]
   try{
    // Five heavyweight UI clients only. Remaining authenticated contexts have
    // independent HTTP request jars and no renderer pages.
    for(let i=0;i<n;i++){
     const ctx=await browser.newContext({storageState:i===2||i===3?sState:dState,viewport:{width:1280,height:850},locale:'ru-RU',serviceWorkers:'block'})
     contexts.push(ctx)
     if(i<5){
      await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
      const page=await ctx.newPage();pages.push(page);page.setDefaultTimeout(30000);watch(page,i)
     }
    }
    for(let i=0;i<2;i++){
     const page=pages[i];await goto(page,url)
     await page.locator('[data-project-payment-id="'+pay.id+'"]').getByRole('button',{name:'Платёж',exact:true}).click()
     const modal=page.getByRole('dialog',{name:'Зафиксировать платёж',exact:true})
     assert.equal(cents(await modal.locator('#pay-amount').inputValue()),18000000)
     payClicks.push(()=>modal.getByRole('button',{name:'Зафиксировать',exact:true}).click())
    }
    for(let i=2;i<4;i++)reserveClicks.push(await stockSetup(pages[i],'reserve','Резерв',stockNotes[i-2]))
    const fifth=pages[4]
    await goto(fifth,'/procurement/purchase-requests')
    await fifth.getByRole('button',{name:'Создать из спецификации',exact:true}).click()
    const purchaseModal=fifth.getByRole('dialog',{name:'Создать запросы из спецификации'})
    await purchaseModal.locator('#projectId').fill(fixture.title)
    await fifth.locator('[data-slot="entity-search-content"]').getByText(fixture.title,{exact:true}).click()
    await purchaseModal.getByRole('button',{name:'Предпросмотр групп',exact:true}).click()
    await purchaseModal.getByText('Найдено поставщиков: 2',{exact:true}).waitFor()
    await fifth.screenshot({path:path.join(out,'uat06-'+n+'-purchase-ready.png'),animations:'disabled'})
    const routes=[pr,pr+'/finances',pr+'/payments','/api/transactions?projectId='+E.projectId,stockRoute,'/api/purchase-requests?projectId='+E.projectId,'/api/tasks?projectId='+E.projectId,deal,'/api/invoices/'+report.uat02g.entities.lines[0].invoiceId]
    const supplyRoutes=[pr,pr+'/finances',stockRoute,'/api/purchase-requests?projectId='+E.projectId]
    // Warm up outside the measured interval; verify auth for every jar.
    for(const i of [0,2,4]){const res=await contexts[i].request.get(origin+stockRoute,{timeout:10000});assert.equal(res.status(),200);await res.dispose()}
    const lockBefore=await monitor()
    t0=performance.now();const deadline=t0+20000;measuring=true;sampling=true;tier.state='running'
    samplePromise=(async()=>{
     while(sampling){
      try{tier.locks.push({atMs:performance.now()-t0,...await monitor()})}
      catch(e){tier.errors.push({kind:'lock-sample',error:String(e).slice(0,300)})}
      if(sampling)await delay(250)
     }
    })()
    const workloads=contexts.map(async(ctx,i)=>{
     active++;peakClients=Math.max(peakClients,active);const started=performance.now()
     let reads=0
     try{
      if(i<2)await record(i,'final-payment-race',pages[i],payRoute,'POST',payClicks[i],[201,409])
      else if(i<4)await record(i,'stock-reserve-race',pages[i],stockTx,'POST',reserveClicks[i-2],[201,400])
      else if(i===4){
       const responses=[]
       const listener=res=>{if(new URL(res.url()).pathname==='/api/purchase-requests'&&res.request().method()==='POST')responses.push(res)}
       fifth.on('response',listener)
       const start=performance.now()
       try{
        await purchaseModal.getByRole('button',{name:'Создать 2 запрос(ов)',exact:true}).click()
        await purchaseModal.getByText('Создано запросов: 2. Запрошенные складские резервы сохранены.',{exact:true}).waitFor()
        assert.deepEqual(responses.map(r=>r.status()),[201,201])
        tier.actions.push({client:i,label:'grouped-purchase-create',route:'/api/purchase-requests',method:'POST',statuses:[201,201],ms:performance.now()-start})
       }finally{fifth.off('response',listener)}
       await fifth.screenshot({path:path.join(out,'uat06-'+n+'-purchase-created.png'),animations:'disabled'})
       await purchaseModal.getByRole('button',{name:'Готово',exact:true}).click()
       await trackedGoto(fifth,i,'/deals/'+E.dealId)
       await fifth.getByRole('button',{name:'Добавить задачу',exact:true}).click()
       const task=fifth.getByRole('dialog',{name:'Новая задача',exact:true})
       await task.locator('#task-title').fill(taskTitle)
       // Creating a task closes its dialog BEFORE asynchronous workflow sync
       // and task-list reload finish. Await the actual read and rendered task,
       // rather than interrupting the reload by immediately leaving the page.
       const [saved,refreshed]=await Promise.all([
        record(i,'task-create',fifth,'/api/tasks','POST',()=>task.getByRole('button',{name:'Создать задачу',exact:true}).click(),201),
        fifth.waitForResponse(r=>{
         const u=new URL(r.url())
         return u.origin===origin&&u.pathname==='/api/tasks'&&u.searchParams.get('dealId')===E.dealId&&r.request().method()==='GET'
        },{timeout:30000})
       ])
       tier.taskId=saved.body.data.id
       assert.equal(refreshed.status(),200)
       const refreshedBody=await refreshed.json()
       assert.equal(refreshedBody.data.filter(x=>x.id===tier.taskId&&x.title===taskTitle).length,1)
       await task.waitFor({state:'hidden'})
       await fifth.getByText(taskTitle,{exact:true}).waitFor({state:'visible'})
       tier.taskRefresh={status:refreshed.status(),taskId:tier.taskId,visible:true,atMs:performance.now()-t0}
       await trackedGoto(fifth,i,url)
       const row=fifth.locator('[data-project-stage-id="'+startStage.id+'"]')
       await record(i,'order-stage-start',fifth,pr+'/stages/'+startStage.id,'PATCH',()=>row.getByRole('button',{name:'Начать',exact:true}).click(),200)
       await row.getByText('В работе',{exact:true}).waitFor()
       await fifth.screenshot({path:path.join(out,'uat06-'+n+'-stage.png'),animations:'disabled'})
      }
     }catch(e){workerErrors.push({client:i,error:String(e).slice(0,1200)})}
     const set=i===2||i===3?supplyRoutes:routes
     do{await direct(ctx,i,set[(i+reads)%set.length]);reads++;if(performance.now()<deadline)await delay(150)}while(performance.now()<deadline)
     tier.perClient.push({client:i,role:i===2||i===3?'supply':'director',reads,elapsedMs:performance.now()-started})
     active--
    })
    await Promise.all(workloads)
    // Let measured browser API requests finish; pending/failed requests are
    // retained as errors rather than silently dropped.
    const drainUntil=performance.now()+10000
    while(pending.size&&performance.now()<drainUntil)await delay(50)
    measuring=false;sampling=false;await samplePromise;await Promise.all(finishes)
    tier.durationMs=performance.now()-t0
    for(const x of pending.values()){const ms=performance.now()-x.started;delete x.started;tier.requests.push({...x,ms,status:0,error:'unfinished after drain'})}
    const lockAfter=await monitor()
    tier.concurrency={peakClients,peakHTTP,actualClients:tier.perClient.length,writerPages:5}
    tier.lockSummary={samples:tier.locks.length,waitSamples:tier.locks.filter(x=>x.lockWaiting>0).length,maxWaiters:Math.max(0,...tier.locks.map(x=>x.lockWaiting)),maxBlocked:Math.max(0,...tier.locks.map(x=>x.blocked)),maxBlockedQueryAgeMs:Math.max(0,...tier.locks.map(x=>Number(x.maxBlockedQueryAgeMs))),deadlockDelta:Number(lockAfter.deadlocks)-Number(lockBefore.deadlocks)}
    tier.errors.push(...workerErrors)
    const expectedConflict=x=>x.source==='ui'&&x.method==='POST'&&((x.route===payRoute&&x.status===409)||(x.route===stockTx&&x.status===400))
    const classify=x=>{
     if(x.status>=200&&x.status<300)return 'success'
     if(expectedConflict(x))return 'expected-business-conflict'
     const nav=tier.navigations.find(n=>n.id===x.navigationId&&n.client===x.client)
     if(x.source==='ui'&&x.method==='GET'&&x.status===0&&x.error==='net::ERR_ABORTED'&&x.responseStatus===undefined&&nav?.success&&nav.from===x.documentUrl&&x.atMs<=nav.startMs&&x.failedAtMs>=nav.startMs&&x.failedAtMs<=nav.endMs){
      x.cancellationEvidence={reason:'explicit navigation left originating document before GET response',navigationId:nav.id,from:nav.from,to:nav.to,startedMs:nav.startMs,endedMs:nav.endMs}
      return 'expected-navigation-read-cancelled'
     }
     return 'unexpected-error'
    }
    for(const x of tier.requests)x.classification=classify(x)
    const cancelled=tier.requests.filter(x=>x.classification==='expected-navigation-read-cancelled')
    const unexpected=tier.requests.filter(x=>x.classification==='unexpected-error')
    const statuses={}
    for(const x of tier.requests)statuses[x.status]=(statuses[x.status]??0)+1
    const reads=tier.requests.filter(x=>x.method==='GET'),writes=tier.requests.filter(x=>x.method!=='GET')
    tier.metrics={total:tier.requests.length,read:statistics(reads),write:statistics(writes),all:statistics(tier.requests),successful:tier.requests.filter(x=>x.status>=200&&x.status<300).length,expectedConflicts:tier.requests.filter(expectedConflict).length,navigationReadCancellations:cancelled.length,rawHttpFailureCount:tier.requests.filter(x=>!(x.status>=200&&x.status<300)).length,server5xx:tier.requests.filter(x=>x.status>=500||x.responseStatus>=500).length,failedWrites:tier.requests.filter(x=>x.method!=='GET'&&x.classification==='unexpected-error').length,unexpected:unexpected.length,unexpectedErrorRate:tier.requests.length?unexpected.length/tier.requests.length:null,throughputPerSecond:Math.round(tier.requests.length/(tier.durationMs/1000)*100)/100,statuses,slowOver2s:tier.requests.filter(x=>x.ms>2000).length,slowOver5s:tier.requests.filter(x=>x.ms>5000).length}
    tier.metrics.reference={read:tier.metrics.read.p95!==null&&tier.metrics.read.p95<=500?'within':'above-or-missing',write:tier.metrics.write.p95!==null&&tier.metrics.write.p95<=2000?'within':'above-or-missing',notSLA:true}
    tier.navigationReadCancellations=cancelled
    tier.errors.push(...unexpected)
    tier.longTail=tier.requests.slice().sort((a,b)=>b.ms-a.ms).slice(0,20)
    const invariant=(name,expected,actual)=>{tier.invariants.push({name,expected,actual,match:JSON.stringify(expected)===JSON.stringify(actual)});assert.deepEqual(actual,expected,name)}
    const paymentResults=tier.actions.filter(x=>x.label==='final-payment-race').map(x=>x.status).sort()
    const reserveResults=tier.actions.filter(x=>x.label==='stock-reserve-race').map(x=>x.status).sort()
    invariant('payment race one commit',[201,409],paymentResults)
    invariant('stock race one reserve',[201,400],reserveResults)
    const payments=await read(pr+'/payments'),tx=sorted(await read('/api/transactions?projectId='+E.projectId)),fin=await read(pr+'/finances')
    const final=payments.find(x=>x.id===pay.id),pre=payments.find(x=>x.paymentType==='prepayment')
    invariant('prepayment unchanged',initialPayments.find(x=>x.paymentType==='prepayment'),pre)
    invariant('one final payment and ledger row',{status:'paid',received:18000000,count:2,total:60000000,finalRows:1,oldRowRetained:true,receivable:0},{status:final.status,received:cents(final.receivedAmount),count:tx.filter(x=>x.type==='income'&&x.status==='confirmed').length,total:tx.filter(x=>x.type==='income'&&x.status==='confirmed').reduce((a,x)=>a+cents(x.amount),0),finalRows:tx.filter(x=>x.id===final.transactionId&&x.type==='income'&&x.status==='confirmed'&&cents(x.amount)===18000000).length,oldRowRetained:initialTx.every(x=>tx.some(y=>JSON.stringify(y)===JSON.stringify(x))),receivable:cents(fin.receivable)})
    invariant('received sum',60000000,cents(fin.received))
    const stock=await read(stockRoute)
    invariant('stock reservation conservation',{quantity:1,reserved:1,available:0},stockFields(stock))
    const added=stock.transactions.filter(x=>!initialMoves.some(y=>y.id===x.id))
    invariant('only one receipt and one reservation',['in','reserve'],added.map(x=>x.type).sort())
    invariant('unallocated test movements',true,added.every(x=>x.projectId===null&&x.bomItemId===null&&x.reservationId===null&&Number(x.quantity)===1))
    const requests=await read('/api/purchase-requests?projectId='+E.projectId)
    invariant('two independent draft supplier requests',2,requests.length)
    for(const line of E.lines){
     const rows=requests.filter(x=>x.supplierId===line.supplierId)
     invariant('unique supplier '+line.supplierId,1,rows.length)
     invariant('request status','draft',rows[0].status)
     const items=await read('/api/purchase-requests/'+rows[0].id+'/items')
     invariant('one correct purchase line',{count:1,bom:line.bomItemId,quantity:line.quantity,price:line.price*100},{count:items.length,bom:items[0]?.bomItemId,quantity:Number(items[0]?.quantity),price:cents(items[0]?.price)})
    }
    const tasks=await read('/api/tasks?dealId='+E.dealId)
    invariant('exact task identity',[tier.taskId],tasks.filter(x=>x.title===taskTitle).map(x=>x.id))
    const project=await read(pr),linked=await read(deal),contract=await read('/api/contracts/'+E.contractId)
    invariant('project deal contract and stage',{project:E.projectId,deal:E.dealId,contract:E.contractId,linkedProject:E.projectId,linkedContract:E.contractId,number:contract.number,status:'active',stage:'active',amount:60000000},{project:project.id,deal:project.dealId,contract:project.contractId,linkedProject:linked.projectId,linkedContract:linked.contractId,number:project.externalNumber,status:project.status,stage:project.ProjectStage.find(x=>x.id===startStage.id).status,amount:cents(project.contractAmount)})
    const ids=[E.projectId,E.dealId,E.contractId,stockId];ids.forEach(x=>assert.match(x,/^[a-f0-9-]{36}$/i))
    const counts=await sql("SELECT json_build_object('projects',(SELECT count(*) FROM \"Project\" WHERE \"dealId\"='"+E.dealId+"'),'contracts',(SELECT count(*) FROM \"Contract\" WHERE \"dealId\"='"+E.dealId+"'),'payments',(SELECT count(*) FROM \"ProjectPayment\" WHERE \"projectId\"='"+E.projectId+"'),'addressedReserve',(SELECT coalesce(sum(remaining),0) FROM \"WarehouseReservation\" WHERE \"warehouseItemId\"='"+stockId+"'))")
    invariant('database identity and reserve',{projects:1,contracts:1,payments:2,addressedReserve:0},counts)
    invariant('accepted project records unchanged',baseProtected,await protectedState())
    invariant('all client contexts active',n,tier.concurrency.peakClients)
    invariant('at least one read per client',true,tier.perClient.length===n&&tier.perClient.every(x=>x.reads>=1))
    invariant('expected conflict count',2,tier.metrics.expectedConflicts)
    invariant('task list refresh verified before navigation',true,tier.taskRefresh?.status===200&&tier.taskRefresh?.taskId===tier.taskId&&tier.taskRefresh?.visible===true)
    invariant('zero server 5xx including failed responses',0,tier.metrics.server5xx)
    invariant('zero unexpected failed writes',0,tier.metrics.failedWrites)
    invariant('zero unexpected HTTP errors',0,tier.metrics.unexpected)
    invariant('zero worker or monitor errors',0,tier.errors.length)
    invariant('no deadlocks',0,tier.lockSummary.deadlockDelta)
    assert.ok(tier.lockSummary.samples>0)
    tier.state='verified'
   }finally{
    measuring=false;sampling=false;if(samplePromise)await samplePromise
    for(const ctx of contexts)await ctx.close()
    // Compensating ordinary stock controls, not accounting storno/return.
    // Always retain evidence if cleanup fails; the DB is disposable.
    try{
     const current=stockFields(await read(stockRoute))
     if(current.reserved===1)await act(s.page,stockTx,'POST',await stockSetup(s.page,'release','Разрезерв','UAT06-'+stamp+'-'+n+'-release'),201)
     const released=stockFields(await read(stockRoute))
     if(released.quantity===1&&released.available===1)await act(s.page,stockTx,'POST',await stockSetup(s.page,'out','Расход','UAT06-'+stamp+'-'+n+'-cleanup'),201)
     const restored=await read(stockRoute)
     assert.deepEqual(stockFields(restored),stockFields(initialStock))
     assert.deepEqual(sorted(restored.transactions.filter(x=>initialMoves.some(y=>y.id===x.id))),initialMoves)
     const added=restored.transactions.filter(x=>!initialMoves.some(y=>y.id===x.id))
     if(tier.state==='verified')assert.deepEqual(added.map(x=>x.type).sort(),['in','out','release','reserve'])
     tier.cleanup={expected:stockFields(initialStock),actual:stockFields(restored),newMovements:added.map(x=>({id:x.id,type:x.type,quantity:x.quantity,projectId:x.projectId,reservationId:x.reservationId})),originalMovementsUnchanged:true}
     assert.deepEqual(await protectedState(),baseProtected)
    }catch(e){tier.errors.push({kind:'cleanup',error:String(e).slice(0,1200)});tier.state='failed';throw e}
    finally{await save()}
   }
   tier.state='completed';await save()
  })
  if(report.results.at(-1).status!=='pass'){tier.state='failed';await save();break}
 }
 scope.integrity=scope.tiers.length===4&&scope.tiers.every(x=>x.state==='completed')?'pass':'fail'
 scope.state=scope.integrity==='pass'?'executed':'incomplete'
 scope.referenceRecommendation=scope.integrity!=='pass'?'NO-GO: integrity or execution incomplete':scope.tiers.every(t=>t.metrics.reference.read==='within'&&t.metrics.reference.write==='within')?'Within short-burst reference; validate real infrastructure, independent users and agreed SLA before production.':'Latency reference exceeded; profile slow routes and DB waits, repeat on representative staging; not an SLA pass.'
 await save()
 console.log('UAT06 '+JSON.stringify({state:scope.state,integrity:scope.integrity,tiers:scope.tiers.map(t=>({sessions:t.sessions,state:t.state,durationMs:t.durationMs,metrics:t.metrics,locks:t.lockSummary,errors:t.errors.length}))}))
}
