import assert from 'node:assert/strict'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {waitForSelectValue} from './crm-uat-wait.mjs'

// All positive writes originate in browser controls. Context requests are GET
// or explicitly rejected negative probes; no creation fixtures or SQL writes.
export async function runMultiSupplier({origin,out,report,check,visit,makeBomWorkbook,actors,admin,manager,foreign,roles,stamp,surname,exception=false,loadFixture=0}){
 assert.ok(!loadFixture||(!exception&&[5,10,20,50].includes(loadFixture)))
 const prefix=loadFixture?'uat06-setup-'+loadFixture:exception?'uat02g':'uat02f',planned=loadFixture?4:exception?37:33
 const scope=report[prefix]={state:'started',entities:{},transitions:[],access:[],gates:[
  'Partial physical receipt against one invoice/request requires allocation policy; current linked receipt is full only.',
  'WarehouseItem has optional location text, no independent warehouse dimension or transfer ledger; two distinct material cards are not two physical warehouses.',
  'Recorded contract/act signature status is synthetic, not a physical or qualified e-signature.',
  'Supplier response is entered by UI; purchase send records internal outbound evidence, not proof of actual external mail delivery.'
 ]}
 const title=(loadFixture?'УАТ Нагрузка ':exception?'УАТ Переделка ':'УАТ Комплекс ')+stamp, clientSurname=surname+(loadFixture?'-Нагрузка-'+({5:'А',10:'Б',20:'В',50:'Г'}[loadFixture]):exception?'-Третий':'-Второй')
 scope.title=title
 const contractAmount=exception?500000:600000,preAmount=exception?350000:420000,finalAmount=exception?150000:180000
 const reworkCost=5000
 if(exception)scope.gates.push('Internal rework is an additional installation visit at company expense, not a customer change order. Material return, reversing an issued BOM movement and post-acceptance warranty accounting require separate policy and linked reversal ledger; generic stock in is not a return.')
 let cancelled=[],rejectedApprovalId=null,reworkJob=null
 const negative=exception?(report.uat04={state:'started',planned:6,transitions:[],gates:[
  {id:'duplicate-purchase-identity',status:'open',detail:'No approved active request identity across independent group submissions. Do not equate transport replay rejection with semantic uniqueness.'},
  {id:'change-order-scope-atomicity',status:'open',detail:'Collection/detail read/create scope and atomic metadata/status transition need hardening; no positive write probe to vulnerable endpoint.'},
  {id:'partial-delivery',status:'gated',detail:'One invoice per delivery; allocation model not approved. Refuse quantity/allocations payloads; do not simulate receipt.'},
  {id:'warehouses',status:'open',detail:'Material identity is global; location is text, not distinct warehouse balance/transfer.'},
  {id:'return-storno',status:'open',detail:'No approved linked reversal/valuation workflow; generic stock in is not a return.'},
  {id:'post-acceptance-warranty',status:'open',detail:'No approved warranty cost/reopen accounting flow; UAT-02g correction was before acceptance.'},
  {id:'FIN-POLICY',status:'open',detail:'Overpayment, partial approval, tax, bonus, timezone and historic data remain owner policy gates.'}
 ]}):null
 const d=actors.get('director'),s=actors.get('supply'),t=actors.get('technologist'),installer=actors.get('installer')
 const p=manager.page,dp=d.page,sp=s.page,tp=t.page,ap=admin.page
 const lines=exception?[
  {name:'Панели Переделка '+stamp,article:'UAT-REWORK-PANEL-'+stamp,quantity:8,unit:'лист',price:4200,supplierName:'УАТ Ремонт Панели '+stamp,deliveryCost:1700,installCost:12000},
  {name:'Фурнитура Переделка '+stamp,article:'UAT-REWORK-FIT-'+stamp,quantity:20,unit:'шт',price:1250,supplierName:'УАТ Ремонт Фурнитура '+stamp,deliveryCost:1300,installCost:8000}
 ]:[
  {name:'Панели Комплекс '+stamp,article:'UAT-MULTI-PANEL-'+stamp,quantity:12,unit:'лист',price:5000,supplierName:'УАТ Панели '+stamp,deliveryCost:2500,installCost:15000},
  {name:'Фурнитура Комплекс '+stamp,article:'UAT-MULTI-FIT-'+stamp,quantity:30,unit:'шт',price:800,supplierName:'УАТ Фурнитура '+stamp,deliveryCost:1500,installCost:10000}
 ]
 const invoiceTotal=exception?5860000:8400000,firstInvoiceTotal=exception?3360000:6000000,secondInvoiceTotal=exception?2500000:2400000
 const cents=v=>{assert.ok(Number.isFinite(Number(v)));return Math.round(Number(v)*100)}
 const ev=(step,expected,actual)=>{scope.transitions.push({step,at:new Date().toISOString(),expected,actual});assert.deepEqual(actual,expected,step)}
 const read=async(route,actor=d)=>{const res=await actor.context.request.get(origin+route);assert.equal(res.status(),200,route+' '+await res.text());return (await res.json()).data}
 const deny=async(actor,method,route,data,status)=>{const res=await actor.context.request.fetch(origin+route,{method,...(data===undefined?{}:{data})});const body=await res.json();assert.equal(res.status(),status,method+' '+route+' '+JSON.stringify(body));assert.equal(Object.hasOwn(body,'data'),false);return {method,route,expected:status,actual:res.status(),message:body.message??body.error}}
 const act=async(page,route,method,click,status)=>{const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()===method),click()]);assert.equal(res.status(),status,method+' '+route+' '+await res.text());return (await res.json()).data}
 const shot=async(page,name,locator)=>{if(locator)await locator.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,prefix+'-'+name+'.png'),animations:'disabled'})}
 const step=(name,page,fn)=>report.results.every(x=>x.status==='pass')?check(prefix+'-'+name,page,fn):Promise.resolve()
 const negEvidence=(name,expected,actual)=>{
  negative.transitions.push({step:name,at:new Date().toISOString(),expected,actual})
  assert.deepEqual(actual,expected,name)
 }
 const neg=async(name,page,fn)=>{
  if(!exception)return
  await check('uat04-'+name,page,fn)
  assert.equal(report.results.at(-1).status,'pass','UAT-04 '+name+' failed')
 }
 const reject=async(actor,method,route,data,status)=>{
  const result=await deny(actor,method,route,data,status)
  negative.transitions.push({step:'reject',method,route,expected:status,actual:result.actual,message:result.message})
  return result
 }
 const chooseEntity=async(page,field,value,label=value)=>{await field.fill(value);await page.locator('[data-slot="entity-search-content"]').getByText(label,{exact:true}).click()}
 // Read-only evidence of actual outbound email log identity. No credentials,
 // no bodies, no data-changing SQL, and only the disposable UAT database.
 const requestMail=id=>{
  assert.match(id,/^[a-f0-9-]{36}$/i)
  const service=process.env.CRM_UAT_POSTGRES_CONTAINER
  assert.match(service??'',/^[a-f0-9]{64}$/i)
  const sql='BEGIN READ ONLY; SELECT coalesce(json_agg(t),\'[]\'::json) FROM (SELECT id,"purchaseRequestId","projectId","supplierId",direction,"sentAt" FROM "EmailLog" WHERE "purchaseRequestId"=\''+id+'\' ORDER BY id) t; COMMIT;'
  return JSON.parse(execFileSync('docker',['exec',service,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','crm_uat','-c',sql],{encoding:'utf8'}).trim())
 }
 const date=new Date().toISOString().slice(0,10)
 const stageDate=new Date(Date.now()+86400000).toISOString().slice(0,10)
 let contact,deal,offer,order,bom,task,pr,cr,url,payments,finalState
 await step('sales-ui',p,async()=>{
  await visit(p,'/crm/contacts',true,'manager_designer')
  await p.getByRole('button',{name:'Создать контакт',exact:true}).click()
  let modal=p.getByRole('dialog')
  await modal.getByPlaceholder('Иван',{exact:true}).fill('УАТ')
  await modal.getByPlaceholder('Иванов',{exact:true}).fill(clientSurname)
  await modal.getByPlaceholder('+7 999 123-45-67',{exact:true}).fill(loadFixture?'+79990008'+String(loadFixture).padStart(3,'0'):exception?'+79990006789':'+79990005678')
  await modal.getByPlaceholder('ivan@example.com',{exact:true}).fill('multi-'+stamp+'@example.invalid')
  contact=await act(p,'/api/contacts','POST',()=>modal.locator('button[type=submit]').click(),201)
  await modal.waitFor({state:'hidden'})
  await visit(p,'/deals',true,'manager_designer')
  await p.getByRole('button',{name:'Создать сделку',exact:true}).click()
  modal=p.getByRole('dialog',{name:'Новая сделка'})
  await modal.locator('#title').fill(title)
  await modal.locator('#amount').fill(String(contractAmount))
  await modal.getByRole('button',{name:'Добавить контакт',exact:true}).click()
   // Open the combobox before typing; a fill on the nested trigger could
  // toggle it closed and clear the query (2854f4e screenshot). Query a unique
  // phone, await the actual search response and select the persisted identity.
  const contactSearch=modal.getByPlaceholder('Поиск контакта...', {exact:true})
  await contactSearch.focus()
  await contactSearch.press('ArrowDown')
  const popup=p.locator('[data-slot="entity-search-content"]')
  await popup.waitFor({state:'visible'})
  assert.equal(await contactSearch.inputValue(),'')
  const phone=String(contact.phone)
  const lookup=p.waitForResponse(r=>{
   const u=new URL(r.url())
   return u.pathname==='/api/search/entities'&&u.searchParams.get('type')==='contact'&&u.searchParams.get('q')===phone
  })
  await contactSearch.pressSequentially(phone,{delay:30})
  const found=await lookup
  assert.equal(found.status(),200)
  const matches=(await found.json()).data.filter(x=>x.id===contact.id)
  assert.deepEqual(matches.map(x=>x.label),['УАТ '+clientSurname])
  await popup.getByText('УАТ '+clientSurname,{exact:true}).click()
  deal=await act(p,'/api/deals','POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
  await modal.waitFor({state:'hidden'})
  await visit(p,'/deals/'+deal.id,true,'manager_designer')
  await p.getByRole('button',{name:'Создать КП',exact:true}).click()
  await p.locator('#offer-title').fill('КП '+title)
  await p.locator('#offer-amount').fill(String(contractAmount))
  offer=await act(p,'/api/deals/'+deal.id+'/offers','POST',()=>p.locator('#offer-title').locator('..').locator('..').getByRole('button',{name:'Создать',exact:true}).click(),201)
  const row=p.locator('li').filter({has:p.getByRole('link',{name:offer.number,exact:true})})
  for(const status of ['sent','won']){
   await act(p,'/api/offers/'+offer.id,'PATCH',()=>row.locator('select').selectOption(status),200)
   await p.waitForLoadState('networkidle',{timeout:12000})
   assert.equal((await read('/api/offers/'+offer.id)).status,status)
  }
  order=await act(p,'/api/deals/'+deal.id+'/convert-to-project','POST',()=>p.getByRole('button',{name:'Создать проект и договор',exact:true}).click(),201)
  pr='/api/projects/'+order.project.id;cr='/api/contracts/'+order.contract.id;url='/projects/'+order.project.id
  scope.entities={contactId:contact.id,dealId:deal.id,offerId:offer.id,projectId:order.project.id,contractId:order.contract.id,lines}
  await p.waitForURL(u=>u.pathname===url)
  const saved=await read(pr),c=await read(cr),dl=await read('/api/deals/'+deal.id)
  ev('sale',{contact:contact.id,manager:manager.user.id,deal:deal.id,contract:c.id,amount:contractAmount*100,number:c.number,dealProject:saved.id,contractStatus:'draft'},{contact:saved.contactId,manager:saved.managerId,deal:saved.dealId,contract:saved.contractId,amount:cents(saved.contractAmount),number:saved.externalNumber,dealProject:dl.projectId,contractStatus:c.status})
  await shot(p,'sale',p.getByRole('heading',{name:title,exact:true}))
 })
 const payment=async(type,amount)=>{
  const stage=(await read(pr+'/payments')).find(x=>x.paymentType===type)
  assert.equal(cents(stage.plannedAmount),amount*100)
  await visit(dp,url,true,'director')
  const row=dp.locator('[data-project-payment-id="'+stage.id+'"]')
  await row.getByRole('button',{name:'Платёж',exact:true}).click()
  const modal=dp.getByRole('dialog',{name:'Зафиксировать платёж',exact:true})
  assert.equal(cents(await modal.locator('#pay-amount').inputValue()),amount*100)
  if(exception&&type==='final'){
   const old={stages:await read(pr+'/payments'),tx:await read('/api/transactions?projectId='+order.project.id),fin:await read(pr+'/finances')}
   const bad='/api/project-payments/'+stage.id+'/record'
   for(const [value,status] of [[-1,400],[0,400],[amount+1,409]])await deny(d,'POST',bad,{amount:value,paymentMethod:'bank'},status)
   ev('invalid-payment-rollback',old,{stages:await read(pr+'/payments'),tx:await read('/api/transactions?projectId='+order.project.id),fin:await read(pr+'/finances')})
  }
  await modal.locator('#pay-amount').fill(String(amount))
  await act(dp,'/api/project-payments/'+stage.id+'/record','POST',()=>modal.getByRole('button',{name:'Зафиксировать',exact:true}).click(),201)
  await modal.waitFor({state:'hidden'})
  const saved=(await read(pr+'/payments')).find(x=>x.id===stage.id)
  const tx=(await read('/api/transactions?projectId='+order.project.id)).find(x=>x.id===saved.transactionId)
  assert.ok(saved.receivedAt&&tx?.id)
  ev('payment-'+type,{status:'paid',amount:amount*100,tx:amount*100,actor:d.user.id,project:order.project.id},{status:saved.status,amount:cents(saved.receivedAmount),tx:cents(tx.amount),actor:tx.createdBy,project:tx.projectId})
  await row.getByText('Оплачено',{exact:true}).waitFor()
  if(exception){
   const old={stages:await read(pr+'/payments'),tx:await read('/api/transactions?projectId='+order.project.id),fin:await read(pr+'/finances')}
   await deny(d,'POST','/api/project-payments/'+stage.id+'/record',{amount,paymentMethod:'bank'},409)
   ev('payment-replay-'+type,old,{stages:await read(pr+'/payments'),tx:await read('/api/transactions?projectId='+order.project.id),fin:await read(pr+'/finances')})
  }
  await shot(dp,'payment-'+type,row)
 }
 await step('kickoff-ui',p,async()=>{
  payments=await read(pr+'/payments')
  ev('payment-plan',[preAmount*100,finalAmount*100],['prepayment','final'].map(k=>cents(payments.find(x=>x.paymentType===k).plannedAmount)))
  await visit(p,'/contracts/'+order.contract.id,true,'manager_designer')
  await p.getByRole('button',{name:'Изменить',exact:true}).click()
  await p.locator('#status').click()
  await p.getByRole('option',{name:'Подписан',exact:true}).click()
  await act(p,cr,'PATCH',()=>p.getByRole('button',{name:'Сохранить',exact:true}).click(),200)
  assert.equal((await read(cr)).status,'signed')
  await payment('prepayment',preAmount)
  await visit(p,url,true,'manager_designer')
  await act(p,pr,'PATCH',()=>p.getByRole('button',{name:'Начать выполнение',exact:true}).click(),200)
  assert.equal((await read(pr)).status,'active')
 })
 await step('measurement-bom-ui',tp,async()=>{
  await visit(dp,url,true,'director')
  await dp.getByRole('button',{name:'Замер #2',exact:true}).click()
  const modal=dp.getByRole('dialog',{name:'Замер #2 (полный)'})
  await modal.locator('#meas-desc').fill('Контрольный замер комплексного заказа')
  await chooseEntity(dp,modal.locator('#meas-assignee'),'UAT technologist')
  task=await act(dp,'/api/tasks','POST',()=>modal.getByRole('button',{name:'Создать задачу',exact:true}).click(),201)
  await modal.getByRole('button',{name:'Готово',exact:true}).click()
  await visit(tp,'/tasks',true,'technologist')
  const row=tp.getByRole('row').filter({hasText:'Замер #2 (полный) — '+title})
  await row.getByRole('link',{name:'проект',exact:true}).click()
  await tp.waitForURL(u=>u.pathname===url)
  const file=path.join(out,prefix+'-bom.xlsx')
  makeBomWorkbook(file,[['Наименование','Артикул','Количество','Единица','Цена'],...lines.map(x=>[x.name,x.article,x.quantity,x.unit,x.price])])
  const [chooser]=await Promise.all([tp.waitForEvent('filechooser'),tp.getByRole('button',{name:'Загрузить Excel',exact:true}).click()])
  await chooser.setFiles(file)
  await tp.getByText('Спецификация — Предпросмотр',{exact:true}).waitFor()
  await shot(tp,'bom-preview',tp.getByRole('button',{name:'Подтвердить и создать спецификацию',exact:true}))
  bom=await act(tp,'/api/bom','POST',()=>tp.getByRole('button',{name:'Подтвердить и создать спецификацию',exact:true}).click(),201)
  scope.entities.bomId=bom.id;scope.entities.measurementId=task.id
  const b=await read('/api/bom?projectId='+order.project.id)
  ev('bom',lines.map(x=>({article:x.article,q:x.quantity,price:x.price*100})),lines.map(x=>{const i=b.items.find(y=>y.article===x.article);assert.ok(i);x.bomItemId=i.id;return {article:i.article,q:Number(i.quantity),price:cents(i.price)}}))
  await visit(tp,'/tasks',true,'technologist')
  await act(tp,'/api/tasks/'+task.id,'PATCH',()=>tp.getByRole('row').filter({hasText:'Замер #2 (полный) — '+title}).getByRole('button',{name:'Готово',exact:true}).click(),200)
  assert.equal((await read('/api/tasks?projectId='+order.project.id)).find(x=>x.id===task.id).status,'done')
 })
 await step('two-suppliers-ui',sp,async()=>{
  for(const l of lines){
   await visit(sp,'/procurement/counterparties',true,'supply')
   await sp.getByRole('button',{name:'Создать',exact:true}).click()
   const modal=sp.getByRole('dialog',{name:'Новый контрагент'})
   await modal.locator('#name').fill(l.supplierName)
   await modal.getByText('Выберите тип',{exact:true}).click()
   await sp.getByRole('option',{name:'Поставщик',exact:true}).click()
   await modal.locator('#email').fill(l.article.toLowerCase()+'@example.invalid')
   const supplier=await act(sp,'/api/counterparties','POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
   l.supplierId=supplier.id
   await modal.waitFor({state:'hidden'})
  }
  await visit(sp,url,true,'supply')
  for(const l of lines){
   const row=sp.locator('[data-bom-item-id="'+l.bomItemId+'"]')
   await row.getByPlaceholder('Выберите поставщика',{exact:true}).fill(l.supplierName)
   await act(sp,'/api/bom/items/'+l.bomItemId,'PATCH',()=>sp.locator('[data-slot="entity-search-content"]').getByText(l.supplierName,{exact:true}).click(),200)
   await sp.locator('[data-slot="entity-search-content"]').waitFor({state:'hidden'})
  }
  await visit(dp,url,true,'director')
  await act(dp,'/api/bom/'+bom.id+'/lock','POST',()=>dp.getByRole('button',{name:'Заблокировать',exact:true}).click(),200)
  const b=await read('/api/bom?projectId='+order.project.id)
  ev('supplier-assignment',{status:'locked',ids:lines.map(x=>x.supplierId)},{status:b.status,ids:lines.map(x=>b.items.find(i=>i.id===x.bomItemId).supplierId)})
 })
 if(loadFixture){
  const cases=report.results.filter(x=>x.id.startsWith(prefix+'-'))
  scope.executed=cases.length;scope.planned=planned
  scope.state=cases.length===planned&&cases.every(x=>x.status==='pass')?'prepared':'failed'
  return scope
 }
 const createRequests=async()=>{
  for(const l of lines)assert.deepEqual((await read('/api/warehouse?search='+encodeURIComponent(l.article))).filter(x=>x.article===l.article),[])
  await visit(sp,'/procurement/purchase-requests',true,'supply')
  await sp.getByRole('button',{name:'Создать из спецификации',exact:true}).click()
  const modal=sp.getByRole('dialog',{name:'Создать запросы из спецификации'})
  await chooseEntity(sp,modal.locator('#projectId'),title)
  await modal.getByRole('button',{name:'Предпросмотр групп',exact:true}).click()
  await modal.getByText('Найдено поставщиков: 2',{exact:true}).waitFor()
  await shot(sp,cancelled.length?'group-preview-retry':'group-preview',modal)
  const responses=[]
  const onResponse=r=>{if(new URL(r.url()).pathname==='/api/purchase-requests'&&r.request().method()==='POST')responses.push(r)}
  sp.on('response',onResponse)
  try{
   await modal.getByRole('button',{name:'Создать 2 запрос(ов)',exact:true}).click()
   await modal.getByText('Создано запросов: 2. Запрошенные складские резервы сохранены.',{exact:true}).waitFor()
   assert.deepEqual(responses.map(r=>r.status()),[201,201])
  }finally{sp.off('response',onResponse)}
  const list=await read('/api/purchase-requests?projectId='+order.project.id)
  assert.equal(list.length,cancelled.length+2)
  const active=list.filter(x=>x.status!=='cancelled')
  assert.equal(active.length,2)
  for(const l of lines){
   const req=active.find(x=>x.supplierId===l.supplierId)
   assert.ok(req);l.requestId=req.id;l.requestNumber=req.number
   const items=await read('/api/purchase-requests/'+req.id+'/items')
   assert.equal(items.length,1);l.purchaseItemId=items[0].id
   ev('request-'+l.article,{project:order.project.id,supplier:l.supplierId,bom:l.bomItemId,q:l.quantity,price:l.price*100,status:'draft'},{project:req.projectId,supplier:req.supplierId,bom:items[0].bomItemId,q:Number(items[0].quantity),price:cents(items[0].price),status:req.status})
  }
  await shot(sp,cancelled.length?'group-created-retry':'group-created',modal)
  await modal.getByRole('button',{name:'Готово',exact:true}).click()
 }
 await step('grouped-requests-ui',sp,createRequests)
 if(exception)await step('cancel-and-recreate-requests-ui',p,async()=>{
  for(const l of lines){
   const id=l.requestId,root='/api/purchase-requests/'+id
   await visit(p,'/procurement/purchase-requests/'+id,true,'manager_designer')
   await p.getByRole('combobox',{name:'Статус заявки',exact:true}).click()
   await act(p,root+'/status','PATCH',()=>p.getByRole('option',{name:'Отменён',exact:true}).click(),200)
   const req=await read(root)
   assert.equal(req.status,'cancelled')
   const line=(await read(root+'/items'))[0]
   assert.deepEqual(requestMail(id),[])
   await deny(manager,'POST',root+'/send',{},409)
   await deny(manager,'PATCH','/api/purchase-requests/items/'+line.id+'/receive',{},409)
   ev('cancelled-request-immutable-'+id,{request:req,mail:[],item:line},{request:await read(root),mail:requestMail(id),item:(await read(root+'/items'))[0]})
   cancelled.push({requestId:id,purchaseItemId:line.id,supplierId:l.supplierId,record:req})
   await shot(p,'cancelled-'+l.article,p.getByRole('heading',{name:new RegExp(l.requestNumber)}))
  }
  scope.entities.cancelledRequests=cancelled.map(({record,...x})=>x)
  await createRequests()
  assert.equal(new Set([...cancelled.map(x=>x.requestId),...lines.map(x=>x.requestId)]).size,4)
  for(const l of lines)assert.deepEqual((await read('/api/warehouse?search='+encodeURIComponent(l.article))).filter(x=>x.article===l.article),[])
  const list=await read('/api/purchase-requests?projectId='+order.project.id)
  ev('request-retry',{cancelled:2,draft:2,unique:4},{cancelled:list.filter(x=>x.status==='cancelled').length,draft:list.filter(x=>x.status==='draft').length,unique:new Set(list.map(x=>x.id)).size})
 })
 if(exception&&report.results.every(x=>x.status==='pass'))await neg('purchase-invalid-scope',p,async()=>{
  const root='/api/purchase-requests',l=lines[0],id=l.requestId
  const snapshot=async()=>({requests:await read(root+'?projectId='+order.project.id),items:await read(root+'/'+id+'/items'),mail:requestMail(id)})
  const before=await snapshot(),payload={projectId:order.project.id,supplierId:l.supplierId,items:[{bomItemId:l.bomItemId,quantity:l.quantity,price:l.price}]}
  for(const qty of [0,-1])await reject(manager,'POST',root,{...payload,items:[{...payload.items[0],quantity:qty}]},400)
  await reject(manager,'POST',root,{...payload,items:[{...payload.items[0],bomItemId:randomUUID()}]},404)
  const postForeign=await reject(foreign,'POST',root,payload,404)
  const postMissing=await reject(foreign,'POST',root,{...payload,projectId:randomUUID()},404)
  assert.equal(postForeign.message,postMissing.message)
  const foreignItems=await reject(foreign,'GET',root+'/'+id+'/items',undefined,404)
  const missingItems=await reject(foreign,'GET',root+'/'+randomUUID()+'/items',undefined,404)
  assert.equal(foreignItems.message,missingItems.message)
  await reject(foreign,'PATCH',root+'/'+id,{notes:'forbidden'},404)
  negEvidence('purchase-invalid-and-scope-rollback',before,await snapshot())
 })
 for(const [i,l] of lines.entries()){
  await step('supplier-response-'+i,p,async()=>{
   const root='/api/purchase-requests/'+l.requestId
   await visit(p,'/procurement/purchase-requests/'+l.requestId,true,'manager_designer')
   await act(p,root+'/send','POST',()=>p.getByRole('button',{name:'Отправить',exact:true}).click(),200)
   if(exception){
    const sent=await read(root),items=await read(root+'/items'),mail=requestMail(l.requestId)
    assert.equal(mail.length,1)
    assert.equal(mail[0].direction,'outbound')
    assert.equal(mail[0].projectId,order.project.id)
    assert.equal(mail[0].supplierId,l.supplierId)
    await deny(manager,'POST',root+'/send',{},409)
    ev('send-replay-'+i,{request:sent,items,mail},{request:await read(root),items:await read(root+'/items'),mail:requestMail(l.requestId)})
   }
   const row=p.getByRole('table',{name:'Сверка ответа поставщика',exact:true}).locator('tbody tr[data-purchase-item-id="'+l.purchaseItemId+'"]')
   const fields=row.getByRole('spinbutton')
   if(i===0){
    // Partial availability is supplier correspondence, not physical receipt.
    await fields.nth(0).fill(String(l.quantity/2))
    await fields.nth(1).fill('3')
    await act(p,'/api/purchase-requests/items/'+l.purchaseItemId,'PATCH',()=>p.getByRole('button',{name:'Сохранить сверку',exact:true}).click(),200)
    await p.waitForLoadState('networkidle',{timeout:12000})
    const partial=(await read(root+'/items'))[0]
    ev('partial-supplier-answer',{ordered:l.quantity,confirmed:l.quantity/2,status:'sent',physicalCards:0},{ordered:Number(partial.quantity),confirmed:Number(partial.availableQty),status:(await read(root)).status,physicalCards:(await read('/api/warehouse?search='+encodeURIComponent(l.article))).filter(x=>x.article===l.article).length})
    await shot(p,'partial-supplier-answer',row)
   }
   await fields.nth(0).fill(String(l.quantity))
   await fields.nth(1).fill(String(3+i))
   await act(p,'/api/purchase-requests/items/'+l.purchaseItemId,'PATCH',()=>p.getByRole('button',{name:'Сохранить сверку',exact:true}).click(),200)
   await p.waitForLoadState('networkidle',{timeout:12000})
   await p.getByRole('combobox',{name:'Статус заявки',exact:true}).click()
   await act(p,root+'/status','PATCH',()=>p.getByRole('option',{name:'Ответ получен',exact:true}).click(),200)
   const req=await read(root),item=(await read(root+'/items'))[0]
   assert.ok(req.sentAt&&req.responseAt)
   ev('response-'+i,{status:'responded',q:l.quantity,days:3+i,available:true},{status:req.status,q:Number(item.availableQty),days:item.deliveryDays,available:item.available})
   assert.deepEqual((await read('/api/warehouse?search='+encodeURIComponent(l.article))).filter(x=>x.article===l.article),[])
   await shot(p,'response-'+i,row)
  })
  await step('invoice-'+i,sp,async()=>{
   l.invoiceNumber='UAT-MULTI-INV-'+stamp+'-'+i
   await visit(sp,'/procurement/invoices',true,'supply')
   await sp.getByRole('button',{name:'Загрузить счёт',exact:true}).click()
   const modal=sp.getByRole('dialog',{name:'Загрузить счёт (вручную)'})
   await chooseEntity(sp,modal.locator('#projectId'),title)
   await chooseEntity(sp,modal.getByPlaceholder('Выберите поставщика',{exact:true}),l.supplierName)
   await modal.getByRole('combobox',{name:'Заявка на закупку',exact:true}).click()
   await sp.getByRole('option',{name:l.requestNumber,exact:true}).click()
   await modal.locator('#invoiceNumber').fill(l.invoiceNumber)
   await modal.getByPlaceholder('Наименование',{exact:true}).fill(l.name)
   await modal.getByPlaceholder('Кол-во',{exact:true}).fill(String(l.quantity))
   await modal.getByPlaceholder('Цена',{exact:true}).fill(String(l.price))
   const invoice=await act(sp,'/api/invoices','POST',()=>modal.getByRole('button',{name:'Создать счёт',exact:true}).click(),201)
   l.invoiceId=invoice.id
   await modal.waitFor({state:'hidden'})
   await visit(sp,'/procurement/invoices/'+invoice.id,true,'supply')
   const items=await read('/api/invoices/'+invoice.id+'/items')
   assert.equal(items.length,1);l.invoiceItemId=items[0].id
   const other=lines[1-i]
   const wrong=await deny(s,'POST','/api/invoices/items/'+l.invoiceItemId+'/match',{bomItemId:other.bomItemId},404)
   ev('cross-supplier-match-denied-'+i,items,await read('/api/invoices/'+invoice.id+'/items'))
   scope.transitions.push({step:'cross-supplier-status-'+i,expected:404,actual:wrong.actual})
   const select=sp.getByRole('combobox',{name:'Сопоставление позиции '+l.name,exact:true})
   await act(sp,'/api/invoices/items/'+l.invoiceItemId+'/match','POST',()=>select.selectOption(l.bomItemId),200)
   await act(sp,'/api/invoices/'+invoice.id+'/recompute','POST',()=>sp.getByRole('button',{name:'Пересчитать статус',exact:true}).click(),200)
   assert.equal((await read('/api/invoices/'+invoice.id)).status,'verified')
   await visit(dp,'/procurement/invoices/'+invoice.id,true,'director')
   await act(dp,'/api/invoices/'+invoice.id+'/approve','POST',()=>dp.getByRole('button',{name:'Одобрить',exact:true}).click(),200)
   const stored=await read('/api/invoices/'+invoice.id),item=(await read('/api/invoices/'+invoice.id+'/items'))[0]
   ev('invoice-'+i,{project:order.project.id,supplier:l.supplierId,request:l.requestId,status:'approved',amount:l.quantity*l.price*100,bom:l.bomItemId,matched:true},{project:stored.projectId,supplier:stored.supplierId,request:stored.purchaseRequestId,status:stored.status,amount:cents(stored.totalAmount),bom:item.bomItemId,matched:item.isMatch})
   await shot(dp,'invoice-'+i,dp.getByRole('table',{name:'Позиции счёта',exact:true}))
  })
  await step('delivery-create-'+i,sp,async()=>{
   l.tracking='UAT-MULTI-DEL-'+stamp+'-'+i
   await visit(sp,'/procurement/deliveries',true,'supply')
   await sp.getByRole('button',{name:'Новая поставка',exact:true}).click()
   const modal=sp.getByRole('dialog',{name:'Новая поставка'})
   await modal.getByText('Выберите счёт',{exact:true}).click()
   await sp.getByRole('option',{name:l.invoiceNumber,exact:true}).click()
   await modal.locator('#from').fill('Склад поставщика '+(i+1))
   await modal.locator('#to').fill('Зона производства '+(i+1))
   await modal.locator('#carrier').fill('Перевозчик УАТ '+(i+1))
   await modal.locator('#tracking').fill(l.tracking)
   await modal.locator('#cost').fill(String(l.deliveryCost))
   const delivery=await act(sp,'/api/deliveries','POST',()=>modal.getByRole('button',{name:'Создать поставку',exact:true}).click(),201)
   l.deliveryId=delivery.id
   await modal.waitFor({state:'hidden'})
   const stored=await read('/api/deliveries/'+delivery.id)
   ev('delivery-'+i,{project:order.project.id,supplier:l.supplierId,invoice:l.invoiceId,status:'pending',cost:l.deliveryCost*100},{project:stored.projectId,supplier:stored.supplierId,invoice:stored.invoiceId,status:stored.status,cost:cents(stored.cost)})
  })
 }
 const stock=async l=>(await read('/api/warehouse?search='+encodeURIComponent(l.article))).filter(x=>x.article===l.article)
 for(const [i,l] of lines.entries()){
  await step('separate-receipt-'+i,sp,async()=>{
   const route='/api/deliveries/'+l.deliveryId
   const before=await read(route)
   const duplicate=await deny(s,'POST','/api/deliveries',{projectId:order.project.id,supplierId:l.supplierId,invoiceId:l.invoiceId},409)
   const receipt=await deny(manager,'PATCH','/api/purchase-requests/items/'+l.purchaseItemId+'/receive',{},409)
   ev('duplicate-and-direct-receipt-denied-'+i,before,await read(route))
   ev('no-stock-before-receipt-'+i,[],await stock(l))
   scope.transitions.push({step:'duplicate-and-direct-status-'+i,expected:[409,409],actual:[duplicate.actual,receipt.actual]})
   await visit(sp,'/procurement/deliveries/'+l.deliveryId,true,'supply')
   for(const [status,label] of [['shipped','Отгружена'],['in_transit','В пути'],['delivered','Доставлена']]){
    await sp.getByText('Выберите статус',{exact:true}).click()
    await sp.getByRole('option',{name:label,exact:true}).click()
    await act(sp,route+'/status','PATCH',()=>sp.getByRole('button',{name:'Применить',exact:true}).click(),200)
    const v=await read(route)
    assert.equal(v.status,status)
    assert.equal(!!v.actualDate,status==='delivered')
    assert.equal((await stock(l)).length,status==='delivered'?1:0)
    await sp.getByRole('heading',{name:/Поставка/}).getByText(label,{exact:true}).waitFor()
    if(status==='in_transit'){
     if(exception&&i===0){
      await neg('closed-period-ui-rollback',dp,async()=>{
       const month=date.slice(0,7),quarter=date.slice(0,4)+'-Q'+Math.ceil(Number(date.slice(5,7))/3)
       const periods='/api/accounting/periods',periodUrl='/accounting/periods'
       const snapshot=async()=>({delivery:await read(route),invoice:await read('/api/invoices/'+l.invoiceId),request:await read('/api/purchase-requests/'+l.requestId),stock:await stock(l),payments:await read(pr+'/payments'),finance:await read(pr+'/finances'),tx:(await read('/api/transactions?projectId='+order.project.id)).sort((a,b)=>a.id.localeCompare(b.id))})
       const before=await snapshot(),final=before.payments.find(x=>x.paymentType==='final')
       assert.equal(before.delivery.status,'in_transit')
       assert.equal(final.status,'planned')
       assert.equal(cents(final.plannedAmount),finalAmount*100)
       assert.equal(before.stock.length,0)
       const initial=await read(periods)
       assert.ok(!initial.some(x=>[month,quarter,date.slice(0,4)].includes(x.period)&&x.isClosed),'expected disposable open period')
       const close=async(period)=>{
        await visit(dp,periodUrl,true,'director')
        await dp.getByRole('textbox',{name:'Период',exact:true}).fill(period)
        await dp.getByRole('textbox',{name:'Примечание',exact:true}).fill('УАТ-04 изолированная блокировка')
        const row=await act(dp,periods+'/close','POST',()=>dp.getByRole('button',{name:'Закрыть период',exact:true}).click(),201)
        assert.equal(row.period,period);assert.equal(row.isClosed,true)
        const card=dp.getByTestId('period-'+period)
        await card.getByText('Закрыт',{exact:true}).waitFor()
        await shot(dp,'uat04-period-closed-'+period,card)
        return row
       }
       const reopen=async(row)=>{
        await visit(dp,periodUrl,true,'director')
        const card=dp.getByTestId('period-'+row.period)
        await card.getByRole('button',{name:'Переоткрыть',exact:true}).click()
        await card.getByRole('textbox',{name:'Причина переоткрытия',exact:true}).fill('УАТ-04 завершена проверка блокировки')
        const opened=await act(dp,periods+'/'+row.id+'/reopen','POST',()=>card.getByRole('button',{name:'Подтвердить переоткрытие',exact:true}).click(),200)
        assert.equal(opened.isClosed,false);assert.equal(opened.isReopened,true);assert.equal(opened.reopenedBy,d.user.id)
        await card.getByText('Переоткрыт',{exact:true}).waitFor()
        await shot(dp,'uat04-period-reopened-'+row.period,card)
       }
       const payRoute='/api/project-payments/'+final.id+'/record'
       const payPayload={amount:finalAmount,paymentMethod:'bank',transactionDate:date+'T12:00:00Z'}
       const closed=await close(month)
       const rejected=await reject(d,'POST',payRoute,payPayload,409)
       assert.match(rejected.message,/закрыт/i)
       // Real browser action, expected error: legal in_transit -> delivered
       // would write stock; the financial period trigger must roll it back.
       await sp.getByText('Выберите статус',{exact:true}).click()
       await sp.getByRole('option',{name:'Доставлена',exact:true}).click()
       const [receipt]=await Promise.all([sp.waitForResponse(r=>new URL(r.url()).pathname===route+'/status'&&r.request().method()==='PATCH'),sp.getByRole('button',{name:'Применить',exact:true}).click()])
       const error=await receipt.json()
       assert.equal(receipt.status(),409,JSON.stringify(error))
       assert.equal(Object.hasOwn(error,'data'),false)
       assert.match(error.message,/закрыт/i)
       await sp.getByText(error.message,{exact:true}).waitFor()
       await shot(sp,'uat04-closed-period-receipt',sp.getByText(error.message,{exact:true}))
       negEvidence('closed-month-receipt-status',409,receipt.status())
       negEvidence('closed-month-atomic-rollback',before,await snapshot())
       const parent=await close(quarter)
       await reopen(closed)
       const child=await reject(d,'POST',payRoute,payPayload,409)
       assert.match(child.message,/закрыт/i)
       assert.ok(child.message.includes(quarter),child.message)
       const secondReceipt=await reject(s,'PATCH',route+'/status',{status:'delivered'},409)
       assert.match(secondReceipt.message,/закрыт/i)
       negEvidence('closed-parent-atomic-rollback',before,await snapshot())
       await reopen(parent)
       const restored=await read(periods)
       assert.ok(restored.filter(x=>[month,quarter].includes(x.period)).every(x=>!x.isClosed&&x.isReopened))
       negEvidence('period-reopen-no-fabricated-fact',before,await snapshot())
       await visit(sp,'/procurement/deliveries/'+l.deliveryId,true,'supply')
      })
      await neg('partial-allocation-boundary',sp,async()=>{
       const prior={delivery:await read(route),invoice:await read('/api/invoices/'+l.invoiceId),request:await read('/api/purchase-requests/'+l.requestId),stock:await stock(l)}
       for(const payload of [{status:'delivered',quantity:l.quantity/2},{status:'delivered',allocations:[{invoiceItemId:l.invoiceItemId,quantity:l.quantity/2}]}]){
        await reject(s,'PATCH',route+'/status',payload,400)
       }
       await reject(s,'POST','/api/deliveries',{projectId:order.project.id,supplierId:l.supplierId,invoiceId:l.invoiceId},409)
       await reject(manager,'PATCH','/api/purchase-requests/items/'+l.purchaseItemId+'/receive',{},409)
       negEvidence('partial-allocation-no-receipt',prior,{delivery:await read(route),invoice:await read('/api/invoices/'+l.invoiceId),request:await read('/api/purchase-requests/'+l.requestId),stock:await stock(l)})
      })
     }
     // Use an otherwise legal delivered transition; adding a partial quantity
     // must fail without changing the shipment, invoice, request or stock.
     const previous={delivery:v,invoice:await read('/api/invoices/'+l.invoiceId),request:await read('/api/purchase-requests/'+l.requestId),stock:await stock(l)}
     const rejected=await deny(s,'PATCH',route+'/status',{status:'delivered',quantity:l.quantity/2},400)
     ev('partial-receipt-denied-'+i,previous,{delivery:await read(route),invoice:await read('/api/invoices/'+l.invoiceId),request:await read('/api/purchase-requests/'+l.requestId),stock:await stock(l)})
     scope.transitions.push({step:'partial-receipt-status-'+i,expected:400,actual:rejected.actual})
    }
   }
   const cards=await stock(l);assert.equal(cards.length,1)
   l.stockId=cards[0].id
   const card=await read('/api/warehouse/'+l.stockId)
   const moves=card.transactions.filter(x=>x.projectId===order.project.id)
   assert.equal(moves.length,1)
   ev('receipt-'+i,{q:l.quantity,reserved:0,available:l.quantity,type:'in',delivery:l.deliveryId,invoiceLine:l.invoiceItemId,purchaseLine:l.purchaseItemId,bom:l.bomItemId},{q:Number(card.quantity),reserved:Number(card.reservedQty),available:Number(card.availableQty),type:moves[0].type,delivery:moves[0].deliveryId,invoiceLine:moves[0].deliveryInvoiceItemId,purchaseLine:moves[0].purchaseRequestItemId,bom:moves[0].bomItemId})
   assert.equal((await read('/api/purchase-requests/'+l.requestId)).status,'closed')
   assert.equal((await read('/api/purchase-requests/'+l.requestId+'/items'))[0].itemStatus,'received')
   await deny(s,'PATCH',route+'/status',{status:'delivered'},409)
   assert.deepEqual(await read('/api/warehouse/'+l.stockId),card)
   if(i===0){
    assert.deepEqual(await stock(lines[1]),[])
    assert.equal((await read('/api/purchase-requests/'+lines[1].requestId)).status,'responded')
    assert.equal((await read('/api/deliveries/'+lines[1].deliveryId)).status,'pending')
    ev('first-receipt-isolated',{secondStock:0,secondDelivery:'pending',ready:false},{secondStock:(await stock(lines[1])).length,secondDelivery:(await read('/api/deliveries/'+lines[1].deliveryId)).status,ready:(await read(pr+'/closure-readiness')).ready})
   }
   await visit(sp,'/procurement/warehouse/'+l.stockId,true,'supply')
   await shot(sp,'receipt-'+i,sp.getByText('История операций',{exact:true}))
  })
 }
 for(const [i,l] of lines.entries()){
  await step('production-'+i,sp,async()=>{
   l.productionTitle='Комплекс наряд '+(i+1)+' '+stamp
   await visit(sp,url,true,'supply')
   await sp.locator('#order-production').getByRole('button',{name:'Добавить наряд',exact:true}).click()
   const modal=sp.getByRole('dialog',{name:'Производственный наряд'})
   await modal.locator('#production-title').fill(l.productionTitle)
   await chooseEntity(sp,modal.locator('#partner'),l.supplierName)
   await modal.locator('#plannedStartDate').fill(date)
   await modal.locator('#plannedEndDate').fill(stageDate)
   const prod=await act(sp,pr+'/productions','POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
   l.productionId=prod.id
   await modal.waitFor({state:'hidden'})
   const root='/api/productions/'+prod.id
   const card=page=>page.locator('[data-production-id="'+prod.id+'"]')
   await act(sp,root,'PATCH',()=>card(sp).getByRole('button',{name:'Материалы доставлены',exact:true}).click(),200)
   await act(sp,root,'PATCH',()=>card(sp).getByRole('button',{name:'Запустить производство',exact:true}).click(),200)
   await visit(ap,url,true,'admin')
   await card(ap).getByText('Этапы наряда',{exact:true}).click()
   const stages=(await read(root+'/stages')).sort((a,b)=>a.order-b.order)
   assert.equal(stages.length,8)
   for(const stage of stages.slice(0,6)){
    const row=card(ap).locator('[data-production-stage-id="'+stage.id+'"]')
    await act(ap,'/api/stages/'+stage.id,'PATCH',()=>row.getByRole('button',{name:'Начать этап',exact:true}).click(),200)
    await act(ap,'/api/stages/'+stage.id,'PATCH',()=>row.getByRole('button',{name:'Завершить этап',exact:true}).click(),200)
    assert.equal((await read('/api/stages/'+stage.id)).status,'completed')
   }
   await visit(sp,url,true,'supply')
   await act(sp,root,'PATCH',()=>card(sp).getByRole('button',{name:'Отметить готовность',exact:true}).click(),200)
   const saved=await read(root)
   l.productionStageIds=stages.map(x=>x.id)
   assert.ok(saved.actualStartDate&&saved.actualEndDate&&saved.materialsReceivedAt)
   ev('production-'+i,{status:'completed',progress:100,partner:l.supplierId,stages:[...Array(6).fill('completed'),'pending','pending']},{status:saved.status,progress:saved.progress,partner:saved.partnerId,stages:saved.ProductionStage.map(x=>x.status)})
   await shot(sp,'production-'+i,card(sp))
  })
  await step('warehouse-issue-'+i,sp,async()=>{
   await visit(sp,url,true,'supply')
   const row=sp.locator('[data-bom-item-id="'+l.bomItemId+'"]')
   await row.getByRole('button',{name:'Списать со склада',exact:true}).click()
   const modal=sp.getByRole('dialog',{name:'Списать материал на заказ'})
   const stockSelect=modal.getByRole('combobox',{name:'Складская позиция'})
   await waitForSelectValue(stockSelect,l.stockId)
   assert.equal(await stockSelect.inputValue(),l.stockId)
   await modal.getByRole('combobox',{name:'Производственный наряд',exact:true}).selectOption({label:l.productionTitle})
   const qty=modal.getByRole('spinbutton',{name:'Количество к списанию (свой резерв используется первым)'})
   if(exception&&i===0)await neg('warehouse-invalid-scope',sp,async()=>{
    const root='/api/warehouse/'+l.stockId+'/transactions',other=lines[1]
    const before=await Promise.all(lines.map(x=>read('/api/warehouse/'+x.stockId)))
    const data={type:'out',quantity:1,bomItemId:l.bomItemId,productionId:l.productionId}
    await reject(s,'POST',root,{...data,quantity:-1},400)
    await reject(s,'POST',root,{...data,quantity:l.quantity+1},409)
    await reject(s,'POST',root,{...data,productionId:randomUUID()},404)
    await reject(s,'POST','/api/warehouse/'+other.stockId+'/transactions',data,409)
    await reject(foreign,'POST',root,data,404)
    negEvidence('warehouse-invalid-no-movements',before,await Promise.all(lines.map(x=>read('/api/warehouse/'+x.stockId))))
   })
   if(exception){
    const route='/api/warehouse/'+l.stockId+'/transactions',before=await read('/api/warehouse/'+l.stockId)
    await qty.fill(String(l.quantity+1))
    assert.equal(await modal.getByRole('button',{name:'Подтвердить списание',exact:true}).isDisabled(),true)
    await shot(sp,'shortage-ui-'+i,modal)
    await deny(s,'POST',route,{type:'out',quantity:l.quantity+1,bomItemId:l.bomItemId,productionId:l.productionId},409)
    await deny(s,'POST',route,{type:'out',quantity:0,bomItemId:l.bomItemId,productionId:l.productionId},400)
    ev('shortage-and-overissue-rollback-'+i,before,await read('/api/warehouse/'+l.stockId))
   }
   await qty.fill(String(l.quantity))
   await shot(sp,'issue-'+i,modal)
   const tx=await act(sp,'/api/warehouse/'+l.stockId+'/transactions','POST',()=>modal.getByRole('button',{name:'Подтвердить списание',exact:true}).click(),201)
   l.issueId=tx.id
   const card=await read('/api/warehouse/'+l.stockId),m=card.transactions.find(x=>x.id===tx.id)
   assert.ok(m)
   if(exception){
    await deny(s,'POST','/api/warehouse/'+l.stockId+'/transactions',{type:'out',quantity:1,bomItemId:l.bomItemId,productionId:l.productionId},409)
    ev('issue-replay-rollback-'+i,card,await read('/api/warehouse/'+l.stockId))
   }
   ev('issue-'+i,{remaining:0,available:0,reserved:0,quantity:l.quantity,type:'out',unitCost:l.price*100,production:l.productionId,bom:l.bomItemId,project:order.project.id},{remaining:Number(card.quantity),available:Number(card.availableQty),reserved:Number(card.reservedQty),quantity:Number(m.quantity),type:m.type,unitCost:cents(m.unitCost),production:m.productionId,bom:m.bomItemId,project:m.projectId})
  })
 }
 const createInstallation=async(cost,notes)=>{
   await visit(p,url,true,'manager_designer')
   await p.locator('#order-installation').getByRole('button',{name:'Добавить заход',exact:true}).click()
   const modal=p.getByRole('dialog',{name:'Новый заход на монтаж',exact:true})
   await chooseEntity(p,modal.locator('#installation-worker'),'UAT installer')
   await modal.locator('#plannedDate').fill(date)
   await modal.locator('#advancePercent').fill('30')
   await modal.locator('#advanceAmount').fill(String(cost*.3))
   await modal.locator('#cost').fill(String(cost))
   await modal.locator('#notes').fill(notes)
   const job=await act(p,pr+'/installations','POST',()=>modal.getByRole('button',{name:'Создать',exact:true}).click(),201)
   await modal.waitFor({state:'hidden'})
   return job
 }
 if(exception)await step('unpaid-installation-ui',p,async()=>{
  const job=await createInstallation(lines[0].installCost,'Монтаж заказа: ожидает остаток оплаты')
  lines[0].installationId=job.id
  const root='/api/installations/'+job.id,card=p.locator('[data-installation-id="'+job.id+'"]')
  const before={job:await read(root),fin:await read(pr+'/finances'),project:await read(pr)}
  assert.equal(before.job.status,'planned')
  await act(p,root+'/status','PATCH',()=>card.getByRole('button',{name:'Начать',exact:true}).click(),409)
  await card.getByRole('alert').getByText('Остаток оплаты по заказу ещё не получен.',{exact:true}).waitFor()
  await shot(p,'unpaid-installation',card)
  ev('unpaid-installation-rollback',before,{job:await read(root),fin:await read(pr+'/finances'),project:await read(pr)})
 })
 await step('final-payment-ui',dp,()=>payment('final',finalAmount))
 await step('two-installations-ui',p,async()=>{
  for(const [i,l] of lines.entries()){
   let job
   if(l.installationId){
    await visit(p,url,true,'manager_designer')
    job=await read('/api/installations/'+l.installationId)
   }else job=await createInstallation(l.installCost,'Монтаж '+title+' '+(i+1))
   l.installationId=job.id
   const card=p.locator('[data-installation-id="'+job.id+'"]'),root='/api/installations/'+job.id
   await act(p,root+'/status','PATCH',()=>card.getByRole('button',{name:'Начать',exact:true}).click(),200)
   await act(p,root+'/status','PATCH',()=>card.getByRole('button',{name:'Завершить',exact:true}).click(),200)
   const saved=await read(root)
   assert.ok(saved.actualStartDate&&saved.actualEndDate)
   ev('install-'+i,{status:'completed',cost:l.installCost*100,worker:installer.user.id},{status:saved.status,cost:cents(saved.cost),worker:saved.InstallationWorker[0].userId})
   await shot(p,'installation-'+i,card)
  }
  const list=await read(pr+'/installations')
  assert.equal(list.length,2)
 })
 if(exception)await step('rework-planned-closure-block-ui',p,async()=>{
  reworkJob=await createInstallation(reworkCost,'Внутренняя переделка: регулировка и устранение дефекта монтажа за счёт компании')
  scope.entities.reworkInstallationId=reworkJob.id
  const root='/api/installations/'+reworkJob.id,card=p.locator('[data-installation-id="'+reworkJob.id+'"]')
  const before={job:await read(root),jobs:await read(pr+'/installations'),project:await read(pr),fin:await read(pr+'/finances'),act:await read(pr+'/acceptance-act'),ready:await read(pr+'/closure-readiness')}
  assert.equal(before.jobs.length,3);assert.equal(before.job.status,'planned');assert.equal(before.act,null)
  assert.equal(before.ready.conditions.find(c=>c.key==='work_completed').met,false)
  await shot(p,'rework-planned',card)
  await p.getByRole('button',{name:'Закрыть заказ',exact:true}).click()
  const modal=p.getByRole('dialog',{name:'Закрыть заказ?',exact:true})
  const condition=modal.locator('[data-closure-condition="work_completed"]')
  await condition.waitFor()
  assert.equal(await condition.getAttribute('data-met'),'false')
  assert.equal(await modal.getByRole('button',{name:'Закрыть заказ',exact:true}).isDisabled(),true)
  await shot(p,'rework-closure-block',modal)
  await modal.getByRole('button',{name:'Отмена',exact:true}).click()
  await modal.waitFor({state:'hidden'})
  await deny(manager,'POST',pr+'/complete',{},409)
  ev('rework-closure-block-rollback',before,{job:await read(root),jobs:await read(pr+'/installations'),project:await read(pr),fin:await read(pr+'/finances'),act:await read(pr+'/acceptance-act'),ready:await read(pr+'/closure-readiness')})
 })
 if(exception)await step('rework-completed-ui',p,async()=>{
  const root='/api/installations/'+reworkJob.id,card=p.locator('[data-installation-id="'+reworkJob.id+'"]')
  await act(p,root+'/status','PATCH',()=>card.getByRole('button',{name:'Начать',exact:true}).click(),200)
  await act(p,root+'/status','PATCH',()=>card.getByRole('button',{name:'Завершить',exact:true}).click(),200)
  const done=await read(root),jobs=await read(pr+'/installations'),f=await read(pr+'/finances')
  assert.ok(done.actualStartDate&&done.actualEndDate)
  ev('rework-cost',{status:'completed',cost:500000,installations:3,allCompleted:true,installationCost:2500000,contract:50000000,workReady:true},{status:done.status,cost:cents(done.cost),installations:jobs.length,allCompleted:jobs.every(j=>j.status==='completed'),installationCost:cents(f.result.expenseBreakdown.installation),contract:cents(f.contractAmount),workReady:(await read(pr+'/closure-readiness')).conditions.find(c=>c.key==='work_completed').met})
  await deny(manager,'PATCH',root+'/status',{status:'completed'},409)
  assert.deepEqual(await read(root),done)
  await shot(p,'rework-completed',card)
 })
 await step('acceptance-ui',p,async()=>{
  await visit(p,url,true,'manager_designer')
  const a=await act(p,pr+'/acceptance-act','POST',()=>p.getByRole('button',{name:'Создать акт приёмки',exact:true}).click(),201)
  scope.entities.actId=a.id
  await p.getByRole('button',{name:'Подписать акт',exact:true}).click()
  const modal=p.getByRole('dialog',{name:'Подписать акт приёмки',exact:true})
  await act(p,'/api/acceptance-acts/'+a.id+'/sign','PATCH',()=>modal.getByRole('button',{name:'Подписать',exact:true}).click(),200)
  const saved=await read(pr+'/acceptance-act')
  assert.ok(saved.signedAt)
  ev('act',{id:a.id,status:'signed',actor:manager.user.id},{id:saved.id,status:saved.status,actor:saved.signedById})
  await modal.waitFor({state:'hidden'})
  await shot(p,'act',p.getByText('Акт приёмки',{exact:true}).first())
 })
 for(const [i,l] of lines.entries()){
  await step('pay-invoice-'+i,dp,async()=>{
   const root='/api/invoices/'+l.invoiceId
   if(exception&&i===0)await neg('approval-invalid-amount-scope',dp,async()=>{
    const snapshot=async()=>({invoice:await read(root),approvals:(await read('/api/approvals?type=payment')).filter(x=>x.entityId===l.invoiceId),finances:await read(pr+'/finances'),transactions:await read('/api/transactions?projectId='+order.project.id)})
    const before=await snapshot(),body={type:'payment',entityId:l.invoiceId}
    assert.equal(before.invoice.status,'approved')
    assert.deepEqual(before.approvals,[])
    for(const amount of [0,-1,1.001])await reject(s,'POST','/api/approvals',{...body,amount},400)
    for(const amount of [l.quantity*l.price/2,l.quantity*l.price+1])await reject(s,'POST','/api/approvals',{...body,amount},409)
    await reject(foreign,'POST','/api/approvals',{...body,amount:l.quantity*l.price},404)
    await reject(s,'POST','/api/approvals',{...body,entityId:randomUUID()},404)
    await reject(d,'POST',root+'/pay',{},409)
    negEvidence('approval-invalid-no-ledger-or-requests',before,await snapshot())
   })
   await visit(sp,'/procurement/invoices/'+l.invoiceId,true,'supply')
   await sp.getByRole('button',{name:'Запросить согласование оплаты',exact:true}).click()
   const modal=sp.getByRole('dialog',{name:'Заявка на оплату',exact:true})
   await modal.locator('[data-payment-approval-invoice="'+l.invoiceId+'"]').waitFor()
   await modal.locator('#comment').fill('УАТ комплекс: полная сумма')
   let approval=await act(sp,'/api/approvals','POST',()=>modal.getByRole('button',{name:'Отправить на согласование',exact:true}).click(),201)
   await modal.waitFor({state:'hidden'})
   if(exception&&i===0){
    await visit(dp,'/procurement/approvals/'+approval.id,true,'director')
    await dp.locator('#comment').fill('УАТ: отклонено до дополнительной проверки')
    await act(dp,'/api/approvals/'+approval.id+'/decide','POST',()=>dp.getByRole('button',{name:'Отклонить',exact:true}).click(),200)
    rejectedApprovalId=approval.id;scope.entities.rejectedApprovalId=approval.id
    const rejected=await read('/api/approvals/'+approval.id)
    assert.equal(rejected.status,'rejected');assert.equal(rejected.decidedBy,d.user.id)
    const old={invoice:await read(root),tx:await read('/api/transactions?projectId='+order.project.id),fin:await read(pr+'/finances')}
    await visit(dp,'/procurement/invoices/'+l.invoiceId,true,'director')
    await dp.locator('[data-payment-readiness="missing"]').waitFor()
    assert.equal(await dp.getByRole('button',{name:'Оплатить',exact:true}).isDisabled(),true)
    await deny(d,'POST',root+'/pay',{},409)
    await deny(d,'POST','/api/approvals/'+approval.id+'/decide',{decision:'approved'},409)
    ev('rejected-approval-rollback',old,{invoice:await read(root),tx:await read('/api/transactions?projectId='+order.project.id),fin:await read(pr+'/finances')})
    await shot(dp,'approval-rejected',dp.locator('[data-payment-readiness="missing"]'))
    await visit(sp,'/procurement/invoices/'+l.invoiceId,true,'supply')
    await sp.getByRole('button',{name:'Запросить согласование оплаты',exact:true}).click()
    await modal.locator('[data-payment-approval-invoice="'+l.invoiceId+'"]').waitFor()
    await modal.locator('#comment').fill('УАТ: повтор после проверки')
    approval=await act(sp,'/api/approvals','POST',()=>modal.getByRole('button',{name:'Отправить на согласование',exact:true}).click(),201)
    assert.notEqual(approval.id,rejectedApprovalId)
    await modal.waitFor({state:'hidden'})
    assert.deepEqual(await read('/api/approvals/'+rejectedApprovalId),rejected)
   }
   l.approvalId=approval.id
   await visit(dp,'/procurement/approvals/'+approval.id,true,'director')
   await dp.locator('#comment').fill('УАТ комплекс: одобрено')
   await act(dp,'/api/approvals/'+approval.id+'/decide','POST',()=>dp.getByRole('button',{name:'Одобрить',exact:true}).click(),200)
   await visit(dp,'/procurement/invoices/'+l.invoiceId,true,'director')
   await dp.locator('[data-payment-readiness="ready"]').waitFor()
   const before=await read(pr+'/finances')
   assert.equal(cents(before.payable),i===0?invoiceTotal:secondInvoiceTotal)
   await act(dp,root+'/pay','POST',()=>dp.getByRole('button',{name:'Оплатить',exact:true}).click(),200)
   const invoice=await read(root),txs=(await read('/api/transactions?projectId='+order.project.id)).filter(x=>x.invoiceId===l.invoiceId&&x.type==='expense'&&x.status==='confirmed')
   assert.ok(invoice.paidAt)
   ev('invoice-payment-'+i,{count:1,amount:l.quantity*l.price*100,state:'paid'},{count:txs.length,amount:txs.reduce((n,x)=>n+cents(x.amount),0),state:invoice.paymentReadiness.state})
   const after=await read(pr+'/finances')
   ev('independent-payable-'+i,{payable:i===0?secondInvoiceTotal:0,ledger:i===0?firstInvoiceTotal:invoiceTotal},{payable:cents(after.payable),ledger:cents(after.spent)})
   if(i===0)assert.equal((await read('/api/invoices/'+lines[1].invoiceId)).status,'approved')
   await dp.locator('[data-payment-readiness="paid"]').waitFor()
   await shot(dp,'paid-'+i,dp.locator('[data-payment-readiness="paid"]'))
  })
 }
 const oracle=async()=>{
  const f=await read(pr+'/finances'),r=f.result,b=r.expenseBreakdown,tx=await read('/api/transactions?projectId='+order.project.id)
  const expected=exception?{received:50000000,income:50000000,ledger:5860000,delivery:300000,installation:2500000,bonus:5000000,warehouse:0,fallback:0,expense:13660000,profit:36340000,margin:73,receivable:0,payable:0,cash:44140000,invoiceExpenses:2,incomeTransactions:2}:{received:60000000,income:60000000,ledger:8400000,delivery:400000,installation:2500000,bonus:6000000,warehouse:0,fallback:0,expense:17300000,profit:42700000,margin:71,receivable:0,payable:0,cash:51600000,invoiceExpenses:2,incomeTransactions:2}
  const actual={received:cents(f.received),income:cents(r.income),ledger:cents(b.ledger),delivery:cents(b.delivery),installation:cents(b.installation),bonus:cents(b.designerBonus),warehouse:cents(b.warehouseMaterials),fallback:cents(b.invoiceFallback),expense:cents(r.expense),profit:cents(r.profit),margin:r.margin,receivable:cents(f.receivable),payable:cents(f.payable),cash:cents(f.cashResult),invoiceExpenses:tx.filter(x=>x.type==='expense'&&lines.some(l=>l.invoiceId===x.invoiceId)&&x.status==='confirmed').length,incomeTransactions:tx.filter(x=>x.type==='income'&&x.status==='confirmed').length}
  assert.deepEqual(f.invoicePaymentMismatches,[])
  ev('finance-oracle',expected,actual)
  scope.financialOracle={expected,actual}
  return f
 }
 await step('bonus-oracle-ui',dp,async()=>{
  await visit(dp,url,true,'director')
  const b=await read(pr+'/designer-bonus')
  scope.entities.bonusId=b.id
  assert.equal(cents(b.amount),contractAmount*10)
  const card=dp.getByTestId('project-designer-bonus')
  await act(dp,'/api/designer-bonuses/'+b.id+'/mark-paid','PATCH',()=>card.getByRole('button',{name:'Отметить выплаченным',exact:true}).click(),200)
  const paid=await read(pr+'/designer-bonus')
  assert.equal(paid.status,'paid');assert.ok(paid.paidAt)
  await oracle()
  await shot(dp,'bonus',card)
 })
 // Compare related records without their intended parent-status projection.
 const document=async(route)=>{
  const {Project,project,...record}=await read(route)
  if(Project)assert.equal(Project.id,order.project.id)
  if(project)assert.equal(project.id,order.project.id)
  assert.equal(record.projectId,order.project.id)
  return record
 }
 const snapshot=async()=>({project:await read(pr),contract:await read(cr),deal:await read('/api/deals/'+deal.id),finances:await read(pr+'/finances'),transactions:(await read('/api/transactions?projectId='+order.project.id)).sort((a,b)=>a.id.localeCompare(b.id)),act:await read(pr+'/acceptance-act'),stages:(await read(pr)).ProjectStage,stocks:await Promise.all(lines.map(l=>read('/api/warehouse/'+l.stockId))),productions:await read(pr+'/productions'),installations:await read(pr+'/installations'),bonus:await read(pr+'/designer-bonus'),history:await read(pr+'/history'),purchases:await Promise.all(lines.map(l=>document('/api/purchase-requests/'+l.requestId))),invoices:await Promise.all(lines.map(l=>document('/api/invoices/'+l.invoiceId))),deliveries:await Promise.all(lines.map(l=>document('/api/deliveries/'+l.deliveryId))),approvals:await Promise.all([...lines.map(l=>l.approvalId),...(rejectedApprovalId?[rejectedApprovalId]:[])].map(id=>read('/api/approvals/'+id))),cancelledRequests:await Promise.all(cancelled.map(x=>document('/api/purchase-requests/'+x.requestId))),mail:exception?[...cancelled.map(x=>x.requestId),...lines.map(x=>x.requestId)].map(requestMail):[]})
 await step('close-ui',p,async()=>{
  const ready=await read(pr+'/closure-readiness')
  ev('preclose-blocked',['stages_completed'],ready.conditions.filter(x=>!x.met).map(x=>x.key))
  await visit(p,url,true,'manager_designer')
  const stages=(await read(pr)).ProjectStage.sort((a,b)=>a.order-b.order)
  assert.equal(stages.length,7)
  const all=p.locator('[data-project-stage-id]')
  await all.first().waitFor()
  assert.deepEqual(await all.evaluateAll(rows=>rows.map(x=>x.getAttribute('data-project-stage-id'))),stages.map(x=>x.id))
  for(const stage of stages){
   const row=p.locator('[data-project-stage-id="'+stage.id+'"]')
   await act(p,pr+'/stages/'+stage.id,'PATCH',()=>row.getByRole('button',{name:'Начать',exact:true}).click(),200)
   const active=(await read(pr)).ProjectStage.find(x=>x.id===stage.id)
   ev('stage-active-'+stage.code,{status:'active',completedAt:null},{status:active.status,completedAt:active.completedAt})
   await act(p,pr+'/stages/'+stage.id,'PATCH',()=>row.getByRole('button',{name:'Завершить',exact:true}).click(),200)
   const current=(await read(pr)).ProjectStage.find(x=>x.id===stage.id)
   assert.ok(current.completedAt)
   ev('stage-completed-'+stage.code,{id:stage.id,status:'completed'},{id:current.id,status:current.status})
   await row.getByText('Завершён',{exact:true}).waitFor()
   await shot(p,'stage-'+stage.code,row)
  }
  const before=await snapshot(),conditions=await read(pr+'/closure-readiness')
  if(exception){
   assert.deepEqual(before.mail.map(x=>x.length),[0,0,1,1])
   for(const [i,x] of cancelled.entries()){
    const {Project,project,...record}=x.record
    assert.deepEqual(before.cancelledRequests[i],record)
   }
  }
  assert.equal(conditions.ready,true);assert.equal(conditions.conditions.length,7)
  await p.getByRole('button',{name:'Закрыть заказ',exact:true}).click()
  const modal=p.getByRole('dialog',{name:'Закрыть заказ?',exact:true})
  await modal.locator('[data-closure-condition="contract_signed"]').waitFor()
  assert.equal(await modal.locator('[data-closure-condition][data-met="true"]').count(),7)
  await shot(p,'closure-ready',modal)
  await act(p,pr+'/complete','POST',()=>modal.getByRole('button',{name:'Закрыть заказ',exact:true}).click(),200)
  await modal.waitFor({state:'hidden'})
  await p.locator('[data-order-warranty]').waitFor()
  finalState=await snapshot()
  const after=finalState.project,end=new Date(after.completedAt);end.setUTCFullYear(end.getUTCFullYear()+2)
  ev('closed',{status:'completed',start:after.completedAt,end:end.toISOString(),won:true},{status:after.status,start:after.warrantyStartDate,end:after.warrantyEndDate,won:(finalState.deal.DealStage??finalState.deal.stage).isWonStage})
  for(const k of ['finances','transactions','act','stages','stocks','productions','installations','bonus','purchases','invoices','deliveries','approvals','cancelledRequests','mail'])assert.deepEqual(finalState[k],before[k],k+' changed at closure')
  const history=finalState.history.filter(x=>x.toStatus==='completed')
  assert.equal(before.history.filter(x=>x.toStatus==='completed').length,0)
  assert.equal(history.length,1)
  ev('closure-history',{actor:manager.user.id,from:'active',to:'completed'},{actor:history[0].changedById,from:history[0].fromStatus,to:history[0].toStatus})
  await oracle()
  await shot(p,'warranty',p.locator('[data-order-warranty]'))
 })
 for(const role of [...Object.keys(roles),'foreign_manager']){
  const actor=role==='admin'?admin:role==='foreign_manager'?foreign:actors.get(role)
  await step('role-'+role,actor.page,async()=>{
   const list=[]
   scope.access.push({role,checks:list})
   const projectReadable=['admin','director','manager_designer','technologist','supply'].includes(role)
   const procurementReadable=['admin','director','manager_designer','technologist','supply','accountant'].includes(role)
   const financeReadable=['admin','director','manager_designer','supply','accountant'].includes(role)
   const checkRead=async(route,expected)=>{
    const res=await actor.context.request.get(origin+route),body=await res.json()
    list.push({method:'GET',route,expected,actual:res.status()})
    assert.equal(res.status(),expected,role+' '+route+' '+JSON.stringify(body))
    if(expected!==200)assert.equal(Object.hasOwn(body,'data'),false)
    return body.data
   }
   const missingProject=['accountant','storekeeper'].includes(role)?403:404
   const procurementMissing=role==='installer'?403:404
   const deliveryMissing=role==='installer'?403:404
   const financeMissing=['technologist','installer','storekeeper'].includes(role)?403:404
   const detail=await checkRead(pr,projectReadable?200:missingProject)
   const crm=['admin','director','manager_designer'].includes(role)
   const canClose=crm
   const procurement=role!=='installer'
   const canProduce=['admin','director','manager_designer','supply'].includes(role)
   const projectStage=finalState.stages[0].id
   const missing='/api/projects/'+randomUUID()
   if(projectReadable){
    assert.equal(cents(detail.contractAmount),contractAmount*100)
    assert.equal(detail.ProjectStage.length,7)
    if(!crm){
     assert.deepEqual(Object.keys(detail.deal).sort(),['id','title'])
     assert.deepEqual(Object.keys(detail.contract).sort(),['id','status','title'])
    }
   }
   await checkRead(missing,missingProject)
   await checkRead(pr+'/history',projectReadable?200:missingProject)
   await checkRead(pr+'/finances',financeReadable?200:financeMissing)
   await checkRead(pr+'/acceptance-act',projectReadable||role==='installer'?200:missingProject)
   await checkRead(pr+'/productions',projectReadable?200:missingProject)
   await checkRead(pr+'/installations',projectReadable?200:missingProject)
   await checkRead(cr,crm?200:role==='foreign_manager'?404:403)
   await checkRead(cr+'/versions',crm?200:role==='foreign_manager'?404:403)
   await checkRead('/api/contracts/'+randomUUID()+'/versions',crm||role==='foreign_manager'?404:403)
   list.push(await deny(actor,'POST',pr+'/complete',{},canClose?409:403))
   list.push(await deny(actor,'PATCH',pr+'/stages/'+projectStage,{status:'blocked'},canClose?409:missingProject))
   list.push(await deny(actor,'PATCH',missing+'/stages/'+projectStage,{status:'blocked'},missingProject))
   for(const l of lines){
    await checkRead('/api/purchase-requests/'+l.requestId,procurementReadable?200:procurementMissing)
    await checkRead('/api/purchase-requests/'+l.requestId+'/items',procurementReadable?200:procurementMissing)
    await checkRead('/api/purchase-requests/'+randomUUID()+'/items',procurementMissing)
    await checkRead('/api/invoices/'+l.invoiceId,procurementReadable?200:procurementMissing)
    await checkRead('/api/invoices/'+l.invoiceId+'/items',procurementReadable?200:procurementMissing)
    await checkRead('/api/invoices/'+randomUUID()+'/items',procurementMissing)
    await checkRead('/api/deliveries/'+l.deliveryId,procurementReadable?200:deliveryMissing)
    await checkRead('/api/deliveries/'+randomUUID(),deliveryMissing)
    const approvalReadable=['admin','director','supply'].includes(role)
    await checkRead('/api/approvals/'+l.approvalId,approvalReadable?200:procurementMissing)
    await checkRead('/api/approvals/'+randomUUID(),procurementMissing)
    const wh=await checkRead('/api/warehouse/'+l.stockId,procurement?200:403)
    if(wh){
     const rows=wh.transactions.filter(x=>x.projectId===order.project.id)
     assert.equal(rows.length,procurementReadable?2:0)
    }
    await checkRead('/api/productions/'+l.productionId+'/stages',projectReadable?200:missingProject)
    await checkRead('/api/stages/'+l.productionStageIds[0],projectReadable?200:missingProject)
    await checkRead('/api/installations/'+l.installationId,projectReadable?200:missingProject)
    list.push(await deny(actor,'POST','/api/invoices/'+l.invoiceId+'/pay',{},['admin','director','accountant'].includes(role)?409:403))
    list.push(await deny(actor,'PATCH','/api/productions/'+l.productionId,{notes:'forbidden'},canProduce?409:role==='foreign_manager'?404:403))
    list.push(await deny(actor,'PATCH','/api/deliveries/'+l.deliveryId+'/status',{status:'delivered'},canProduce?409:deliveryMissing))
    list.push(await deny(actor,'PATCH','/api/purchase-requests/items/'+l.purchaseItemId+'/receive',{},['admin','manager_designer'].includes(role)?409:procurementMissing))
    const equalDenied=async(method,real,absent,expected,data)=>{
     const probe=async route=>{
      const res=await actor.context.request.fetch(origin+route,{method,...(data===undefined?{}:{data})})
      const body=await res.json()
      list.push({method,route,expected,actual:res.status(),body})
      assert.equal(res.status(),expected,role+' '+method+' '+route+' '+JSON.stringify(body))
      assert.equal(Object.hasOwn(body,'data'),false)
      return body
     }
     assert.deepEqual(await probe(real),await probe(absent))
    }
    const delivery='/api/deliveries/'+l.deliveryId,absentDelivery='/api/deliveries/'+randomUUID()
    const approval='/api/approvals/'+l.approvalId,absentApproval='/api/approvals/'+randomUUID()
    if(!procurementReadable){
     await equalDenied('GET',delivery,absentDelivery,deliveryMissing)
     await equalDenied('GET','/api/deliveries?projectId='+order.project.id,'/api/deliveries?projectId='+randomUUID(),deliveryMissing)
    }
    if(!approvalReadable)await equalDenied('GET',approval,absentApproval,procurementMissing)
    if(!['admin','director'].includes(role))await equalDenied('POST',approval+'/decide',absentApproval+'/decide',403,{decision:'approved'})
    if(!['admin','manager_designer'].includes(role))await equalDenied('PATCH',delivery,absentDelivery,deliveryMissing,{notes:'forbidden metadata'})
    if(!canProduce){
     await equalDenied('PATCH',delivery+'/status',absentDelivery+'/status',deliveryMissing,{status:'delivered'})
     const payload={projectId:order.project.id,supplierId:l.supplierId}
     const create=async data=>{
      const res=await actor.context.request.post(origin+'/api/deliveries',{data}),body=await res.json()
      list.push({method:'POST',route:'/api/deliveries',expected:deliveryMissing,actual:res.status(),body})
      assert.equal(res.status(),deliveryMissing);assert.equal(Object.hasOwn(body,'data'),false);return body
     }
     assert.deepEqual(await create(payload),await create({...payload,projectId:randomUUID()}))
    }
   }
   if(projectReadable){
    await visit(actor.page,url,true,role)
    await actor.page.locator('[data-order-warranty]').waitFor()
    assert.equal(await actor.page.locator('[data-project-stage-id][data-stage-status="completed"]').count(),7)
    assert.equal(await actor.page.getByRole('button',{name:'Закрыть заказ',exact:true}).count(),0)
    await shot(actor.page,'role-'+role,actor.page.locator('[data-order-warranty]'))
   }
   assert.deepEqual(await snapshot(),finalState)
  })
 }
 if(exception&&report.results.every(x=>x.status==='pass'))await neg('terminal-replay-invariants',dp,async()=>{
  const before=await snapshot()
  assert.equal(before.project.status,'completed')
  for(const l of lines){
   await reject(manager,'POST','/api/purchase-requests/'+l.requestId+'/send',{},409)
   await reject(manager,'PATCH','/api/purchase-requests/items/'+l.purchaseItemId+'/receive',{},409)
   await reject(s,'PATCH','/api/deliveries/'+l.deliveryId+'/status',{status:'delivered'},409)
   await reject(d,'POST','/api/invoices/'+l.invoiceId+'/pay',{},409)
   await reject(d,'POST','/api/approvals/'+l.approvalId+'/decide',{decision:'approved'},409)
   await reject(foreign,'GET','/api/invoices/'+l.invoiceId+'/items',undefined,404)
   await reject(foreign,'GET','/api/invoices/'+randomUUID()+'/items',undefined,404)
  }
  for(const payment of await read(pr+'/payments'))await reject(d,'POST','/api/project-payments/'+payment.id+'/record',{amount:1,paymentMethod:'bank'},409)
  await reject(manager,'POST',pr+'/complete',{},409)
  negEvidence('terminal-replays-no-state-change',before,await snapshot())
  await oracle()
 })
 if(exception){
  const cases=report.results.filter(x=>x.id.startsWith('uat04-'))
  negative.executed=cases.length
  negative.state=cases.length===negative.planned&&cases.every(x=>x.status==='pass')?'passed':'failed'
 }
 const own=report.results.filter(x=>x.id.startsWith(prefix+'-'))
 scope.state=own.length===planned&&own.every(x=>x.status==='pass')?'passed':'failed'
 scope.executed=own.length;scope.planned=planned
}
