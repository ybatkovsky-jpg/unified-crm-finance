import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
const base = new URL(process.env.CRM_PILOT_URL || 'http://127.0.0.1:3018')
assert.ok(process.env.CRM_PILOT_TEST === '1', 'Run only against a disposable pilot database.')
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname) && base.protocol === 'http:' &&
  base.port && !['80', '3000'].includes(base.port), 'Use a separate local pilot port.')
const adminEmail = process.env.CRM_PILOT_ADMIN_EMAIL || 'admin@local'
const adminPassword = process.env.CRM_PILOT_ADMIN_PASSWORD
const partnerPassword = process.env.CRM_PILOT_PARTNER_PASSWORD
assert.ok(adminPassword && partnerPassword, 'Set the local test administrator and mailbox passwords.')
const mailHost = '127.0.0.1'
const smtpPort = Number(process.env.CRM_PILOT_SMTP_PORT || 3025)
const imapPort = Number(process.env.CRM_PILOT_IMAP_PORT || 3143)
const crmAddress = 'crm@pilot.test'
const partnerAddress = 'partner@pilot.test'
async function login(email, password) {
 const response = await fetch(new URL('/api/auth/login', base), {
  method: 'POST', headers: { 'content-type': 'application/json', origin: base.origin }, body: JSON.stringify({ email, password }),
 })
 assert.equal(response.status, 200)
 // REL-03-FINAL-HARDENING: Origin is part of auth headers so cookie-authenticated
 // mutations carry a trusted origin (APP_URL of the smoke server).
 return { cookie: response.headers.getSetCookie().map(raw => raw.split(';')[0]).join('; '), origin: base.origin }
}
const auth = await login(adminEmail, adminPassword)
const stamp=String(Date.now())
async function call(path,body,status=200,method=body===undefined?'GET':'POST', headers=auth){
 const options={method,headers:{...headers}}
 if(body!==undefined){
  if(body instanceof FormData) options.body=body
  else {options.headers['content-type']='application/json';options.body=JSON.stringify(body)}
 }
 const r=await fetch(new URL(path, base),options)
 const json=await r.json()
 // Check every JSON response, including nested relation objects, for credential leakage.
 const scan=(value)=>{
  if(value&&typeof value==='object')for(const [key,nested] of Object.entries(value)){
   assert.ok(!['passwordHash','RefreshToken'].includes(key),'Credential field in '+method+' '+path+': '+key)
   scan(nested)
  }
 }
 scan(json)
 assert.equal(r.status,status,method+' '+path+' '+JSON.stringify(json))
 return json.data ?? json
}
async function createPilotUser(role, name) {
 const email = `${role}-${stamp}-${crypto.randomUUID().slice(0,8)}@pilot.test`
 const password = crypto.randomUUID()
 const { user } = await call('/api/users', { email, password, name, roleCodes: [role] }, 201)
 return { user, headers: await login(email, password) }
}
const { user: manager, headers: managerAuth } = await createPilotUser('manager_designer', 'Менеджер приёмки')
const { user:supplyUser,headers: supplyAuth } = await createPilotUser('supply', 'Снабженец приёмки')
const { user:accountantUser,headers: accountantAuth } = await createPilotUser('accountant', 'Бухгалтер приёмки')
const supplyCall = (path, body, status, method) => call(path, body, status, method, supplyAuth)
const financeCall = (path, body, status, method) => call(path, body, status, method, accountantAuth)
const [pipeline] = await call('/api/pipelines')
assert.ok(pipeline, 'Seed the test database before running the scenario.')
const stages = (await call('/api/pipelines/' + pipeline.id)).DealStage
const initialStage = stages.find((stage) => stage.code !== 'contract' && !stage.isWonStage && !stage.isLostStage)
assert.ok(initialStage, 'The pipeline has no initial deal stage.')
const supplier = await call('/api/counterparties', {
  name: 'Пилот · Столешницы · ' + stamp, type: 'supplier', email: partnerAddress,
}, 201, 'POST', supplyAuth)
const bodySupplier = await call('/api/counterparties', {
  name: 'Пилот · Корпуса · ' + stamp, type: 'supplier',
}, 201, 'POST', supplyAuth)
const client=await call('/api/contacts',{type:'person',firstName:'Ирина',phone:'+79'+stamp.slice(-9)},201,'POST',managerAuth)
const deal=await call('/api/deals',{title:'Кухня — сквозная приёмка '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:100000},201,'POST',managerAuth)
const nextSteps = () => call('/api/deals/'+deal.id+'/workflow',{},200,'POST',managerAuth)
await financeCall('/api/deals/'+deal.id+'/workflow', {}, 403, 'POST')
const stepCodes = async () => (await nextSteps()).map(task => task.id.split(':')[2])
const workflowTasks = async () => (await call('/api/tasks?dealId='+deal.id)).filter(task => task.id.startsWith('deal-workflow:'))
assert.deepEqual((await workflowTasks()).map(task => task.id.split(':')[2]), ['call'])
for (const code of ['call','meeting','present','approval']) {
 const [task] = await nextSteps()
 assert.equal(task.id.split(':')[2], code)
 assert.equal(task.assigneeId, manager.id)
 assert.ok(task.dueDate)
 assert.equal((await nextSteps())[0].id,task.id)
 await call('/api/tasks/'+task.id,{status:'done'},200,'PATCH',managerAuth)
}
assert.deepEqual(await stepCodes(), ['contract'])
const { project, contract }=await call('/api/deals/'+deal.id+'/convert-to-project',{},201,'POST',managerAuth)
assert.equal(project.externalNumber,contract.number)
assert.equal(project.managerId, manager.id)
const prefix='/api/projects/'+project.id
const bonusUrl=prefix+'/designer-bonus'
const initialBonus=await call(bonusUrl)
assert.equal(Number(initialBonus.amount),10000)
await call(bonusUrl,{amount:1},403,'PUT',managerAuth)
await supplyCall(bonusUrl,{amount:1},403,'PUT')
await financeCall(bonusUrl,{status:'paid'},400,'PUT')
await financeCall(bonusUrl,{percent:1.1},400,'PUT')
await financeCall(bonusUrl,{notes:'Контроль начисления'},200,'PUT')
assert.equal(Number((await call(bonusUrl)).amount),10000)
await call('/api/designer-bonuses/'+initialBonus.id+'/mark-paid',{},409,'PATCH')
await call('/api/designer-bonuses/'+initialBonus.id+'/mark-paid',{overrideUnmet:true},400,'PATCH')
await financeCall('/api/designer-bonuses/'+initialBonus.id+'/mark-paid',{overrideUnmet:true,reason:'Проверка полномочий'},403,'PATCH')
const budgetCategory = (await financeCall('/api/categories?type=expense')).find(c => c.isActive)
assert.ok(budgetCategory)
const auditManual=await financeCall('/api/transactions',{categoryId:budgetCategory.id,date:'2026-12-16',type:'expense',amount:125.25,status:'pending',description:'Проверка аудита ручной операции'},201)
const auditManualUrl='/api/transactions/'+auditManual.id
await financeCall(auditManualUrl,{amount:126.25},400,'PATCH')
await financeCall(auditManualUrl,{amount:126.25,reason:' '},400,'PATCH')
await financeCall(auditManualUrl,{amount:126.25,status:'confirmed',reason:'Уточнение суммы'},200,'PATCH')
await financeCall(auditManualUrl,undefined,400,'DELETE')
await supplyCall(auditManualUrl,undefined,404,'GET')
await financeCall(auditManualUrl,{reason:'Тестовая операция отменена'},200,'DELETE')
await financeCall(auditManualUrl,undefined,404,'GET')
assert.ok((await financeCall('/api/transactions?includeDeleted=true')).some(t=>t.id===auditManual.id&&t.deletedAt))
await supplyCall('/api/categories',{name:'Недопустимая статья',type:'expense'},403)
await financeCall('/api/categories',{name:'Недопустимая статья',type:'expense'},403)
const categoryParent=await call('/api/categories',{name:'Тестовая статья '+stamp,type:'expense'},201)
const categoryChild=await call('/api/categories',{name:'Дочерняя статья '+stamp,type:'expense',parentId:categoryParent.id},201)
await call('/api/categories',{name:'Несовместимая статья',type:'income',parentId:categoryParent.id},409)
await call('/api/categories/'+categoryParent.id,{parentId:categoryChild.id},409,'PATCH')
await call('/api/categories/'+categoryParent.id,{isActive:false},409,'PATCH')
await call('/api/categories/'+categoryChild.id,{name:'Уточнённая статья '+stamp},200,'PATCH')
await call('/api/categories/'+categoryChild.id,undefined,200,'DELETE')
await call('/api/categories/'+categoryParent.id,undefined,200,'DELETE')
const budgetPayload = { projectId: project.id, categoryId: budgetCategory.id, amount: 10000.25, period: '2026-12', note: 'Пилот проверки бюджета' }
await supplyCall('/api/budgets', budgetPayload, 403)
await financeCall('/api/budgets', {...budgetPayload, amount: -1}, 400)
await financeCall('/api/budgets', {...budgetPayload, amount: 1.001}, 400)
await financeCall('/api/budgets', {...budgetPayload, period: '2026-13'}, 400)
const pilotBudget = await financeCall('/api/budgets', budgetPayload, 201)
const budgetUrl = '/api/budgets/'+pilotBudget.id
await call('/api/categories/'+budgetCategory.id,{type:'income'},409,'PATCH')
await call('/api/categories/'+budgetCategory.id,{isActive:false},409,'PATCH')
await call('/api/categories/'+budgetCategory.id,undefined,409,'DELETE')
await financeCall('/api/budgets', budgetPayload, 409)
assert.equal((await call(budgetUrl,undefined,200,'GET',managerAuth)).id,pilotBudget.id)
await call(budgetUrl,{amount:1},403,'PATCH',managerAuth)
await supplyCall(budgetUrl,{amount:1},403,'PATCH')
await financeCall(budgetUrl,{projectId:null},409,'PATCH')
await financeCall(budgetUrl,{amount:0},200,'PATCH')
await financeCall(budgetUrl,undefined,403,'DELETE')
await call(budgetUrl,undefined,200,'DELETE')
await call(budgetUrl,undefined,404)
const orgPayload = {...budgetPayload,projectId:null,period:'2099-12'}
const orgResults = await Promise.all(Array.from({length:4},async()=>{const res=await fetch(new URL('/api/budgets',base),{method:'POST',headers:{...accountantAuth,'content-type':'application/json'},body:JSON.stringify(orgPayload)});return {status:res.status,body:await res.json()}}))
assert.deepEqual(orgResults.map(x=>x.status).sort(),[201,409,409,409],JSON.stringify(orgResults))
const orgBudget = orgResults.find(x=>x.status===201).body.data
await supplyCall('/api/budgets/'+orgBudget.id,undefined,404)
await call('/api/budgets/'+orgBudget.id,undefined,404,'GET',managerAuth)
await supplyCall('/api/budgets?org=1&period=2099-12',undefined,403)
await call('/api/budgets/'+orgBudget.id,undefined,200,'DELETE')
console.log('Budget permissions, amount, scope, duplicate and concurrent org creation verified.')
const plan=await call(prefix+'/payments')
assert.deepEqual(plan.map(item => item.paymentType), ['prepayment', 'final'])
const advance=plan.find(item=>item.paymentType==='prepayment')
const final=plan.find(item=>item.paymentType==='final')
assert.equal(Number(advance.plannedAmount),70000)
assert.equal((await call(prefix)).kickoff.signed,false)
const [signatureTask] = await nextSteps()
assert.equal(signatureTask.id.split(':')[2],'sign')
await call('/api/tasks/'+signatureTask.id,{status:'done'},409,'PATCH',managerAuth)
await call(prefix,{status:'active'},409,'PATCH')
await call('/api/contracts/'+contract.id,{status:'signed'},200,'PATCH')
assert.ok((await workflowTasks()).some(task => task.id.endsWith(':advance') && task.status === 'todo'))
assert.deepEqual(await stepCodes(), ['advance'])
assert.equal((await call(prefix)).kickoff.prepaymentDue,70000)
await call(prefix,{status:'active'},409,'PATCH')
await call('/api/project-payments/'+advance.id+'/record',{amount:70000,paymentMethod:'cash'},403,'POST',managerAuth)
await supplyCall('/api/project-payments/'+advance.id+'/record',{amount:70000,paymentMethod:'cash'},403)
const advanceUrl='/api/project-payments/'+advance.id
await call(advanceUrl,{plannedAmount:1},403,'PATCH',managerAuth)
await supplyCall(advanceUrl,{plannedAmount:1},403,'PATCH')
await financeCall(advanceUrl,{plannedPercent:-1},400,'PATCH')
assert.match((await financeCall(advanceUrl+'/record',{amount:70000.01},400)).message,/переплатой нужен уникальный ключ/)
await financeCall(advanceUrl+'/record',{amount:10000},400)
const receiptKey=crypto.randomUUID()
const receiptResults=await Promise.all(Array.from({length:2},async()=>{const res=await fetch(new URL(advanceUrl+'/record',base),{method:'POST',headers:{...accountantAuth,'content-type':'application/json'},body:JSON.stringify({amount:10000,paymentMethod:'cash',idempotencyKey:receiptKey,description:'Предоплата клиента'})});return {status:res.status,body:await res.json()}}))
assert.deepEqual(receiptResults.map(x=>x.status),[201,201],JSON.stringify(receiptResults))
for(const {body} of receiptResults) {
 assert.equal(body.data.id,advance.id)
 assert.equal(Number(body.data.receivedAmount),10000)
}
assert.equal(Number((await financeCall(prefix+'/payments/coverage')).received),10000)
await financeCall(advanceUrl+'/record',{amount:10001,paymentMethod:'cash',idempotencyKey:receiptKey,description:'Предоплата клиента'},409)
await financeCall(advanceUrl,{plannedAmount:1},409,'PATCH')
await financeCall(advanceUrl+'/record',{amount:60000,paymentMethod:'cash'},201)
assert.match((await financeCall(advanceUrl+'/record',{amount:1,paymentMethod:'cash'},400)).message,/переплатой нужен уникальный ключ/)
assert.equal(Number((await financeCall(prefix+'/payments/coverage')).received),70000)
const [handoffTask] = await nextSteps()
assert.equal(handoffTask.id.split(':')[2], 'technologist')
await call('/api/tasks/'+handoffTask.id,{status:'done'},200,'PATCH',managerAuth)
assert.deepEqual(await stepCodes(), ['specification'])
assert.equal((await call(prefix)).kickoff.ready,true)
assert.equal((await call(prefix,{status:'active'},200,'PATCH')).status,'active')
await call(prefix+'/complete',{userId:'forged',overrideUnmet:true},409)
await call(prefix,{status:'completed'},409,'PATCH')
const specification = await supplyCall('/api/bom', {
 projectId: project.id, items: [{ rowNumber: 1, name: 'Фасад МДФ', article: 'TEST-MDF-01', quantity: 2, unit: null }],
}, 201)
const specificationItem = specification.items[0]
assert.equal(specificationItem.unit, 'шт')
const managerSpecification = await call('/api/bom?projectId='+project.id, undefined, 200, 'GET', managerAuth)
assert.equal(managerSpecification.items[0].id, specificationItem.id)
await supplyCall('/api/bom/'+specification.id+'/lock', {})
assert.deepEqual(await stepCodes(), ['materials','production'])
assert.equal((await financeCall('/api/bom/'+specification.id)).status, 'locked')
const specificationCoverage = await call('/api/bom/coverage-map?projectIds='+project.id, undefined, 200, 'GET', managerAuth)
assert.equal(specificationCoverage[project.id].covered, 1)
 const plate=await supplyCall(prefix+'/productions',{title:'Корпус',type:'PLATE',partnerId:bodySupplier.id,idempotencyKey:'smoke-prod-plate-'+stamp},201)
 const top=await supplyCall(prefix+'/productions',{title:'Столешница',type:'COUNTERTOP',partnerId:supplier.id,materialMode:'partner_materials',idempotencyKey:'smoke-prod-top-'+stamp},201)
assert.deepEqual((await stepCodes()).sort(), ['deliver','materials','send'])
const plateUrl='/api/productions/'+plate.id
const topUrl='/api/productions/'+top.id
const sent=await supplyCall(topUrl+'/mail',{action:'send',requestId:crypto.randomUUID()},201)
assert.deepEqual((await stepCodes()).sort(), ['deliver','materials'])
const imap=new ImapFlow({host:mailHost,port:imapPort,secure:false,doSTARTTLS:false,auth:{user:'partner',pass:partnerPassword},logger:false})
await imap.connect()
const lock=await imap.getMailboxLock('INBOX')
const original=await imap.fetchOne('*',{envelope:true})
assert.equal(original.envelope.subject,sent.subject)
lock.release()
imap.close()
const smtp=nodemailer.createTransport({host:mailHost,port:smtpPort,ignoreTLS:true,auth:{user:'partner',pass:partnerPassword}})
await smtp.sendMail({from:partnerAddress,to:crmAddress,subject:'Re: '+sent.subject,inReplyTo:original.envelope.messageId,references:original.envelope.messageId,text:'Готовность подтверждена.',attachments:[{filename:'confirmation.txt',content:'Manufacturing confirmed.'}]})
const unmatchedSubject = 'Уточнение к столешнице без ссылки на исходное письмо · ' + stamp
await smtp.sendMail({from:partnerAddress,to:crmAddress,subject:unmatchedSubject,text:'Уточнение для снабженца.'})
smtp.close()
let correspondence
for (let batch = 0; batch < 20; batch++) {
 const { processed } = await supplyCall(topUrl+'/mail',{action:'sync'})
 correspondence = await supplyCall(topUrl+'/mail')
 if (!processed || correspondence.unmatched.some(message => message.subject === unmatchedSubject)) break
}
const { messages, unmatched } = correspondence
const reply = messages.find(message => message.direction === 'incoming' && message.subject === 'Re: ' + sent.subject)
assert(reply?.Attachment.length)
const attachment=await fetch(new URL('/api/productions/mail/attachments/' + reply.Attachment[0].id, base),{headers:supplyAuth})
assert.equal(attachment.status, 200)
assert.equal(await attachment.text(),'Manufacturing confirmed.')
const manualReply = unmatched.find(message => message.subject === unmatchedSubject)
assert.ok(manualReply)
assert.ok(!messages.some(message => message.id === manualReply.id))
await supplyCall(topUrl+'/mail',{action:'attach',mailId:manualReply.id})
await supplyCall(plateUrl+'/mail',{action:'attach',mailId:manualReply.id},409)
await supplyCall(topUrl+'/mail',{action:'sync'})
const afterAttach = await supplyCall(topUrl+'/mail')
assert.equal(afterAttach.messages.filter(message => message.id === manualReply.id).length, 1)
assert.ok(!afterAttach.unmatched.some(message => message.id === manualReply.id))
assert.deepEqual((await supplyCall(plateUrl+'/mail')).messages, [])
const agreedDate = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10)
await supplyCall(topUrl+'/mail',{action:'confirm-date',date:agreedDate})
const confirmed = (await supplyCall(prefix+'/productions')).find(item => item.id === top.id)
assert.equal(confirmed.plannedEndDate.slice(0, 10), agreedDate)
assert.ok(confirmed.partnerConfirmedAt)
await supplyCall(plateUrl,{status:'active'},403,'PATCH')
await call(plateUrl,{status:'active'},409,'PATCH')
await supplyCall(plateUrl,{materialsReceived:true},200,'PATCH')
await call(plateUrl,{status:'active'},409,'PATCH')
const dStock=await supplyCall('/api/warehouse',{name:specificationItem.name,article:specificationItem.article,unit:specificationItem.unit,quantity:2},201)
await supplyCall(plateUrl+'/allocation',{bomItemId:specificationItem.id,quantity:2},200,'PUT')
await call(plateUrl,{status:'active'},409,'PATCH')
await supplyCall(plateUrl+'/reserve',{warehouseItemId:dStock.id,bomItemId:specificationItem.id,quantity:2,reason:'D smoke own coverage',idempotencyKey:'smoke-d-reserve-'+stamp},201)
assert.equal((await supplyCall(plateUrl+'/readiness')).productionFullyCovered,true)
await call(topUrl,{status:'active'},409,'PATCH')
await supplyCall(topUrl,{partnerMaterialsConfirmed:true},200,'PATCH')
for(const url of [plateUrl,topUrl]){
 for(const status of ['active','paused','completed']) await supplyCall(url,{status},403,'PATCH')
 await call(url,{status:'active'},200,'PATCH')
 await call(url,{status:'completed'},409,'PATCH')
}
const invoice=await call('/api/invoices',{projectId:project.id,supplierId:supplier.id,totalAmount:55000},201)
const {user:otherManager,headers:otherManagerAuth}=await createPilotUser('manager_designer','Другой менеджер приёмки')
// E04-06: exercise the existing real incoming mail while its project is still open.
{
 const {PrismaClient}=await import('@prisma/client')
 const mailDb=new PrismaClient()
 try{
 const actionsFor = async entityId => (await mailDb.productionHistory.findMany({
   where:{entityId},orderBy:{id:'asc'},select:{action:true}
 })).map(r=>r.action)
 assert.deepEqual(await actionsFor(sent.id),['mail-send','mail-result'])
 assert.deepEqual(await actionsFor(reply.id),['mail-receive'])
 assert.deepEqual(await actionsFor(manualReply.id),['mail-receive','mail-attach'])
 assert.ok((await actionsFor(top.id)).includes('confirm-date'))
 console.log('OPS03C2_MAIL_HISTORY',top.id)
 const mailUrl=topUrl+'/mail'
 const confirm=(date,status=200,headers=supplyAuth)=>call(mailUrl,{action:'confirm-date',date},status,'POST',headers)
 const snapshot=id=>mailDb.production.findUnique({where:{id}})
 const noReply=await snapshot(plate.id)
 await supplyCall(plateUrl+'/mail',{action:'confirm-date',date:'2099-06-20'},409)
 assert.deepEqual(await snapshot(plate.id),noReply)
 await call(topUrl,{plannedStartDate:'2099-06-01',plannedEndDate:'2099-06-30'},200,'PATCH')
 const before=await snapshot(top.id)
 await confirm('2099-06-20',401,{})
 await confirm('2099-06-20',403,otherManagerAuth)
 for(const date of ['2099-02-29','2099-05-31','2099-06-20T00:00:00Z',null])await confirm(date,400)
 assert.deepEqual(await snapshot(top.id),before)
 await confirm('2099-06-20',403,managerAuth)
 await confirm('2099-06-20',200)
 const confirmed=await snapshot(top.id)
 assert.equal(confirmed.plannedEndDate.toISOString().slice(0,10),'2099-06-20')
 assert.ok(confirmed.partnerConfirmedAt)
 assert.ok(confirmed.partnerConfirmedAt>=before.partnerConfirmedAt)
 // Both operations are valid against the initial row, but mutually incompatible.
 // Exercise both serial orders explicitly, then race two actual HTTP writers.
 for(const first of ['patch','mail','race']){
   await call(topUrl,{plannedStartDate:'2099-06-01',plannedEndDate:'2099-06-30'},200,'PATCH')
   const patch=()=>fetch(new URL(topUrl,base),{method:'PATCH',headers:{...auth,'content-type':'application/json'},body:JSON.stringify({plannedStartDate:'2099-06-25'})})
   const mail=()=>fetch(new URL(mailUrl,base),{method:'POST',headers:{...supplyAuth,'content-type':'application/json'},body:JSON.stringify({action:'confirm-date',date:'2099-06-20'})})
   let responses
   if(first==='patch')responses=[await patch(),await mail()]
   else if(first==='mail')responses=[await mail(),await patch()]
   else responses=await Promise.all([patch(),mail()])
   assert.deepEqual(responses.map(r=>r.status).sort(),[200,400])
   const stored=await snapshot(top.id)
   assert.ok(stored.plannedEndDate>=stored.plannedStartDate)
   if(stored.plannedStartDate.toISOString().slice(0,10)==='2099-06-25')assert.equal(stored.plannedEndDate.toISOString().slice(0,10),'2099-06-30')
   else assert.equal(stored.plannedEndDate.toISOString().slice(0,10),'2099-06-20')
 }
 // Deterministically hold the same row lock while changing the start date.
 // The request may read the old row before waiting; it must re-read after lock.
 await call(topUrl,{plannedStartDate:'2099-06-01',plannedEndDate:'2099-06-30'},200,'PATCH')
 let pending
 await mailDb.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "Production" WHERE id=${top.id} FOR UPDATE`
   pending=fetch(new URL(mailUrl,base),{method:'POST',headers:{...supplyAuth,'content-type':'application/json'},body:JSON.stringify({action:'confirm-date',date:'2099-06-20'})})
   await new Promise(resolve=>setTimeout(resolve,150))
   await tx.$queryRaw`SELECT set_config('crm.production_actor',${supplyUser.id},true) AS actor, set_config('crm.production_action','update',true) AS action`
   await tx.production.update({where:{id:top.id},data:{plannedStartDate:new Date('2099-06-25'),updatedAt:new Date()}})
 })
 const rejected=await pending
 assert.equal(rejected.status,400,await rejected.text())
 const after=await snapshot(top.id)
 assert.equal(after.plannedStartDate.toISOString().slice(0,10),'2099-06-25')
 assert.equal(after.plannedEndDate.toISOString().slice(0,10),'2099-06-30')
 // Restore the original fixture dates through the same validated API.
 await call(topUrl,{plannedStartDate:null,plannedEndDate:agreedDate},200,'PATCH')
 await confirm(agreedDate)
 console.log('E04-06: real incoming mail, no-reply and RBAC denial, calendar/range validation, both serial orders and concurrent date changes verified.')
 }finally{await mailDb.$disconnect()}
}

// OPS-FIX-03C.1: only factory work gates readiness. No fake delivery or installation.
async function finishFactoryStages(url) {
 const codes=['ZAKAZ_MATERIALOV','POSTUPLENIE','RASKROY','POLIROVKA','KONTROL_KACHESTVA','UPAKOVKA']
 const rows=await supplyCall(url+'/stages')
 assert.equal(rows.length,8)
 const before=await supplyCall(url)
 const first='/api/stages/'+rows.find(r=>r.code===codes[0]).id
 await call(first,undefined,409,'DELETE')
 await call(first,{code:'REPLACED'},409,'PATCH')
 await call(url,{progress:100},409,'PATCH')
 await call(url,{status:'completed'},409,'PATCH')
 await call(url,undefined,409,'DELETE')
 assert.deepEqual(await supplyCall(url),before)
 for(const code of codes){
   const path='/api/stages/'+rows.find(r=>r.code===code).id
   await call(path,{status:'active'},200,'PATCH')
   if(code==='UPAKOVKA') await call(url,{status:'completed'},409,'PATCH')
   const stage=await call(path,{status:'completed'},200,'PATCH')
   assert.ok(stage.completedAt)
 }
 await call(url,{status:'completed',materialMode:'our_materials'},409,'PATCH')
}
for(const url of [plateUrl,topUrl]){
 await finishFactoryStages(url)
 const finished=await call(url,{status:'completed'},200,'PATCH')
 assert.equal(finished.progress,100)
 assert.ok(finished.actualEndDate)
 const snapshot=await supplyCall(url)
 const external=snapshot.ProductionStage.filter(s=>['DOSTAVKA','MONTAZH'].includes(s.code))
 assert.equal(external.length,2)
 assert.ok(external.every(s=>s.status==='pending'))
 for(const body of [{status:'completed'},{status:'active'},{progress:100},{notes:'late'},
   {type:'COUNTERTOP',plannedEndDate:'2099-01-02'},{materialMode:'partner_materials'},
   {partnerId:null},{attributes:{test:true}},{materialsReceived:true}]){
   await call(url,body,409,'PATCH')
 }
 await call(url,undefined,409,'DELETE')
 await supplyCall(url+'/mail',{action:'confirm-date',date:agreedDate},409)
 await call(url+'/stages',{code:'late',name:'Late',order:10},409,'POST')
 await call('/api/stages/'+external[0].id,{status:'completed'},409,'PATCH')
 await call('/api/stages/'+external[0].id,undefined,409,'DELETE')
 assert.deepEqual(await supplyCall(url),snapshot)
 console.log('OPS03C1_TERMINAL',url,finished.actualEndDate)
}
for(const link of [{projectId:project.id},{dealId:deal.id},{contactId:client.id}]){
  await call('/api/tasks',{title:'Чужая задача',...link},404,'POST',otherManagerAuth)
}
await call('/api/tasks',{title:'Чужой исполнитель',assigneeId:supplyUser.id},403,'POST',managerAuth)
const scopedTask=await call('/api/tasks',{title:'Проверка полномочий задачи',projectId:project.id,dealId:deal.id,contactId:client.id},201,'POST',managerAuth)
assert.equal(scopedTask.assigneeId,manager.id)
assert.equal(scopedTask.createdBy,manager.id)
await call('/api/tasks/'+scopedTask.id,{title:'Чужая правка'},403,'PATCH',otherManagerAuth)
await call('/api/tasks/'+scopedTask.id,{assigneeId:supplyUser.id},403,'PATCH',managerAuth)
for(const suffix of ['recreate','reschedule']){
  await call('/api/tasks/'+scopedTask.id+'/'+suffix,{dueDate:'2027-01-15',failedReason:'Проверка',assigneeId:supplyUser.id},403,'POST',managerAuth)
}
await call('/api/tasks/'+scopedTask.id,{status:'done'},200,'PATCH',managerAuth)
await call('/api/tasks/'+scopedTask.id,undefined,200,'DELETE',managerAuth)
await call('/api/tasks/'+scopedTask.id,{status:'todo'},404,'PATCH',managerAuth)
await call('/api/tasks/'+scopedTask.id+'/reschedule',{dueDate:'2027-01-15'},404,'POST',managerAuth)

for(const suffix of ['convert','create-project','move']){
  const body=suffix==='move'?{stageId:initialStage.id}:{name:'Недопустимый чужой проект'}
  await call('/api/deals/'+deal.id+'/'+suffix,body,404,'POST',otherManagerAuth)
  await supplyCall('/api/deals/'+deal.id+'/'+suffix,body,403,'POST')
}
await call('/api/projects',{dealId:deal.id,name:'Чужой проект'},404,'POST',otherManagerAuth)
await call('/api/projects/'+project.id,{managerId:'forged'},403,'PATCH',managerAuth)
await call('/api/projects/'+project.id,{dealId:'forged'},409,'PATCH',managerAuth)
await call('/api/projects/'+project.id,{specFileId:'missing-file'},404,'PATCH',managerAuth)
await call('/api/deals/'+deal.id+'/move',{stageId:'missing-stage'},400,'POST',managerAuth)
assert.equal((await call('/api/projects/'+project.id)).managerId,manager.id)

const offerForScope=await call('/api/deals/'+deal.id+'/offers',{title:'Проверка доступа к КП',amount:100000},201,'POST',managerAuth)
await call('/api/offers/'+offerForScope.id,undefined,200,'GET',managerAuth)
await call('/api/offers/'+offerForScope.id,undefined,404,'GET',otherManagerAuth)
await call('/api/offers/'+offerForScope.id,{amount:1},404,'PATCH',otherManagerAuth)
await call('/api/offers/'+offerForScope.id,undefined,404,'DELETE',otherManagerAuth)
await supplyCall('/api/offers/'+offerForScope.id,undefined,403,'GET')
const interaction=await call('/api/interactions',{contactId:client.id,type:'note',content:'Проверка доступа'},201,'POST',managerAuth)
assert.ok((await call('/api/interactions',undefined,200,'GET',managerAuth)).some(x=>x.id===interaction.id))
assert.ok(!(await call('/api/interactions',undefined,200,'GET',otherManagerAuth)).some(x=>x.id===interaction.id))
await call('/api/interactions/'+interaction.id,undefined,404,'GET',otherManagerAuth)
await call('/api/interactions/'+interaction.id,{authorId:'forged'},400,'PUT',managerAuth)
await call('/api/interactions',{contactId:client.id,type:'note'},404,'POST',otherManagerAuth)
await supplyCall('/api/interactions',undefined,403,'GET')
const invalidUpload=new FormData()
invalidUpload.set('file',new Blob(['test'],{type:'text/plain'}),'scope.txt')
invalidUpload.set('entityType','../invalid')
await call('/api/files',invalidUpload,400,'POST',managerAuth)
const validUpload=new FormData()
validUpload.set('file',new Blob(['scope-check'],{type:'text/plain'}),'scope.txt')
validUpload.set('entityType','general')
const scopeFile=await call('/api/files',validUpload,201,'POST',managerAuth)
const {downloadUrl}=await call('/api/files/'+scopeFile.id,undefined,200,'GET',managerAuth)
assert.ok(downloadUrl.startsWith('/api/files/download'))
{
  const ownDownload=await fetch(new URL(downloadUrl,base),{headers:managerAuth})
  assert.equal(ownDownload.status,200)
  assert.equal(await ownDownload.text(),'scope-check')
  await call(downloadUrl,undefined,404,'GET',otherManagerAuth)
}
await call('/api/files/'+scopeFile.id+'?removeFromStorage=true',undefined,200,'DELETE',managerAuth)
await call(downloadUrl,undefined,404,'GET',managerAuth)

assert.equal(client.ownerId,manager.id)
assert.equal((await call('/api/contacts/'+client.id,undefined,200,'GET',managerAuth)).id,client.id)
assert.equal((await call('/api/contracts/'+contract.id,undefined,200,'GET',managerAuth)).id,contract.id)
assert.ok((await call('/api/contacts',undefined,200,'GET',managerAuth)).some(c=>c.id===client.id))
assert.ok((await call('/api/deals',undefined,200,'GET',managerAuth)).some(d=>d.id===deal.id))
assert.ok((await call('/api/contracts',undefined,200,'GET',managerAuth)).some(c=>c.id===contract.id))
for(const [path,id] of [['contacts',client.id],['deals',deal.id],['contracts',contract.id]]){
  assert.ok(!(await call('/api/'+path,undefined,200,'GET',otherManagerAuth)).some(x=>x.id===id))
  await supplyCall('/api/'+path,undefined,403,'GET')
}
await call('/api/contacts/'+client.id,undefined,404,'GET',otherManagerAuth)
await call('/api/deals/'+deal.id,undefined,404,'GET',otherManagerAuth)
await call('/api/contacts/'+crypto.randomUUID(),undefined,404,'GET',otherManagerAuth)
await call('/api/deals/'+crypto.randomUUID(),undefined,404,'GET',otherManagerAuth)
await call('/api/contacts/'+client.id+'/interactions',undefined,404,'GET',otherManagerAuth)
await call('/api/contacts/'+client.id,{ownerId:'forged'},403,'PUT',managerAuth)
await call('/api/deals/'+deal.id,{managerId:'forged'},403,'PATCH',managerAuth)
for(const suffix of ['', '/signers','/versions','/documents/package','/documents/sale-contract']){
  await call('/api/contracts/'+contract.id+suffix,undefined,404,'GET',otherManagerAuth)
  await supplyCall('/api/contracts/'+contract.id+suffix,undefined,403,'GET')
}
await call('/api/contracts/'+contract.id,{amount:1},404,'PATCH',otherManagerAuth)
await call('/api/contracts/'+contract.id+'/versions',{contentMd:'Подмена',createdBy:manager.id},404,'POST',otherManagerAuth)
await call('/api/contracts/'+contract.id+'/signers',{name:'Подмена'},404,'POST',otherManagerAuth)
const versionByManager=await call('/api/contracts/'+contract.id+'/versions',{contentMd:'Проверка автора версии',createdBy:'forged'},201,'POST',managerAuth)
assert.equal(versionByManager.createdBy,manager.id)
for(const suffix of ['contacts','comments','offers']){
  await call('/api/deals/'+deal.id+'/'+suffix,undefined,404,'GET',otherManagerAuth)
  await supplyCall('/api/deals/'+deal.id+'/'+suffix,undefined,403,'GET')
}
for(const [type,id] of [['contact',client.id],['deal',deal.id],['contract',contract.id]]){
  const found=await call('/api/search/entities?type='+type+'&ids='+encodeURIComponent(id),undefined,200,'GET',managerAuth)
  assert.ok(found.some(x=>x.id===id))
  const hidden=await call('/api/search/entities?type='+type+'&ids='+encodeURIComponent(id),undefined,200,'GET',otherManagerAuth)
  assert.ok(!hidden.some(x=>x.id===id))
  await supplyCall('/api/search/entities?type='+type+'&ids='+encodeURIComponent(id),undefined,403,'GET')
}
const foreignSearch=await call('/api/search?q='+encodeURIComponent(stamp),undefined,200,'GET',otherManagerAuth)
assert.ok(!foreignSearch.deals.some(x=>x.id===deal.id)&&!foreignSearch.contracts.some(x=>x.id===contract.id))

await call('/api/analytics/funnel',undefined,403,'GET',supplyAuth)
await call('/api/files?uploadedBy=foreign-user',undefined,403,'GET',otherManagerAuth)
await supplyCall('/api/analytics/cashflow?months=37',undefined,400)
const orgSummaryForFinance=await financeCall('/api/analytics/transactions-summary?groupBy=project')
const orgSummaryForSupply=await supplyCall('/api/analytics/transactions-summary?groupBy=project')
assert.ok(!orgSummaryForSupply.some(g=>g.name==='Unassigned'))
await call(bonusUrl,undefined,404,'GET',otherManagerAuth)
assert.equal((await call('/api/invoices?projectId='+project.id,undefined,200,'GET',otherManagerAuth)).length,0)
await call('/api/invoices',{projectId:project.id,supplierId:supplier.id,totalAmount:1},404,'POST',otherManagerAuth)
assert.equal((await call('/api/transactions?projectId='+project.id,undefined,200,'GET',otherManagerAuth)).length,0)
await call('/api/invoices',{projectId:project.id,supplierId:supplier.id,items:[{name:'bad',quantity:1,price:1,isMatch:true}]},400)
const invUrl = '/api/invoices/'+invoice.id
await call(prefix, undefined, 409, 'DELETE')
assert.equal((await call(invUrl)).id, invoice.id)
const invItem = await supplyCall(invUrl+'/items', { name: 'Пилотная позиция', quantity: 1, price: 55000 }, 201)
const itemUrl = '/api/invoices/items/'+invItem.id
await call(invUrl, { status: 'approved' }, 400, 'PATCH')
// E01-05: real HTTP requests against the isolated PostgreSQL pilot.
// The existing invoice is used, so the financial fixture totals are unchanged.
const approvalPayload = { type: 'payment', entityId: invoice.id }
await supplyCall('/api/approvals', approvalPayload, 409)
const payUrl = '/api/invoices/'+invoice.id+'/pay'
await financeCall(payUrl, {}, 409)
await supplyCall('/api/invoices/'+invoice.id+'/approve', {}, 403)
await supplyCall('/api/invoices/'+invoice.id+'/status', { status: 'approved' }, 403, 'PATCH')
await call('/api/invoices/'+invoice.id+'/status', { status: 'verified' }, 200, 'PATCH')
await call('/api/invoices/'+invoice.id+'/approve', {})
await financeCall(payUrl, {}, 409)
await supplyCall(payUrl, {}, 403)
await call(payUrl, {}, 403, 'POST', managerAuth)
await supplyCall('/api/approvals', { ...approvalPayload, amount: 1 }, 409)
const simultaneous = await Promise.all(Array.from({ length: 4 }, async () => {
 const response = await fetch(new URL('/api/approvals', base), {
  method: 'POST', headers: { ...supplyAuth, 'content-type': 'application/json' },
  body: JSON.stringify(approvalPayload),
 })
 return { status: response.status, body: await response.json() }
}))
assert.deepEqual(simultaneous.map(item => item.status).sort(), [201,409,409,409], JSON.stringify(simultaneous))
const firstApproval = simultaneous.find(item => item.status === 201).body.data
assert.equal(Number(firstApproval.amount), 55000)
assert.equal((await supplyCall('/api/approvals?type=payment')).filter(item => item.entityId === invoice.id).length, 1)
await supplyCall('/api/approvals/'+firstApproval.id+'/decide', { decision: 'approved' }, 403)
await financeCall(payUrl, {}, 409)
await call('/api/approvals/'+firstApproval.id+'/decide', { decision: 'rejected' })
await call('/api/approvals/'+firstApproval.id+'/decide', { decision: 'approved' }, 409)
await financeCall(payUrl, {}, 409)
const nextApproval = await supplyCall('/api/approvals', approvalPayload, 201)
await call('/api/approvals/'+nextApproval.id+'/decide', { decision: 'approved' })
await supplyCall('/api/approvals', approvalPayload, 409)
await call(invUrl, { supplierId: bodySupplier.id }, 409, 'PATCH')
await call(invUrl, undefined, 409, 'DELETE')
await supplyCall(invUrl+'/items', { name: 'Подмена', quantity: 1, price: 1 }, 409)
await supplyCall(itemUrl, { price: 1 }, 409, 'PATCH')
await supplyCall(itemUrl, undefined, 409, 'DELETE')
await supplyCall(itemUrl+'/unmatch', {}, 409)
await supplyCall(itemUrl+'/match', { bomItemId: 'missing' }, 409)
await supplyCall(invUrl+'/recompute', {}, 409)
await supplyCall(invUrl+'/reopen', { reason: 'Несанкционированный отзыв' }, 403)
await call(invUrl+'/reopen', { reason: ' ' }, 400)
await call(invUrl+'/reopen', { reason: 'Проверка повторного согласования' })
assert.equal((await call('/api/approvals/'+nextApproval.id)).status, 'revoked')
await financeCall(payUrl, {}, 409)
await supplyCall(itemUrl, { price: 55000 }, 200, 'PATCH')
await call(invUrl+'/status', { status: 'verified' }, 200, 'PATCH')
await call(invUrl+'/approve', {})
const pendingBeforeBankChange = await supplyCall('/api/approvals', approvalPayload, 201)
const supplierUrl = '/api/counterparties/'+supplier.id
const originalBankAccount = supplier.bankAccount ?? null
const alternateBankAccount = originalBankAccount === '40702810000000000001' ? '40702810000000000002' : '40702810000000000001'
await supplyCall(supplierUrl, { bankAccount: alternateBankAccount }, 403, 'PUT')
await call(supplierUrl, { bankAccount: alternateBankAccount }, 200, 'PUT')
await call('/api/approvals/'+pendingBeforeBankChange.id+'/decide', { decision: 'approved' }, 409)
await call('/api/approvals/'+pendingBeforeBankChange.id+'/decide', { decision: 'rejected' })
const beforeSecondChange = await supplyCall('/api/approvals', approvalPayload, 201)
await call('/api/approvals/'+beforeSecondChange.id+'/decide', { decision: 'approved' })
await call(supplierUrl, { bankAccount: originalBankAccount }, 200, 'PUT')
await financeCall(payUrl, {}, 409)
await call(supplierUrl, { bankAccount: alternateBankAccount }, 200, 'PUT')
await financeCall(payUrl, {}, 409)
await call(invUrl+'/reopen', { reason: 'Повторное согласование после изменения реквизитов' })
assert.equal((await call('/api/approvals/'+beforeSecondChange.id)).status, 'revoked')
await call(supplierUrl, { bankAccount: originalBankAccount }, 200, 'PUT')
await call(invUrl+'/status', { status: 'verified' }, 200, 'PATCH')
await call(invUrl+'/approve', {})
const replacementApproval = await supplyCall('/api/approvals', approvalPayload, 201)
await call('/api/approvals/'+replacementApproval.id+'/decide', { decision: 'approved' })
const calendarPayload={invoiceId:invoice.id,date:'2026-12-20',amount:55000,type:'expense',description:'План оплаты пилота'}
await supplyCall('/api/cashflow-payments',calendarPayload,403)
await financeCall('/api/cashflow-payments',{...calendarPayload,status:'paid'},409)
await financeCall('/api/cashflow-payments',{...calendarPayload,amount:1},409)
await financeCall('/api/cashflow-payments',{...calendarPayload,counterpartyId:bodySupplier.id},409)
const planResults=await Promise.all(Array.from({length:4},async()=>{const res=await fetch(new URL('/api/cashflow-payments',base),{method:'POST',headers:{...accountantAuth,'content-type':'application/json'},body:JSON.stringify(calendarPayload)});return {status:res.status,body:await res.json()}}))
assert.deepEqual(planResults.map(x=>x.status).sort(),[201,409,409,409],JSON.stringify(planResults))
const calendarPlan=planResults.find(x=>x.status===201).body.data
const calendarUrl='/api/cashflow-payments/'+calendarPlan.id
assert.equal(calendarPlan.projectId,project.id)
assert.equal(calendarPlan.counterpartyId,supplier.id)
await call(calendarUrl,{status:'paid'},403,'PATCH',managerAuth)
await financeCall(calendarUrl,{status:'paid'},409,'PATCH')
await financeCall(calendarUrl,{amount:1},409,'PATCH')
await call(calendarUrl,undefined,409,'DELETE')
await financeCall(calendarUrl,{status:'scheduled'},200,'PATCH')
const calendarList=await fetch(new URL('/api/cashflow-payments?projectId='+project.id+'&status=scheduled&counterpartyId='+supplier.id+'&type=expense',base),{headers:accountantAuth})
assert.equal(calendarList.status,200)
const calendarFiltered=await calendarList.json()
assert.equal(calendarFiltered.count,1)
assert.equal(calendarFiltered.data[0].id,calendarPlan.id)
const orgCalendar=await financeCall('/api/cashflow-payments',{date:'2026-12-20',amount:1,type:'expense'},201)
await supplyCall('/api/cashflow-payments/'+orgCalendar.id,undefined,404)
await call('/api/cashflow-payments/'+orgCalendar.id,undefined,200,'DELETE')
console.log('Approval integrity: real concurrent requests, invoice amount, role and repeat creation verified.')

const act=await call(prefix+'/acceptance-act',{},201)
const pilotObligation=await financeCall(prefix+'/finance/obligations',{code:'PILOT-ORDER',amountKopecks:'10000000'},201)
const pilotAllocation=await financeCall(prefix+'/finance/allocations',{
 acceptanceActId:act.id,obligationId:pilotObligation.id,amountKopecks:'10000000',
},201)
const trip=await call('/api/deliveries',{projectId:project.id,supplierId:supplier.id,cost:5000,costAllocationId:pilotAllocation.id},201)
await financeCall('/api/deliveries/'+trip.id+'/status',{status:'delivered'},404,'PATCH')
await supplyCall('/api/deliveries/'+trip.id+'/status',{status:'delivered'},200,'PATCH')
const job=await call(prefix+'/installations',{cost:5000,costAllocationId:pilotAllocation.id},201)
const jobUrl='/api/installations/'+job.id+'/status'
await call(jobUrl,{status:'started'},409,'PATCH')
const earlyJob = await call(prefix+'/installations',{cost:0},201)
const earlyJobUrl = '/api/installations/' + earlyJob.id + '/status'
const exceptionReason = 'Тест приёмки: руководитель согласовал ранний выезд.'
await call(earlyJobUrl,{status:'started',paymentExceptionReason:exceptionReason},403,'PATCH',managerAuth)
await call(earlyJobUrl,{status:'started',paymentExceptionReason:' '},400,'PATCH')
const earlyStart = await call(earlyJobUrl, {
 status: 'started', paymentExceptionReason: exceptionReason, userId: manager.id,
}, 200, 'PATCH')
assert.equal(earlyStart.status, 'started')
assert.ok(earlyStart.actualStartDate)
const file=[
'1CClientBankExchange','Кодировка=UTF-8','СекцияРасчСчет','РасчСчет=40702810000000000001','ДатаКонца=12.12.2026','КонецРасчСчет',
'СекцияДокумент=Платежное поручение','Номер='+stamp+'1','Дата=12.12.2026','Сумма=30000','ПлательщикСчет=40702810000000000002','ПолучательСчет=40702810000000000001','КонецДокумента',
'СекцияДокумент=Платежное поручение','Номер='+stamp+'2','Дата=12.12.2026','Сумма=30000','ПлательщикСчет=40702810000000000001','ПолучательСчет=40702810000000000003','КонецДокумента','КонецФайла'
].join('\r\n')
async function upload(contents) {
 const form=new FormData()
 form.set('file', new Blob([contents],{type:'text/plain'}),'pilot.txt')
 return financeCall('/api/finance/statements/import',form,201)
}
const imported=await upload(file)
await call('/api/finance/statements/'+imported.id, undefined, 409, 'DELETE')
assert.equal(imported.id,(await upload(file)).id)
const income=imported.BankTransaction.find(x=>x.direction==='incoming')
const expense=imported.BankTransaction.find(x=>x.direction==='outgoing')
await financeCall('/api/finance/bank-transactions/'+income.id+'/confirm',{projectPaymentId:final.id},201)
await financeCall('/api/finance/bank-transactions/'+expense.id+'/confirm',{invoiceId:invoice.id},201)
await financeCall('/api/finance/bank-transactions/'+expense.id+'/confirm',{invoiceId:invoice.id},200)
await call('/api/finance/statements/'+imported.id, undefined, 409, 'DELETE')
assert.equal((await financeCall('/api/finance/statements/'+imported.id)).id, imported.id)
const matchingOrders = await financeCall('/api/search/entities?type=project&q='+encodeURIComponent(project.externalNumber))
assert.ok(matchingOrders.some(item => item.id === project.id))
const openFinances = await financeCall(prefix+'/finances')
assert.equal(openFinances.payable,25000)
assert.equal(openFinances.operations.filter(item => item.type === 'income' && item.description === 'Предоплата клиента').reduce((s,item)=>s+item.amount,0),70000)
const openBill = openFinances.bills.find(item => item.id === invoice.id)
assert.equal(openBill?.outstanding, 25000)
assert.equal(Number((await financeCall(calendarUrl)).amount),25000)
await call(invUrl+'/reopen', { reason: 'Отзыв после оплаты' }, 409)
const paidOperation = openFinances.operations.find(item => item.invoiceId === invoice.id && item.type === 'expense')
assert.equal(paidOperation?.amount, 30000)
assert.ok(await financeCall('/api/invoices/'+openBill.id))
assert.ok(await financeCall('/api/transactions/'+paidOperation.id))
const protectedTx = '/api/transactions/'+paidOperation.id
await financeCall(protectedTx, { amount: 1 }, 409, 'PATCH')
await financeCall(protectedTx, undefined, 409, 'DELETE')
await financeCall('/api/transactions', { invoiceId: invoice.id }, 409)
await financeCall('/api/transactions', { source: 'import' }, 409)
await supplyCall('/api/transactions', {}, 403)
await supplyCall('/api/finance/bank-transactions/'+expense.id+'/confirm', { invoiceId: invoice.id }, 403)
await supplyCall('/api/finance/statements/import', {}, 403)
await supplyCall('/api/finance/statements/'+imported.id+'/match', {}, 403)
await financeCall(payUrl, { amount: 25000.01 }, 400)
await financeCall(payUrl, { amount: 10000 }, 400)
const partialKey = crypto.randomUUID()
const partialPayment=await financeCall(payUrl, { amount: 10000, idempotencyKey: partialKey })
assert.equal(Number((await financeCall(calendarUrl)).amount),15000)
const partialReplay=await financeCall(payUrl, { amount: 10000, idempotencyKey: partialKey })
assert.equal(partialReplay.replay,true)
assert.equal(partialReplay.transaction.id,partialPayment.transaction.id)
await financeCall(payUrl, { amount: 10001, idempotencyKey: partialKey }, 409)
const payResponses = await Promise.all(Array.from({ length: 2 }, async () => {
 const response = await fetch(new URL(payUrl, base), { method: 'POST', headers: { ...accountantAuth, 'content-type': 'application/json' }, body: '{}' })
 return { status: response.status, body: await response.json() }
}))
assert.deepEqual(payResponses.map(item => item.status).sort(), [200,409], JSON.stringify(payResponses))
assert.equal(Number(payResponses.find(item => item.status === 200).body.data.transaction.amount), 15000)
const closedCalendar=await financeCall(calendarUrl)
assert.equal(closedCalendar.status,'paid')
assert.equal(Number(closedCalendar.amount),55000)
await call(calendarUrl,{status:'planned'},409,'PATCH')
await call(calendarUrl,undefined,409,'DELETE')
await financeCall(payUrl, {}, 409)
console.log('Payment integrity: roles, approval, partial replay, overpayment and concurrent final payment verified.')
await call(jobUrl,{status:'started'},200,'PATCH')
await call(jobUrl,{status:'completed'},200,'PATCH')
await call(earlyJobUrl,{status:'completed'},200,'PATCH')
const signed=await call('/api/acceptance-acts/'+act.id+'/sign',{signedById:'forged'},200,'PATCH')
assert.notEqual(signed.signedById,'forged')
const bonus=await call(prefix+'/designer-bonus')
const bonusPaidUrl='/api/designer-bonuses/'+bonus.id+'/mark-paid'
await call(bonusPaidUrl,{},403,'PATCH',managerAuth)
{
 const url=new URL(process.env.DATABASE_URL)
 assert.ok(['localhost','127.0.0.1'].includes(url.hostname)&&url.pathname==='/crm_smoke'&&base.port==='3026')
 const {PrismaClient}=await import('@prisma/client')
 const setup=new PrismaClient()
 try{
  const category=await setup.category.create({data:{id:crypto.randomUUID(),type:'expense',name:'Выплаты исполнителям '+stamp,updatedAt:new Date()}})
  await setup.setting.create({data:{id:crypto.randomUUID(),key:'finance.performerPayoutCategoryId',value:category.id}})
 }finally{await setup.$disconnect()}
}
const bonusPaidResults=await Promise.all([financeCall(bonusPaidUrl,{},200,'PATCH'),financeCall(bonusPaidUrl,{},200,'PATCH')])
assert.equal(bonusPaidResults[0].status,'paid')
assert.equal(bonusPaidResults[0].paidAt,bonusPaidResults[1].paidAt)
await financeCall(bonusUrl,{amount:1},409,'PUT')
assert.equal(Number((await call(bonusUrl)).amount),10000)
const details=await call(prefix)
assert.deepEqual(details.stages,details.ProjectStage)
assert.equal(details.stages.length,7)
for(const stage of details.stages) await call(prefix+'/stages/'+stage.id,{status:'completed'},200,'PATCH')
// E05-03: verify the actual ready-to-close project against concurrent stage writers.
const stageProbe=(details.stages ?? details.ProjectStage)[0]
const stagePath=prefix+'/stages/'+stageProbe.id
const stageWrite=(body,headers=auth)=>fetch(new URL(stagePath,base),{method:'PATCH',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)})
await call(stagePath,{status:'completed',startDate:'2099-06-01',endDate:'2099-06-30'},200,'PATCH');
await call(stagePath,{startDate:'2099-07-01'},400,'PATCH',managerAuth)
await call(stagePath,{endDate:'2099-05-31'},400,'PATCH',managerAuth)
await call(stagePath,{startDate:'2099-02-29'},400,'PATCH',managerAuth)
await call(stagePath,{completedAt:'2099-02-29'},400,'PATCH',managerAuth)
await call(stagePath,{status:'blocked',completedAt:'2099-06-15'},400,'PATCH',managerAuth)
await call(stagePath,{status:'blocked'},404,'PATCH',otherManagerAuth)
await call(stagePath,{status:'blocked'},401,'PATCH',{})
const resetStage=await call(stagePath,{status:'blocked'},200,'PATCH',managerAuth)
assert.equal(resetStage.completedAt,null)
const restoredStage=await call(stagePath,{status:'completed'},200,'PATCH');
assert.ok(restoredStage.completedAt)
const dates=await Promise.all([stageWrite({startDate:'2099-06-25'}),stageWrite({endDate:'2099-06-20'})])
assert.deepEqual(dates.map(x=>x.status).sort(),[200,400])
for(const response of dates)await response.arrayBuffer()
const afterDates=(await call(prefix)).ProjectStage.find(s=>s.id===stageProbe.id)
assert.ok(new Date(afterDates.endDate)>=new Date(afterDates.startDate))
await call(stagePath,{startDate:null,endDate:null},200,'PATCH',managerAuth)
// E05-04: force each readiness failure on the existing disposable ready order.
// Restore exact fixture values before continuing the cumulative pilot.
{
 const {PrismaClient}=await import('@prisma/client')
 const checkDb=new PrismaClient()
 try{
  const snapshot=async()=>({
   project:await checkDb.project.findUnique({where:{id:project.id},select:{status:true,completedAt:true,warrantyStartDate:true,warrantyEndDate:true,warrantyNotes:true,contractAmount:true}}),
   deal:await checkDb.deal.findUnique({where:{id:deal.id}}),
   histories:await checkDb.projectStatusHistory.count({where:{projectId:project.id,toStatus:'completed'}}),
   dealHistories:await checkDb.dealHistory.count({where:{dealId:deal.id}})
  })
  const before=await snapshot()
  const check=async(key,mutate,restore)=>{
   await mutate()
   try{
    const readiness=await call(prefix+'/closure-readiness')
    assert.equal(readiness.conditions.find(c=>c.key===key).met,false,JSON.stringify(readiness))
    await call(prefix+'/complete',{},409,'POST',managerAuth)
    const after=await snapshot()
    assert.deepEqual({...after,project:{...after.project,contractAmount:before.project.contractAmount}},before)
   }finally{await restore()}
  }
  const stage=await checkDb.projectStage.findUniqueOrThrow({where:{id:stageProbe.id}})
  await check('stages_completed',()=>checkDb.projectStage.update({where:{id:stage.id},data:{status:'blocked',completedAt:null}}),()=>checkDb.projectStage.update({where:{id:stage.id},data:{status:stage.status,completedAt:stage.completedAt}}))
  const contractRow=await checkDb.contract.findUniqueOrThrow({where:{id:contract.id}})
  await check('contract_signed',()=>checkDb.contract.update({where:{id:contract.id},data:{status:'draft',signedAt:null}}),()=>checkDb.contract.update({where:{id:contract.id},data:{status:contractRow.status,signedAt:contractRow.signedAt}}))
  // Legacy unsigned state is simulated only in the disposable DB; production APIs remain immutable.
  const actRow=await checkDb.acceptanceAct.findUniqueOrThrow({where:{id:act.id}})
  await check('act_signed',()=>checkDb.acceptanceAct.update({where:{id:act.id},data:{status:'draft',signedAt:null,signedById:null}}),()=>checkDb.acceptanceAct.update({where:{id:act.id},data:{status:actRow.status,signedAt:actRow.signedAt,signedById:actRow.signedById}}))
  // Avoid altering protected confirmed ledger evidence: add a temporary unpaid invoice instead,
  // and test customer balance by changing the project contract amount then restoring it.
  await check('client_paid',()=>checkDb.project.update({where:{id:project.id},data:{contractAmount:Number(before.project.contractAmount)+1}}),()=>checkDb.project.update({where:{id:project.id},data:{contractAmount:before.project.contractAmount}}))
  const tempInvoiceId=crypto.randomUUID()
  await check('supplier_invoices_paid',()=>checkDb.invoice.create({data:{id:tempInvoiceId,number:'E05-close-'+stamp,projectId:project.id,supplierId:supplier.id,totalAmount:1,status:'received',updatedAt:new Date()}}),()=>checkDb.invoice.delete({where:{id:tempInvoiceId}}))
  const tempJobId=crypto.randomUUID()
  await check('work_completed',()=>checkDb.installation.create({data:{id:tempJobId,projectId:project.id,number:999,status:'planned',updatedAt:new Date()}}),()=>checkDb.installation.delete({where:{id:tempJobId}}))
  const tempDeliveryId=crypto.randomUUID()
  await check('work_completed',()=>checkDb.delivery.create({data:{id:tempDeliveryId,projectId:project.id,supplierId:supplier.id,status:'pending',updatedAt:new Date()}}),()=>checkDb.delivery.delete({where:{id:tempDeliveryId}}))
  // Hold a real writer transaction before invoking closure, then commit the invalidating fact.
  // No timing-based winner selection: the writer owns the common lock before HTTP starts.
  const heldWriter=async(mutate,restore,key,financial=true)=>{
   let ready,release
   const locked=new Promise(resolve=>{ready=resolve})
   const gate=new Promise(resolve=>{release=resolve})
   const writer=checkDb.$transaction(async tx=>{
    if(financial)await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`
    else await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${project.id} FOR UPDATE`
    await mutate(tx)
    ready()
    await gate
   },{timeout:15000})
   try{
    await Promise.race([locked,writer.then(()=>{throw Error('writer ended before release')})])
    const closing=fetch(new URL(prefix+'/complete',base),{method:'POST',headers:{...auth,'content-type':'application/json'},body:'{}'})
    // Confirm the server is waiting for the actual PostgreSQL lock, rather than relying on sleep.
    let waiting=false
    for(let i=0;i<80;i++){
     const rows=await checkDb.$queryRaw`SELECT pid FROM pg_stat_activity WHERE wait_event_type='Lock' AND pid<>pg_backend_pid() AND (query LIKE '%pg_advisory_xact_lock(19261216,45)%' OR query LIKE '%FOR UPDATE%')`
     if(rows.length){waiting=true;break}
     await new Promise(resolve=>setTimeout(resolve,25))
    }
    release();await writer
    const response=await closing
    assert.ok(waiting,'closure must wait for writer: '+key)
    assert.equal(response.status,409,await response.text())
    assert.equal((await call(prefix+'/closure-readiness')).conditions.find(c=>c.key===key).met,false)
    const after=await snapshot()
    assert.deepEqual({...after,project:{...after.project,contractAmount:before.project.contractAmount}},before)
   }finally{release();await writer.catch(()=>{});await restore()}
  }
  await heldWriter(tx=>tx.invoice.create({data:{id:tempInvoiceId,number:'E05-close-race-'+stamp,projectId:project.id,supplierId:supplier.id,totalAmount:1,status:'received',updatedAt:new Date()}}),()=>checkDb.invoice.delete({where:{id:tempInvoiceId}}),'supplier_invoices_paid')
  await heldWriter(tx=>tx.installation.create({data:{id:tempJobId,projectId:project.id,number:999,status:'planned',updatedAt:new Date()}}),()=>checkDb.installation.delete({where:{id:tempJobId}}),'work_completed')
  await heldWriter(tx=>tx.project.update({where:{id:project.id},data:{contractAmount:Number(before.project.contractAmount)+1}}),()=>checkDb.project.update({where:{id:project.id},data:{contractAmount:before.project.contractAmount}}),'client_paid',false)
  // Failure at the last deal-history write, after project/warranty/history and deal update.
  // Test-only trigger, scoped to this disposable order, removed even on assertion failure.
  await checkDb.$executeRawUnsafe(`CREATE FUNCTION e05_fail_won_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."dealId" = '${deal.id}' THEN RAISE EXCEPTION 'E05_TEST_LATE_FAILURE'; END IF; RETURN NEW; END $$`)
  try{
   await checkDb.$executeRawUnsafe('CREATE TRIGGER e05_fail_won_history BEFORE INSERT ON "DealHistory" FOR EACH ROW EXECUTE FUNCTION e05_fail_won_history()')
   await call(prefix+'/complete',{},500,'POST',managerAuth)
   assert.deepEqual(await snapshot(),before)
  }finally{
   await checkDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e05_fail_won_history ON "DealHistory"')
   await checkDb.$executeRawUnsafe('DROP FUNCTION IF EXISTS e05_fail_won_history()')
  }
  // Existing contractual warranty is deliberately preserved, not recalculated.
  await checkDb.project.update({where:{id:project.id},data:{warrantyStartDate:new Date('2026-01-15T00:00:00Z'),warrantyEndDate:new Date('2028-01-15T00:00:00Z'),warrantyNotes:'E05 existing warranty'}})

 }finally{await checkDb.$disconnect()}
}
const readiness=await call(prefix+'/closure-readiness')
assert.equal(readiness.ready,true,JSON.stringify(readiness))
// Race reopening an already completed stage with the actual closure endpoint.
// If reopen wins, close must reject; if close wins, stage edit must reject.
// Also overlap a legitimate date confirmation with the actual closure.
// A successful confirmation must precede closure; a losing confirmation must not write.
const [closeRace,mailRace]=await Promise.all([
 Promise.all([
  fetch(new URL(prefix+'/complete',base),{method:'POST',headers:{...auth,'content-type':'application/json'},body:'{}'}),
  stageWrite({status:'blocked'})
 ]),
 fetch(new URL(topUrl+'/mail',base),{method:'POST',headers:{...supplyAuth,'content-type':'application/json'},body:JSON.stringify({action:'confirm-date',date:agreedDate})})
])
assert.equal(mailRace.status,409,'mail/closure overlap: '+mailRace.status+' '+await mailRace.text())
assert.deepEqual(closeRace.map(x=>x.status).sort(),[200,409])
const closeRaceBodies=await Promise.all(closeRace.map(x=>x.json()))
let closed
if(closeRace[0].status===200){
 closed=closeRaceBodies[0].data
}else{
 assert.equal((await call(prefix)).ProjectStage.find(s=>s.id===stageProbe.id).status,'blocked')
 await call(stagePath,{status:'completed'},200,'PATCH');
 closed=await call(prefix+'/complete',{})
}
const closedMailRecord=(await supplyCall(prefix+'/productions')).find(row=>row.id===top.id)
assert.equal(closedMailRecord.plannedEndDate.slice(0,10),agreedDate)
assert.ok(Date.parse(closedMailRecord.partnerConfirmedAt)<=Date.parse(closed.project.completedAt),'date confirmation must precede closure')
assert.equal(closedMailRecord.status,'completed','production remains terminal regardless of project race')
const repeatedMail=await Promise.all(Array.from({length:4},()=>supplyCall(topUrl+'/mail',{action:'confirm-date',date:'2099-06-20'},409)))
assert.equal(repeatedMail.length,4)
assert.deepEqual((await supplyCall(prefix+'/productions')).find(row=>row.id===top.id),closedMailRecord)
console.log('E04-06: actual mail/closure overlap and four post-close denials verified.')
assert.equal(closed.project.warrantyStartDate,'2026-01-15T00:00:00.000Z')
assert.equal(closed.project.warrantyEndDate,'2028-01-15T00:00:00.000Z')
assert.equal(closed.project.warrantyNotes,'E05 existing warranty')
const closedStage=(await call(prefix)).ProjectStage.find(s=>s.id===stageProbe.id)
assert.equal(closedStage.status,'completed')
assert.ok(closedStage.completedAt)
await call(stagePath,{status:'blocked'},409,'PATCH',managerAuth)
assert.deepEqual((await call(prefix)).ProjectStage.find(s=>s.id===stageProbe.id),closedStage)
console.log('E05-03: merged date validation, concurrent PATCH, actual closure race and closed stage immutability verified.')

assert.equal(closed.project.status,'completed')
assert(closed.project.warrantyEndDate)
assert.ok(closed.project.completedAt&&closed.project.warrantyStartDate&&closed.project.warrantyNotes)
assert.equal(closed.deal.stageId,stages.find(s=>s.isWonStage).id)
{
 const {PrismaClient}=await import('@prisma/client')
 const db=new PrismaClient()
 try{
  const snapshot=async()=>({
   project:await db.project.findUnique({where:{id:project.id}}),
   closureHistory:await db.projectStatusHistory.findMany({where:{projectId:project.id,toStatus:'completed'}}),
   wonHistory:await db.dealHistory.findMany({where:{dealId:deal.id,toStageId:closed.deal.stageId}})
  })
  const before=await snapshot()
  assert.equal(before.closureHistory.length,1)
  assert.equal(before.wonHistory.length,1)
  await Promise.all([call(prefix+'/complete',{},409,'POST',managerAuth),call(prefix+'/complete',{},409,'POST',auth)])
  await call(prefix+'/complete',{},403,'POST',otherManagerAuth)
  assert.deepEqual(await snapshot(),before)
 }finally{await db.$disconnect()}
}

const summary=await financeCall(prefix+'/finances')
assert.equal(summary.received,100000)
assert.equal(summary.spent,65000)
assert.equal(summary.operations.filter(row=>row.source==='performer_payout').length,1)
assert.equal(summary.result.expense,75000)
assert.equal(summary.result.profit,25000)
assert.equal(summary.result.margin,25)
const analytics=await call('/api/analytics/margin?limit=100')
assert.equal(analytics.projects.find(x=>x.projectId===project.id)?.profit,25000)
const completedMargin=analytics.projects.find(x=>x.projectId===project.id)
const completedCash=await call('/api/finance/summary?projectId='+project.id+'&period=all')
assert.equal(completedMargin.expenseBridge.directLedger,completedCash.totals.expense)
const cents=value=>Math.round(value*100)
assert.equal(cents(completedMargin.expenseBridge.managementExpense),cents(completedMargin.expenseBridge.directLedger)+cents(completedMargin.expenseBridge.linkedOrgLedger)+cents(completedMargin.expenseBridge.operationalAdditions))
assert.equal(cents(completedMargin.expense),Object.values(completedMargin.expenseBreakdown).reduce((sum,value)=>sum+cents(value),0))
assert.equal(completedMargin.expense,75000)
assert.equal(completedMargin.expenseBreakdown.ledger,summary.spent)

const stock = await supplyCall('/api/warehouse', { name: 'Учебный материал · ' + stamp, quantity: 8 }, 201)
const stockRoute = '/api/warehouse/' + stock.id
const reservations = await Promise.all(Array.from({ length: 2 }, (_, index) => fetch(new URL(stockRoute + '/transactions', base), {
 method: 'POST', headers: { ...supplyAuth, 'content-type': 'application/json' },
 body: JSON.stringify({ type: 'reserve', quantity: 5, notes: 'Учебный производственный резерв', idempotencyKey: 'smoke-reserve-' + stamp + '-' + index }),
})))
assert.deepEqual(reservations.map(response => response.status).sort(), [201, 400])
await Promise.all(reservations.map(response => response.json()))
const reservedStock = await supplyCall(stockRoute)
assert.equal(reservedStock.reservedQty, 5)
assert.equal(reservedStock.availableQty, 3)
assert.equal(reservedStock.transactions.filter(transaction => transaction.type === 'reserve').length, 1)
// E02-01: isolated financial reference month, no overlap with pilot project or seeded calendar.
const centCategory=await call('/api/categories',{name:'Контроль копеек '+stamp,type:'expense'},201)
for(const [amount,day] of [[0.1,15],[0.2,16]]){
  await financeCall('/api/transactions',{categoryId:centCategory.id,date:'2098-02-'+day+'T12:00:00Z',type:'expense',amount,status:'confirmed',description:'Эталон копеек'},201)
}
await financeCall('/api/budgets',{categoryId:centCategory.id,projectId:null,amount:0.5,period:'2098-02'},201)
await financeCall('/api/cashflow-payments',{date:'2098-02-20T12:00:00Z',amount:0.4,type:'expense'},201)
const exactPnl=await financeCall('/api/accounting/pnl?period=2098-02')
assert.equal(exactPnl.constantExpenses.find(x=>x.categoryId===centCategory.id).amount,0.3)
assert.equal(exactPnl.summary.netProfit,-0.3)
const exactCashflow=await financeCall('/api/accounting/cashflow?period=2098-02')
assert.deepEqual(exactCashflow.summary.actual,{income:0,expense:0.3,net:-0.3})
assert.equal(exactCashflow.summary.planned.expense,0.4)
const exactPlan=await financeCall('/api/accounting/plan-fact?period=2098-02')
assert.equal(exactPlan.summary.totalPlanned,0.5)
assert.equal(exactPlan.summary.totalActual,0.3)
assert.equal(exactPlan.summary.totalVariance,0.2)
for(const path of ['/api/accounting/pnl','/api/accounting/cashflow','/api/accounting/plan-fact','/api/analytics/margin']){
  await financeCall(path+'?period=2098-13',undefined,400,'GET')
}
console.log('E02-01: real financial reports reconcile exact kopecks and reject invalid periods.')
// E02-02: isolated 2097 fixture and separate project; original completed order remains unchanged for restore assertions.
const overlapDeal=await call('/api/deals',{title:'Эталон бюджетов 2097 '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
const overlapProject=await call('/api/projects',{dealId:overlapDeal.id,name:'Эталон бюджетов 2097 '+stamp},201,'POST',managerAuth)
assert.notEqual(overlapProject.id,project.id)
const overlapCat=await call('/api/categories',{name:'Пересечение планов '+stamp,type:'expense'},201)
const overlapIncome=await call('/api/categories',{name:'План доходов '+stamp,type:'income'},201)
const noPlanCat=await call('/api/categories',{name:'Без плана '+stamp,type:'expense'},201)
const overlapIds={}
for(const [period,amount] of [['2097',120.05],['2097-Q1',60.01],['2097-02',30.03]]){
  const row=await financeCall('/api/budgets',{categoryId:overlapCat.id,projectId:overlapProject.id,period,amount},201)
  overlapIds[period]=row.id
  await financeCall('/api/budgets',{categoryId:overlapCat.id,projectId:null,period,amount},201)
}
await financeCall('/api/budgets',{categoryId:overlapIncome.id,projectId:overlapProject.id,period:'2097',amount:1000},201)
for(const [month,amount] of [['01',0.1],['02',0.2],['03',0.3],['04',0.4]]){
  for(const projectId of [overlapProject.id,null])await financeCall('/api/transactions',{projectId,categoryId:overlapCat.id,date:'2097-'+month+'-15T12:00:00Z',type:'expense',amount,status:'confirmed',description:'Эталон пересечения'},201)
}
await financeCall('/api/transactions',{projectId:overlapProject.id,categoryId:noPlanCat.id,date:'2097-02-15T12:00:00Z',type:'expense',amount:0.5,status:'confirmed'},201)
for(const [period,planned,actual] of [['2097-02',30.03,0.2],['2097-Q1',70.04,0.6],['2097',160.06,1]]){
  const org=await financeCall('/api/accounting/plan-fact?scope=org&period='+period)
  const proj=await financeCall('/api/accounting/plan-fact?scope=project&projectId='+overlapProject.id+'&period='+period)
  assert.equal(org.summary.totalPlanned,planned);assert.equal(org.summary.totalActual,actual)
  assert.equal(proj.summary.totalPlanned,planned);assert.equal(proj.summary.totalActual,Math.round((actual+0.5)*100)/100)
  const margin=await financeCall('/api/analytics/margin?period='+period+'&limit=100')
  const projectMargin=margin.projects.find(x=>x.projectId===overlapProject.id)
  assert.equal(projectMargin.budgeted,planned);assert.equal(projectMargin.expense,proj.summary.totalActual)
  assert.deepEqual(projectMargin.expenseBridge,{directLedger:proj.summary.totalActual,linkedOrgLedger:0,operationalAdditions:0,managementExpense:proj.summary.totalActual})
  assert.equal(margin.expenseBasis,'management_project_cost')
  const fin=await financeCall('/api/finance/summary?projectId='+overlapProject.id+'&period='+period)
  assert.equal(fin.budgets.totalBudgeted,planned);assert.equal(fin.totals.expense,proj.summary.totalActual)
  assert.equal(fin.expenseBasis,'confirmed_transactions_direct_scope')
}
const widgetResponse=await fetch(new URL('/api/budgets?projectId='+overlapProject.id,base),{headers:accountantAuth})
assert.equal(widgetResponse.status,200)
const widget=(await widgetResponse.json()).effectivePlan
assert.deepEqual(widget.years,[{year:'2097',income:1000,expense:160.06}])
assert.equal(widget.overriddenMonthShares,4)
assert.equal(widget.rows.find(x=>x.budgetId===overlapIds['2097']).effectiveAmount,90.02)
assert.deepEqual(widget.rows.find(x=>x.budgetId===overlapIds['2097']).overriddenMonths,['2097-01','2097-02','2097-03'])
const comparisonResponse=await fetch(new URL('/api/analytics/budget-vs-actual?projectId='+overlapProject.id+'&period=2097',base),{headers:accountantAuth})
assert.equal(comparisonResponse.status,200)
const comparison=await comparisonResponse.json()
const expenseRows=comparison.data.filter(x=>x.categoryId===overlapCat.id)
assert.deepEqual(expenseRows.map(x=>[x.period,x.budgeted,x.actual]).sort((a,b)=>a[0].localeCompare(b[0])),[['2097',90.02,0.4],['2097-02',30.03,0.2],['2097-Q1',40.01,0.4]])
assert.deepEqual(comparison.summary.byType.find(x=>x.type==='expense'),{type:'expense',planned:160.06,allocatedActual:1,unallocatedActual:0.5,totalActual:1.5,variance:158.56})
assert.equal(comparison.summary.unallocatedActual,0.5)
assert.equal((await financeCall('/api/budgets/'+overlapIds['2097'])).amount,120.05)
const unlimited=await financeCall('/api/finance/summary?projectId='+overlapProject.id+'&period=all')
assert.equal(unlimited.budgets.totalBudgeted,null);assert.equal(unlimited.budgets.budgetHealth,null)
assert.equal((await financeCall('/api/analytics/margin?period=all&limit=100')).projects.find(x=>x.projectId===overlapProject.id).budgetUsage,null)
for(const path of ['/api/accounting/plan-fact?scope=org','/api/analytics/budget-vs-actual?projectId='+overlapProject.id,'/api/analytics/margin?limit=100','/api/finance/summary?projectId='+overlapProject.id])await financeCall(path+'&period=2097-13',undefined,400,'GET')
await call('/api/accounting/plan-fact?scope=project&projectId='+overlapProject.id+'&period=2097',undefined,403,'GET',managerAuth)
await call('/api/analytics/budget-vs-actual?projectId='+overlapProject.id+'&period=2097',undefined,403,'GET',otherManagerAuth)
console.log('E02-02: 2097 annual/quarter/month override, exact plan/fact, separate scope, no duplicate actual and unbounded comparison disabled.')
// E02-03: real PostgreSQL, separate 2096 fixture; keep the restored completed order untouched.
const debtDbUrl=new URL(process.env.DATABASE_URL??'postgresql://invalid/invalid')
assert.ok(process.env.CRM_PILOT_TEST==='1' && ['127.0.0.1','localhost'].includes(debtDbUrl.hostname) && debtDbUrl.pathname==='/crm_smoke' && base.port==='3026','E02 fixture requires the dedicated disposable crm_smoke database/port')
const {PrismaClient}=await import('@prisma/client')
const debtDb=new PrismaClient()
try {
 const debtOwner=otherManager, debtOwnerAuth=otherManagerAuth
 const ownerBaseline=await call('/api/finance/debts',undefined,200,'GET',debtOwnerAuth)
 assert.equal(ownerBaseline.totals.receivableTotal,0);assert.equal(ownerBaseline.totals.payableTotal,0)
 assert.deepEqual(await call('/api/finance/designer-debt?designerId='+debtOwner.id,undefined,200,'GET',debtOwnerAuth),{designerId:debtOwner.id,totalDebt:0,pendingCount:0})
 const debtClient=await call('/api/contacts',{type:'person',firstName:'Анна',phone:'+78'+stamp.slice(-9)},201,'POST',debtOwnerAuth)
 const debtDeal=await call('/api/deals',{title:'Эталон долгов 2096 '+stamp,contactId:debtClient.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:10.01},201,'POST',debtOwnerAuth)
 const {project:debtProject}=await call('/api/deals/'+debtDeal.id+'/convert-to-project',{},201,'POST',debtOwnerAuth)
 const dp=debtProject.id
 assert.notEqual(dp,project.id);assert.notEqual(dp,overlapProject.id)
 const ep='/api/projects/'+dp, dpPeriod='2096-02', dpDate='2096-02-15T12:00:00Z', dpAt=new Date(dpDate)
 const debtExpense=await call('/api/categories',{name:'Эталон расходов 2096 '+stamp,type:'expense'},201)
 const debtIncome=await call('/api/categories',{name:'Эталон поступлений 2096 '+stamp,type:'income'},201)
 const pendingBonus=await financeCall(ep+'/designer-bonus',{amount:0.7},200,'PUT')
 assert.equal(pendingBonus.status,'pending');assert.equal(pendingBonus.designerId,debtOwner.id)
 // Normal authenticated writes: confirmed receipts, unrelated expenses, pending/deleted rows, budgets, cash plan.
 for(const amount of [0.1,0.2,5])await financeCall('/api/transactions',{projectId:dp,categoryId:debtIncome.id,date:dpDate,type:'income',amount,status:'confirmed'},201)
 await financeCall('/api/transactions',{projectId:dp,categoryId:debtIncome.id,date:dpDate,type:'income',amount:9.99,status:'pending'},201)
 await financeCall('/api/transactions',{projectId:dp,categoryId:debtExpense.id,date:dpDate,type:'expense',amount:0.05,status:'confirmed'},201)
 await financeCall('/api/transactions',{projectId:null,categoryId:debtExpense.id,date:dpDate,type:'expense',amount:0.15,status:'confirmed'},201)
 const removed=await financeCall('/api/transactions',{projectId:dp,categoryId:debtExpense.id,date:dpDate,type:'expense',amount:0.91,status:'confirmed'},201)
 await financeCall('/api/transactions/'+removed.id,{reason:'Эталон исключения удалённой проводки'},200,'DELETE')
 await financeCall('/api/budgets',{projectId:dp,categoryId:debtExpense.id,period:dpPeriod,amount:2},201)
 await financeCall('/api/budgets',{projectId:null,categoryId:debtExpense.id,period:dpPeriod,amount:0.2},201)
 await financeCall('/api/cashflow-payments',{projectId:dp,date:dpDate,type:'expense',amount:0.9},201)
 await financeCall('/api/cashflow-payments',{date:dpDate,type:'expense',amount:0.2},201)
 // Seed deterministic historical dates and linked evidence only on the guarded test DB.
 // The earlier cumulative pilot separately exercises the live approval/pay/warehouse/delivery/install/bonus write paths.
 const partialId=crypto.randomUUID(), settledId=crypto.randomUUID(), cancelledId=crypto.randomUUID()
 const deliveryId=crypto.randomUUID(), extraDeliveryId=crypto.randomUUID(), installId=crypto.randomUUID()
 const bomId=crypto.randomUUID(), bomItemId=crypto.randomUUID(), coveredStock=crypto.randomUUID(), extraStock=crypto.randomUUID()
 await debtDb.$transaction(async tx=>{
   await tx.invoice.createMany({data:[
     {id:partialId,number:'E02-03-partial-'+stamp,projectId:dp,supplierId:supplier.id,totalAmount:2.01,status:'approved',dueDate:dpAt,receivedAt:dpAt,updatedAt:dpAt},
     {id:settledId,number:'E02-03-settled-'+stamp,projectId:dp,supplierId:supplier.id,totalAmount:0.4,status:'approved',paidAt:dpAt,receivedAt:dpAt,updatedAt:dpAt},
     {id:cancelledId,number:'E02-03-cancelled-'+stamp,projectId:dp,supplierId:supplier.id,totalAmount:0.9,status:'cancelled',receivedAt:dpAt,updatedAt:dpAt},
   ]})
   await tx.transaction.createMany({data:[
     ...[[partialId,0.1],[partialId,0.2],[settledId,0.4]].map(([invoiceId,amount])=>({id:crypto.randomUUID(),projectId:dp,invoiceId,counterpartyId:supplier.id,categoryId:debtExpense.id,createdBy:accountantUser.id,date:dpAt,amount,type:'expense',source:'invoice_payment',status:'confirmed',updatedAt:dpAt})),
     {id:crypto.randomUUID(),projectId:dp,categoryId:debtExpense.id,createdBy:accountantUser.id,date:dpAt,amount:0.5,type:'expense',source:'delivery_cost',externalId:deliveryId,status:'confirmed',updatedAt:dpAt},
   ]})
   await tx.delivery.createMany({data:[
     {id:deliveryId,projectId:dp,supplierId:supplier.id,cost:0.5,status:'delivered',actualDate:dpAt,updatedAt:dpAt},
     {id:extraDeliveryId,projectId:dp,supplierId:supplier.id,cost:0.2,status:'delivered',actualDate:dpAt,updatedAt:dpAt},
   ]})
   await tx.installation.create({data:{id:installId,projectId:dp,number:1,cost:0.6,status:'completed',actualStartDate:dpAt,actualEndDate:dpAt,updatedAt:dpAt}})
   await tx.bOM.create({data:{id:bomId,projectId:dp,status:'draft',updatedAt:dpAt}})
   await tx.bOMItem.create({data:{id:bomItemId,bomId,rowNumber:1,name:'Покрытая счётом деталь',quantity:1,price:0.4,updatedAt:dpAt}})
   await tx.invoiceItem.create({data:{id:crypto.randomUUID(),invoiceId:settledId,bomItemId,name:'Покрытая счётом деталь',quantity:1,price:0.4,totalPrice:0.4,isMatch:true}})
   await tx.warehouseItem.createMany({data:[
     {id:coveredStock,name:'Эталон: покрытый счётом склад',quantity:0,availableQty:0,updatedAt:dpAt},
     {id:extraStock,name:'Эталон: отдельный склад',quantity:0,availableQty:0,updatedAt:dpAt},
   ]})
   await tx.warehouseTransaction.createMany({data:[
     {id:crypto.randomUUID(),warehouseItemId:coveredStock,type:'in',quantity:1,unitCost:0.4,createdAt:new Date('2096-02-14T12:00:00Z')},
     {id:crypto.randomUUID(),warehouseItemId:coveredStock,projectId:dp,bomItemId,type:'out',quantity:1,unitCost:0.4,createdAt:dpAt},
     {id:crypto.randomUUID(),warehouseItemId:extraStock,type:'in',quantity:1,unitCost:0.8,createdAt:new Date('2096-02-14T12:00:00Z')},
     {id:crypto.randomUUID(),warehouseItemId:extraStock,projectId:dp,type:'out',quantity:1,unitCost:0.8,createdAt:dpAt},
   ]})
 })
 // E01 allows deletion of an empty draft, but never a project with financial links.
 const archivedId=crypto.randomUUID()
 await debtDb.project.create({data:{id:archivedId,externalNumber:'E02-03-archive-'+stamp,name:'Архивный эталон',contractAmount:0.99,managerId:debtOwner.id,deletedAt:new Date(),updatedAt:new Date()}})
 const debtRead=()=>financeCall('/api/finance/debts')
 const dpMargin=async()=>(await financeCall('/api/analytics/margin?period='+dpPeriod+'&limit=100')).projects.find(x=>x.projectId===dp)
 const balance=await debtRead()
 assert.equal(balance.receivables.find(x=>x.projectId===dp).amount,4.71)
 assert.ok(!balance.receivables.some(x=>x.projectId===archivedId))
 await financeCall('/api/projects/'+archivedId+'/finances',undefined,404,'GET')
 assert.equal(balance.payables.find(x=>x.refId===partialId).amount,1.71)
 assert.ok(!balance.payables.some(x=>x.refId===pendingBonus.id),'Незаработанный бонус не является обязательством')
 assert.ok(!balance.payables.some(x=>[settledId,cancelledId].includes(x.refId)))
 assert.ok(!balance.invoicePaymentMismatches.some(x=>[partialId,settledId,cancelledId].includes(x.refId)))
 const ownDebt=await call('/api/finance/debts',undefined,200,'GET',debtOwnerAuth)
 assert.equal(ownDebt.totals.receivableTotal,4.71);assert.equal(ownDebt.totals.payableTotal,1.71)
 assert.ok(ownDebt.payables.every(x=>x.type==='supplier'))
 const foreignDebt=await call('/api/finance/debts',undefined,200,'GET',managerAuth)
 assert.ok(!foreignDebt.receivables.some(x=>x.projectId===dp));assert.ok(!foreignDebt.payables.some(x=>x.refId===partialId))
 const supplyDebt=await supplyCall('/api/finance/debts')
 assert.ok(!supplyDebt.payables.some(x=>x.type==='designer'))
 const ownDesigner=await call('/api/finance/designer-debt?designerId='+debtOwner.id,undefined,200,'GET',debtOwnerAuth)
 assert.deepEqual(ownDesigner,{designerId:debtOwner.id,totalDebt:0,pendingCount:0})
 assert.ok(!(await financeCall('/api/finance/designer-debt')).some(x=>x.designerId===debtOwner.id&&x.totalDebt>0))
 await call('/api/finance/designer-debt',undefined,403,'GET',debtOwnerAuth)
 await call('/api/finance/designer-debt?designerId='+debtOwner.id,undefined,403,'GET',managerAuth)
 await supplyCall('/api/finance/designer-debt?designerId='+debtOwner.id,undefined,403,'GET')
 const order=await financeCall(ep+'/finances')
 assert.equal(order.contractAmount,10.01);assert.equal(order.received,5.3);assert.equal(order.spent,1.25)
 assert.equal(order.receivable,4.71);assert.equal(order.payable,1.71);assert.equal(order.overpayment,0);assert.equal(order.cashResult,4.05)
 assert.deepEqual(order.bills.map(x=>[x.id,x.outstanding]),[[partialId,1.71]])
 assert.equal(order.result.expense,2.85);assert.equal(order.result.profit,2.45);assert.equal(order.result.margin,46)
 assert.deepEqual(order.result.expenseBreakdown,{ledger:1.25,invoiceFallback:0,delivery:0.2,installation:0.6,designerBonus:0,warehouseMaterials:0.8})
 assert.deepEqual(order.result.warehouseIssues.map(x=>[x.warehouseItemId,x.amount]),[[extraStock,0.8]])
 const beforeBonus=await dpMargin()
 assert.equal(beforeBonus.profit,order.result.profit);assert.equal(beforeBonus.margin,order.result.margin)
 assert.deepEqual(beforeBonus.expenseBridge,{directLedger:1.25,linkedOrgLedger:0,operationalAdditions:1.6,managementExpense:2.85})
 const reconcileLedger=async()=>{
   const p=await financeCall('/api/accounting/pnl?period='+dpPeriod)
   assert.deepEqual(p.summary,{totalIncome:5.3,totalConstantExpenses:0.15,totalProjectExpenses:1.25,totalExpenses:1.4,netProfit:3.9,marginPct:74})
   const c=await financeCall('/api/accounting/cashflow?period='+dpPeriod)
   assert.deepEqual(c.summary.actual,{income:5.3,expense:1.4,net:3.9})
   assert.deepEqual(c.summary.planned,{income:0,expense:1.1,net:-1.1})
   const pf=await financeCall('/api/accounting/plan-fact?scope=project&projectId='+dp+'&period='+dpPeriod)
   assert.equal(pf.summary.totalPlanned,2);assert.equal(pf.summary.totalActual,1.25);assert.equal(pf.summary.totalVariance,0.75)
   const org=await financeCall('/api/accounting/plan-fact?scope=org&period='+dpPeriod)
   assert.equal(org.summary.totalPlanned,0.2);assert.equal(org.summary.totalActual,0.15);assert.equal(org.summary.totalVariance,0.05)
   const fin=await financeCall('/api/finance/summary?projectId='+dp+'&period='+dpPeriod)
   assert.deepEqual(fin.totals,{income:5.3,expense:1.25,balance:4.05});assert.equal(fin.budgets.totalBudgeted,2)
   assert.equal(fin.expenseBasis,'confirmed_transactions_direct_scope')
 }
 await reconcileLedger()
 // Second state of the same synthetic bonus, with a controlled date in the same period.
 // Preserve the existing policy: declared paid bonus without transaction is an operational cost, not a ledger payment.
 await debtDb.designerBonus.update({where:{id:pendingBonus.id},data:{status:'paid',paidAt:dpAt,updatedAt:dpAt}})
 const paidBonusDebt=await call('/api/finance/designer-debt?designerId='+debtOwner.id,undefined,200,'GET',debtOwnerAuth)
 assert.deepEqual(paidBonusDebt,{designerId:debtOwner.id,totalDebt:0,pendingCount:0})
 assert.ok(!(await debtRead()).payables.some(x=>x.refId===pendingBonus.id))
 const afterBonus=await dpMargin()
 assert.equal(afterBonus.expense,3.55);assert.equal(afterBonus.profit,1.75);assert.equal(afterBonus.margin,33)
 assert.deepEqual(afterBonus.expenseBridge,{directLedger:1.25,linkedOrgLedger:0,operationalAdditions:2.3,managementExpense:3.55})
 const paidOrder=await financeCall(ep+'/finances')
 assert.equal(paidOrder.result.profit,1.75);assert.equal(paidOrder.result.expenseBreakdown.designerBonus,0.7)
 await reconcileLedger()
 // Lifetime balance, not a historical snapshot: additional March receipts must not affect February reports.
 for(const [amount,remaining,over] of [[4.7,0.01,0],[0.02,0,0.01]]){
   await financeCall('/api/transactions',{projectId:dp,categoryId:debtIncome.id,date:'2096-03-15T12:00:00Z',type:'income',amount,status:'confirmed'},201)
   const d=await call('/api/finance/debts',undefined,200,'GET',debtOwnerAuth)
   assert.equal(d.totals.receivableTotal,remaining);assert.equal(d.totals.overpaymentTotal,over)
   assert.equal(d.totals.payableTotal,1.71)
   const o=await financeCall(ep+'/finances')
   assert.equal(o.receivable,remaining);assert.equal(o.overpayment,over)
 }
 assert.equal((await dpMargin()).profit,1.75)
 await reconcileLedger()
 await call(ep,undefined,409,'DELETE')
 console.log('E02-03: isolated 2096 ledger 5.30/1.25, org 0.15, receivable 4.71, supplier 1.71, pending bonus 0.70, management profit 2.45 -> 1.75, P&L/DDS/plan-fact exact, residual 0.01 and advance 0.01, RBAC verified.')
 // E02-04: same guarded disposable database, different isolated period, after all E02-03 assertions.
 const bankDate=new Date('2095-02-15T12:00:00Z'), bankAccount='40702810000000000954', bankSupplierId=crypto.randomUUID(), ambiguousSupplierId=crypto.randomUUID()
 const bankInvoiceId=crypto.randomUUID(), ambiguousA=crypto.randomUUID(), ambiguousB=crypto.randomUUID(), bankInn='7723456781', ambiguousInn='7723456782'
 await debtDb.$transaction(async tx=>{
   await tx.counterparty.createMany({data:[
     {id:bankSupplierId,name:'E02-04 поставщик',type:'supplier',inn:bankInn,updatedAt:bankDate},
     {id:ambiguousSupplierId,name:'E02-04 неоднозначный поставщик',type:'supplier',inn:ambiguousInn,updatedAt:bankDate},
   ]})
   await tx.invoice.createMany({data:[
     {id:bankInvoiceId,number:'E02-04-exact-'+stamp,projectId:dp,supplierId:bankSupplierId,totalAmount:0.61,status:'approved',receivedAt:bankDate,updatedAt:bankDate},
     {id:ambiguousA,number:'E02-04-a-'+stamp,projectId:dp,supplierId:ambiguousSupplierId,totalAmount:0.31,status:'approved',receivedAt:bankDate,updatedAt:bankDate},
     {id:ambiguousB,number:'E02-04-b-'+stamp,projectId:dp,supplierId:ambiguousSupplierId,totalAmount:0.31,status:'approved',receivedAt:bankDate,updatedAt:bankDate},
   ]})
 })
 const bankPlan=await financeCall('/api/cashflow-payments',{invoiceId:bankInvoiceId,type:'expense',amount:0.61,date:bankDate.toISOString()},201)
 const bankHeader=['1CClientBankExchange','Кодировка=UTF-8','СекцияРасчСчет','РасчСчет='+bankAccount,'ДатаКонца=15.02.2095','КонецРасчСчет']
 const bankDoc=(number,amount,inn,incoming=false)=>['СекцияДокумент=Платежное поручение','Номер='+number,'Дата=15.02.2095','Сумма='+amount,
    'ПлательщикСчет='+(incoming?'40702810000000000956':bankAccount),'ПолучательСчет='+(incoming?bankAccount:'40702810000000000955'),
    (incoming?'ПлательщикИНН=':'ПолучательИНН=')+inn,'НазначениеПлатежа=Эталон '+number,'КонецДокумента']
 const bankFile=docs=>[...bankHeader,...docs.flat(),'КонецФайла'].join('\r\n')
 const bankUpload=(contents,name='e02-04.txt',status=201)=>{
   const form=new FormData();form.set('file',new Blob([contents],{type:'text/plain'}),name)
   return financeCall('/api/finance/statements/import',form,status)
 }
 const bankConfirm=(row,target,status=201)=>financeCall('/api/finance/bank-transactions/'+row.id+'/confirm',target,status)
 const bankMatch=st=>financeCall('/api/finance/statements/'+st.id+'/match',{})
 const bankDetail=st=>financeCall('/api/finance/statements/'+st.id)
 const countMatch=(row,method)=>debtDb.transactionMatchingAudit.count({where:{bankTransactionId:row.id,...(method?{method}:{})}})
 const countRealize=()=>debtDb.auditLog.count({where:{entityType:'cashflow_payment',entityId:bankPlan.id,action:'realize'}})
 const partialDocs=[bankDoc(stamp+'a','0.10',bankInn),bankDoc(stamp+'b','0.20',bankInn)]
 const firstFile=bankFile(partialDocs)
 const parallelImports=await Promise.all([bankUpload(firstFile),bankUpload(bankFile([...partialDocs].reverse()),'reordered.txt')])
 assert.equal(parallelImports[0].id,parallelImports[1].id)
 const firstBank=parallelImports[0]
 assert.equal(firstBank.totalExpense,0.3);assert.equal(firstBank.BankTransaction.length,2)
 assert.equal((await bankUpload(firstFile,'renamed.txt')).id,firstBank.id)
 await bankUpload(bankFile([partialDocs[0],bankDoc(stamp+'new','0.05',bankInn)]),'overlap.txt',409)
 await bankUpload(bankFile([bankDoc(stamp+'a','0.11',bankInn)]),'changed-evidence.txt',409)
 await bankUpload(bankFile([bankDoc(stamp+'repeat','0.01',bankInn),bankDoc(stamp+'repeat','0.01',bankInn)]),'duplicates.txt',409)
 await bankUpload(bankFile([bankDoc(stamp+'bad','0.001',bankInn)]),'invalid.txt',400)
 const rowA=firstBank.BankTransaction.find(x=>x.externalId===stamp+'a'),rowB=firstBank.BankTransaction.find(x=>x.externalId===stamp+'b')
 const autoBefore=await Promise.all([bankMatch(firstBank),bankMatch(firstBank)])
 assert.deepEqual(autoBefore[0],autoBefore[1]);assert.equal(autoBefore[0].matched,0)
 assert.equal(autoBefore[0].results.find(x=>x.bankTransactionId===rowA.id).method,'partial_manual')
 assert.equal(await countMatch(rowA),1);assert.equal(await countMatch(rowB),1)
 assert.equal(await debtDb.unresolvedTransaction.count({where:{bankTransactionId:{in:[rowA.id,rowB.id]},status:'open'}}),2)
 const confirmRace=await Promise.all([1,2].map(()=>fetch(new URL('/api/finance/bank-transactions/'+rowA.id+'/confirm',base),{method:'POST',headers:{...accountantAuth,'content-type':'application/json'},body:JSON.stringify({invoiceId:bankInvoiceId})})))
 assert.deepEqual(confirmRace.map(x=>x.status).sort(),[200,201])
 const raceData=await Promise.all(confirmRace.map(x=>x.json()))
 assert.equal(raceData[0].data.transactionId,raceData[1].data.transactionId)
 assert.equal(await countMatch(rowA,'operator_confirmation'),1)
 assert.equal(await countRealize(),1)
 assert.equal(Number((await debtDb.cashFlowPayment.findUnique({where:{id:bankPlan.id}})).amount),0.51)
 await bankConfirm(rowB,{invoiceId:bankInvoiceId})
 assert.equal(await countRealize(),2)
 assert.equal(Number((await debtDb.cashFlowPayment.findUnique({where:{id:bankPlan.id}})).amount),0.31)
 const exactDoc=bankDoc(stamp+'exact','0.31',bankInn)
 const exactSt=await bankUpload(bankFile([exactDoc,bankDoc(stamp+'over','0.32',bankInn),bankDoc(stamp+'amb','0.31',ambiguousInn),bankDoc(stamp+'income','3.04','7723456783',true)]))
 assert.equal(exactSt.totalExpense,0.94);assert.equal(exactSt.totalIncome,3.04)
 const exactRow=exactSt.BankTransaction.find(x=>x.externalId===stamp+'exact'),overRow=exactSt.BankTransaction.find(x=>x.externalId===stamp+'over'),ambRow=exactSt.BankTransaction.find(x=>x.externalId===stamp+'amb'),inRow=exactSt.BankTransaction.find(x=>x.direction==='incoming')
 const proposals=await bankMatch(exactSt)
 assert.equal(proposals.matched,1)
 assert.deepEqual(proposals.results.find(x=>x.bankTransactionId===exactRow.id).candidateInvoiceIds,[bankInvoiceId])
 assert.equal(proposals.results.find(x=>x.bankTransactionId===exactRow.id).confidence,1)
 const ambiguous=proposals.results.find(x=>x.bankTransactionId===ambRow.id)
 assert.equal(ambiguous.method,'ambiguous');assert.equal(ambiguous.invoiceId,null);assert.equal(ambiguous.confidence,0)
 assert.deepEqual(ambiguous.candidateInvoiceIds,[ambiguousA,ambiguousB].sort())
 assert.equal(proposals.results.find(x=>x.bankTransactionId===overRow.id).invoiceId,null)
 assert.deepEqual(await bankMatch(exactSt),proposals)
 assert.equal(await countMatch(exactRow),1);assert.equal(await countMatch(ambRow),1)
 const overRejected=await bankConfirm(overRow,{invoiceId:bankInvoiceId},409)
 assert.match(overRejected.message,/превышает остаток/)
 assert.equal(await countRealize(),2);assert.equal(await countMatch(overRow,'operator_confirmation'),0)
 assert.equal(Number((await debtDb.bankTransaction.findUnique({where:{id:overRow.id}})).amount),0.32)
 const exactResult=await bankConfirm(exactRow,{invoiceId:bankInvoiceId})
 assert.equal((await bankConfirm(exactRow,{invoiceId:bankInvoiceId},200)).transactionId,exactResult.transactionId)
 await bankConfirm(exactRow,{invoiceId:ambiguousA},409)
 assert.equal(await countMatch(exactRow,'operator_confirmation'),1);assert.equal(await countRealize(),3)
 const bankSettled=await debtDb.cashFlowPayment.findUnique({where:{id:bankPlan.id}})
 assert.equal(bankSettled.status,'paid');assert.equal(Number(bankSettled.amount),0.61)
 assert.equal(await debtDb.transaction.count({where:{invoiceId:bankInvoiceId,status:'confirmed'}}),3)
 assert.equal(Number((await debtDb.transaction.aggregate({where:{invoiceId:bankInvoiceId,status:'confirmed'},_sum:{amount:true}}))._sum.amount),0.61)
 assert.ok(!(await debtRead()).payables.some(x=>x.refId===bankInvoiceId))
 const finalStage=(await financeCall(ep+'/payments')).find(x=>x.paymentType==='final')
 const preStage=(await financeCall(ep+'/payments')).find(x=>x.paymentType==='prepayment')
 assert.equal(finalStage.plannedAmount,3);assert.equal(finalStage.receivedAmount,0)
 const inRace=await Promise.all([1,2].map(()=>fetch(new URL('/api/finance/bank-transactions/'+inRow.id+'/confirm',base),{method:'POST',headers:{...accountantAuth,'content-type':'application/json'},body:JSON.stringify({projectPaymentId:finalStage.id})})))
 assert.deepEqual(inRace.map(x=>x.status).sort(),[200,201])
 const inResults=await Promise.all(inRace.map(x=>x.json()))
 assert.equal(inResults[0].data.transactionId,inResults[1].data.transactionId)
 assert.equal(inResults[0].data.stageOverpayment,0.04);assert.equal(inResults[1].data.stageOverpayment,0.04)
 const afterStages=await financeCall(ep+'/payments')
 assert.equal(afterStages.find(x=>x.id===finalStage.id).receivedAmount,3)
 assert.equal(afterStages.find(x=>x.id===preStage.id).receivedAmount,preStage.receivedAmount)
 assert.equal(await countMatch(inRow,'operator_confirmation'),1)
 assert.equal(Number((await debtDb.transaction.findUnique({where:{id:inResults[0].data.transactionId}})).amount),3.04)
 const bankReceipt=await debtDb.financeCashDocument.findUniqueOrThrow({where:{transactionId:inResults[0].data.transactionId}})
 assert.equal(bankReceipt.kind,'CLIENT_RECEIPT')
 assert.equal(bankReceipt.amountKopecks,304n)
 const bankCredit=await debtDb.financeCredit.findFirstOrThrow({where:{sourceCashDocumentId:bankReceipt.id}})
 assert.equal(bankCredit.remainingKopecks,4n)
 await bankConfirm(inRow,{projectPaymentId:preStage.id},409)
 await call('/api/finance/bank-transactions/'+ambRow.id+'/confirm',{invoiceId:ambiguousA},403,'POST',debtOwnerAuth)
 await supplyCall('/api/finance/statements/'+exactSt.id+'/match',{},403)
 const detail=await bankDetail(exactSt)
 assert.equal(detail.BankTransaction.find(x=>x.id===overRow.id).matchingStatus,'unmatched')
 assert.equal(detail.BankTransaction.find(x=>x.id===ambRow.id).matchingStatus,'unmatched')
 assert.equal(detail.BankTransaction.find(x=>x.id===exactRow.id).matchingStatus,'matched')
 // Weak exact rows in distinct byte files must not be silently deduplicated.
 const weak='15.02.2095;Без номера;Эталон слабого ключа;-0.07'
 const weakSt=await bankUpload(weak)
 assert.equal(weakSt.totalExpense,0.07)
 assert.equal((await bankUpload(weak,'weak-renamed.txt')).id,weakSt.id)
 await bankUpload(weak+'\r\n','weak-reformatted.txt',409)
 console.log('E02-04: exact bank totals, reordered/parallel import, duplicate/weak overlap rejection, residual 0.31, ambiguous match, concurrent/replayed confirmation, 3 cashflow realizations, outgoing 0.32 held, stage excess 0.04, RBAC verified.')
 // E02-05: financial period guards, after all prior package assertions.
 const periodRoot='/api/accounting/periods'
 const closePeriod=(period,note='Проверка E02-05',status=201)=>financeCall(periodRoot+'/close',{period,note},status)
 const reopenPeriod=(row,reason='Контрольное переоткрытие E02-05',status=200)=>financeCall(periodRoot+'/'+row.id+'/reopen',{reason},status)
 const periodError=(result,period)=>assert.match(result.message,new RegExp('период '+period+' закрыт','i'))
 const draftTx=(date,amount=0.11,status='confirmed')=>({projectId:dp,categoryId:debtIncome.id,date,type:'income',amount,status,description:'Эталон E02-05'})
 const createTx=(date,amount=0.11,status=201)=>financeCall('/api/transactions',draftTx(date,amount),status)
 const lockedDate='2094-02-15T12:00:00Z',openDate='2094-04-15T12:00:00Z'
 const oldTx=await createTx(lockedDate),outsideTx=await createTx(openDate)
 const pendingTx=await financeCall('/api/transactions',draftTx(lockedDate,0.12,'pending'),201)
 const editTx=(id,changes,status=409)=>financeCall('/api/transactions/'+id,{...changes,reason:'Контроль неизменности'},status,'PATCH')
 const delTx=(id,status=409)=>financeCall('/api/transactions/'+id,{reason:'Контроль неизменности'},status,'DELETE')
 const pnlBefore=(await financeCall('/api/accounting/pnl?period=2094-02')).summary
 const ddsBefore=(await financeCall('/api/accounting/cashflow?period=2094-02')).summary.actual
 const marginBefore=(await financeCall('/api/analytics/margin?period=2094-02&limit=100')).projects.find(x=>x.projectId===dp)
 for(const headers of [managerAuth,supplyAuth,debtOwnerAuth]){
   await call(periodRoot,undefined,403,'GET',headers)
   await call(periodRoot+'/close',{period:'2094-02'},403,'POST',headers)
 }
 for(const invalid of ['all','3m','2094-13','2094-Q5','2094-2','2094-00'])await closePeriod(invalid,'invalid',400)
 const month=await closePeriod('2094-02')
 assert.equal(month.isClosed,true);assert.equal(month.isReopened,false);assert.equal(month.closedBy,accountantUser.id)
 assert.equal((await closePeriod('2094-02','Повтор',200)).id,month.id)
 assert.equal(await debtDb.auditLog.count({where:{entityType:'period_close',entityId:month.id,action:'close'}}),1)
 await call(periodRoot+'/'+month.id+'/reopen',{reason:'обход'},403,'POST',managerAuth)
 await call(periodRoot+'/'+month.id+'/reopen',{reason:'обход'},403,'POST',supplyAuth)
 await reopenPeriod(month,'   ',400)
 periodError(await createTx(lockedDate,0.13,409),'2094-02')
 periodError(await editTx(oldTx.id,{amount:0.21}),'2094-02')
 periodError(await editTx(oldTx.id,{date:openDate}),'2094-02')
 periodError(await editTx(outsideTx.id,{date:lockedDate}),'2094-02')
 periodError(await editTx(oldTx.id,{status:'pending'}),'2094-02')
 periodError(await editTx(pendingTx.id,{status:'confirmed'}),'2094-02')
 periodError(await delTx(oldTx.id),'2094-02')
 await assert.rejects(debtDb.transaction.update({where:{id:oldTx.id},data:{amount:0.22}}),/CRM_PERIOD_CLOSED/)
 assert.equal(Number((await debtDb.transaction.findUnique({where:{id:oldTx.id}})).amount),0.11)
 assert.equal((await debtDb.transaction.findUnique({where:{id:pendingTx.id}})).status,'pending')
 // Plans are editable even while the actual month is closed.
 const openPlan=await financeCall('/api/cashflow-payments',{date:lockedDate,type:'expense',amount:0.91},201)
 assert.equal((await financeCall('/api/cashflow-payments/'+openPlan.id,{amount:0.92},200,'PATCH')).amount,0.92)
 await createTx(openDate,0.17,201)
 assert.deepEqual((await financeCall('/api/accounting/pnl?period=2094-02')).summary,pnlBefore)
 assert.deepEqual((await financeCall('/api/accounting/cashflow?period=2094-02')).summary.actual,ddsBefore)
 assert.deepEqual((await financeCall('/api/analytics/margin?period=2094-02&limit=100')).projects.find(x=>x.projectId===dp),marginBefore)
 // Independent hierarchy in both directions.
 const quarter=await closePeriod('2094-Q1'),year=await closePeriod('2094')
 const openedMonth=await reopenPeriod(month)
 assert.equal(openedMonth.isReopened,true);assert.equal(openedMonth.isClosed,false);assert.equal(openedMonth.reopenedBy,accountantUser.id)
 assert.equal(openedMonth.reason,'Контрольное переоткрытие E02-05')
 periodError(await createTx(lockedDate,0.11,409),'2094')
 await reopenPeriod(year)
 periodError(await createTx(lockedDate,0.11,409),'2094-Q1')
 await reopenPeriod(quarter)
 await editTx(oldTx.id,{amount:0.12},200)
 const monthAgain=await closePeriod('2094-02')
 assert.equal(monthAgain.id,month.id)
 const qAgain=await closePeriod('2094-Q1')
 await reopenPeriod(qAgain)
 periodError(await createTx(lockedDate,0.11,409),'2094-02')
 await reopenPeriod(monthAgain)
 await editTx(pendingTx.id,{status:'confirmed'},200)
 await delTx(oldTx.id,200)
 const history=await debtDb.auditLog.findMany({where:{entityType:'period_close',entityId:month.id},orderBy:{createdAt:'asc'}})
 assert.equal(history.filter(x=>x.action==='close').length,2)
 assert.equal(history.filter(x=>x.action==='reopen').length,2)
 assert.ok(history.filter(x=>x.action==='reopen').every(x=>x.userId===accountantUser.id&&x.metadata.reason&&x.changes.before.isClosed&&x.changes.after.isReopened))
 // Existing valid approval + invoice calendar: closed date rejected before any financial fact survives.
 const periodApproval=await supplyCall('/api/approvals',{type:'payment',entityId:ambiguousB},201)
 await call('/api/approvals/'+periodApproval.id+'/decide',{decision:'approved'})
 const periodCalendar=await financeCall('/api/cashflow-payments',{invoiceId:ambiguousB,date:'2095-02-15T12:00:00Z',amount:0.31,type:'expense'},201)
 const periodBank=await closePeriod('2095-02')
 const periodLedgerBefore=await debtDb.transaction.count({where:{projectId:dp}})
 const periodAuditBefore=await debtDb.transactionMatchingAudit.count()
 const periodBankBefore=await debtDb.bankTransaction.findUnique({where:{id:ambRow.id}})
 const blockedPay=await financeCall('/api/invoices/'+ambiguousB+'/pay',{amount:0.31,date:'2095-02-15T12:00:00Z'},409)
 periodError(blockedPay,'2095-02')
 periodError(await call('/api/invoices/'+ambiguousB+'/reopen',{reason:'Проверка закрытого периода'},409),'2095-02')
 assert.equal((await debtDb.approvalRequest.findUnique({where:{id:periodApproval.id}})).status,'approved')
 periodError(await bankConfirm(ambRow,{invoiceId:ambiguousA},409),'2095-02')
 periodError(await financeCall('/api/project-payments/'+preStage.id+'/record',{amount:0.01,transactionDate:'2095-02-15T12:00:00Z',idempotencyKey:crypto.randomUUID()},409),'2095-02')
 assert.equal(await debtDb.transaction.count({where:{projectId:dp}}),periodLedgerBefore)
 assert.equal(await debtDb.transactionMatchingAudit.count(),periodAuditBefore)
 assert.equal((await debtDb.bankTransaction.findUnique({where:{id:ambRow.id}})).matchingStatus,periodBankBefore.matchingStatus)
 assert.equal((await debtDb.cashFlowPayment.findUnique({where:{id:periodCalendar.id}})).status,'planned')
 assert.equal((await debtDb.invoice.findUnique({where:{id:ambiguousB}})).paidAt,null)
 assert.equal(Number((await debtDb.projectPayment.findUnique({where:{id:preStage.id}})).receivedAmount),preStage.receivedAmount)
 const rawWhileClosed=await bankUpload(bankFile([bankDoc(stamp+'closed-raw','0.01',bankInn)]),'closed-raw.txt')
 assert.equal(rawWhileClosed.BankTransaction[0].matchingStatus,'unmatched')
 // Already-posted bank confirmation is a read-only replay; it may return the existing financial fact.
 assert.equal((await bankConfirm(exactRow,{invoiceId:bankInvoiceId},200)).transactionId,exactResult.transactionId)
 // Closed operational facts and indirect management-cost coverage cannot be edited.
 const operationalOnly=await debtDb.project.create({data:{id:crypto.randomUUID(),externalNumber:'E02-05-visibility-'+stamp,name:'Только операционный факт',updatedAt:new Date()}})
 await debtDb.delivery.create({data:{id:crypto.randomUUID(),projectId:operationalOnly.id,supplierId:bankSupplierId,cost:0.15,status:'delivered',actualDate:new Date('2096-02-15T12:00:00Z'),updatedAt:new Date()}})
 const operationalPeriod=await closePeriod('2096-02')
 periodError(await call('/api/projects/'+operationalOnly.id,undefined,409,'DELETE'),'2096-02')
 assert.equal((await debtDb.project.findUnique({where:{id:operationalOnly.id}})).deletedAt,null)
 const operationalBefore=(await financeCall('/api/analytics/margin?period=2096-02&limit=100')).projects.find(x=>x.projectId===dp)
 assert.match((await call('/api/deliveries/'+extraDeliveryId,{cost:0.21},409,'PATCH')).message,/Стоимость завершённой доставки уже проведена/)
 assert.match((await call('/api/installations/'+installId,{cost:0.61},409,'PATCH')).message,/Стоимость завершённого монтажа уже проведена/)
 periodError(await call('/api/installations/'+installId,undefined,409,'DELETE'),'2096-02')
 await assert.rejects(debtDb.warehouseTransaction.updateMany({where:{projectId:dp,warehouseItemId:extraStock,type:'out'},data:{unitCost:0.9}}),/CRM_PERIOD_CLOSED/)
 await assert.rejects(debtDb.designerBonus.update({where:{id:pendingBonus.id},data:{amount:0.8}}),/CRM_PERIOD_CLOSED/)
 await assert.rejects(debtDb.transaction.create({data:{id:crypto.randomUUID(),projectId:dp,categoryId:debtExpense.id,createdBy:accountantUser.id,date:new Date(openDate),amount:0.2,type:'expense',status:'confirmed',source:'delivery_cost',externalId:extraDeliveryId,updatedAt:new Date()}}),/CRM_PERIOD_CLOSED/)
 const openCoverageInvoice=await debtDb.invoice.create({data:{id:crypto.randomUUID(),number:'E02-05-cover-'+stamp,projectId:dp,supplierId:bankSupplierId,totalAmount:0.1,status:'received',receivedAt:new Date(openDate),updatedAt:new Date()}})
 await assert.rejects(debtDb.invoiceItem.create({data:{id:crypto.randomUUID(),invoiceId:openCoverageInvoice.id,bomItemId,name:'Не менять покрытие закрытого склада',quantity:1,price:0.1}}),/CRM_PERIOD_CLOSED: 2096-02/)
 assert.deepEqual((await financeCall('/api/analytics/margin?period=2096-02&limit=100')).projects.find(x=>x.projectId===dp),operationalBefore)
 // Close the live month only after all older tests; create operational drafts first.
 const liveMonth=new Date().toISOString().slice(0,7)
 const deliveryPart=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId,rowNumber:2,name:'E02-05 новая поставка '+stamp,quantity:1,price:0.5,updatedAt:new Date()}})
 const deliveryInvoice=await debtDb.invoice.create({data:{id:crypto.randomUUID(),number:'E02-05-delivery-'+stamp,projectId:dp,supplierId:bankSupplierId,totalAmount:0.5,status:'received',receivedAt:new Date(openDate),updatedAt:new Date(),InvoiceItem:{create:{id:crypto.randomUUID(),bomItemId:deliveryPart.id,name:deliveryPart.name,quantity:1,price:0.5,totalPrice:0.5,isMatch:true}}}})
 const liveAct=await call(ep+'/acceptance-act',{},201)
 const liveObligation=await financeCall(ep+'/finance/obligations',{code:'E02-05-LIVE',amountKopecks:'1001'},201)
 const liveAllocation=await financeCall(ep+'/finance/allocations',{
   acceptanceActId:liveAct.id,obligationId:liveObligation.id,amountKopecks:'1001',
 },201)
 const liveDelivery=await call('/api/deliveries',{projectId:dp,supplierId:bankSupplierId,invoiceId:deliveryInvoice.id,cost:0.5,costAllocationId:liveAllocation.id},201)
 const liveInstall=await call(ep+'/installations',{cost:0.5,costAllocationId:liveAllocation.id},201)
 // Seed an already-started operation in the isolated fixture; original E01 pilot tests actual kickoff/contract/prepayment gates.
 await debtDb.installation.update({where:{id:liveInstall.id},data:{status:'started',actualStartDate:new Date(),updatedAt:new Date()}})
 const liveBonus=await financeCall('/api/projects/'+overlapProject.id+'/designer-bonus',{amount:0.1,designerId:manager.id},200,'PUT')
 const livePeriod=await closePeriod(liveMonth)
 const stockBefore=await debtDb.warehouseItem.findUnique({where:{id:stock.id}})
 const stockRowsBefore=await debtDb.warehouseTransaction.count({where:{bomItemId:deliveryPart.id}})
 periodError(await supplyCall(stockRoute+'/transactions',{type:'out',quantity:1,idempotencyKey:'smoke-period-out-'+stamp},409),liveMonth)
 assert.equal((await debtDb.warehouseItem.findUnique({where:{id:stock.id}})).quantity,stockBefore.quantity)
 periodError(await supplyCall('/api/deliveries/'+liveDelivery.id+'/status',{status:'delivered'},409,'PATCH'),liveMonth)
 assert.equal((await debtDb.delivery.findUnique({where:{id:liveDelivery.id}})).status,'pending')
 assert.equal(await debtDb.warehouseTransaction.count({where:{bomItemId:deliveryPart.id}}),stockRowsBefore)
 assert.equal(await debtDb.warehouseItem.count({where:{name:deliveryPart.name}}),0)
 periodError(await call('/api/installations/'+liveInstall.id+'/status',{status:'completed'},409,'PATCH'),liveMonth)
 assert.equal((await debtDb.installation.findUnique({where:{id:liveInstall.id}})).status,'started')
 assert.match((await call('/api/designer-bonuses/'+liveBonus.id+'/mark-paid',{overrideUnmet:true,reason:'Тест закрытия'},409,'PATCH')).message,/полное исполнение договора не подтверждено/)
 assert.equal((await debtDb.designerBonus.findUnique({where:{id:liveBonus.id}})).status,'pending')
 await reopenPeriod(livePeriod)
 const completedDelivery=await supplyCall('/api/deliveries/'+liveDelivery.id+'/status',{status:'delivered'},200,'PATCH')
 assert.equal(completedDelivery.status,'delivered')
 assert.equal(await debtDb.warehouseTransaction.count({where:{bomItemId:deliveryPart.id,type:'in'}}),1)
 const tracedDelivery=await debtDb.warehouseTransaction.findFirstOrThrow({where:{deliveryId:liveDelivery.id}})
 assert.equal(tracedDelivery.projectId,dp)
 assert.equal(tracedDelivery.bomItemId,deliveryPart.id)
 assert.ok(tracedDelivery.deliveryInvoiceItemId)
 assert.equal(tracedDelivery.unitCost,null)
 await supplyCall('/api/deliveries/'+liveDelivery.id+'/status',{status:'delivered'},409,'PATCH')
 assert.equal(await debtDb.warehouseTransaction.count({where:{deliveryId:liveDelivery.id}}),1)

 // Open-period payment of an old unpaid invoice is allowed; actual closed period remains unchanged.
 const closedBankPnl=(await financeCall('/api/accounting/pnl?period=2095-02')).summary
 await financeCall('/api/invoices/'+ambiguousB+'/pay',{amount:0.31,date:'2095-03-15T12:00:00Z'},200)
 const realizedLater=await debtDb.cashFlowPayment.findUnique({where:{id:periodCalendar.id}})
 assert.equal(realizedLater.status,'paid');assert.equal(realizedLater.date.toISOString(),'2095-03-15T12:00:00.000Z')
 assert.deepEqual((await financeCall('/api/accounting/pnl?period=2095-02')).summary,closedBankPnl)
 const recordStage=(amount,transactionDate)=>financeCall('/api/project-payments/'+preStage.id+'/record',{amount,transactionDate,idempotencyKey:crypto.randomUUID()},201)
 await recordStage(0.1,'2093-08-15T12:00:00Z')
 const stageClosed=await closePeriod('2093-08')
 const stageOld=(await financeCall('/api/accounting/pnl?period=2093-08')).summary
 const stageLater=await recordStage(0.2,'2093-09-15T12:00:00Z')
 assert.equal(stageLater.receivedAmount,0.3)
 assert.deepEqual((await financeCall('/api/accounting/pnl?period=2093-08')).summary,stageOld)
 // Real race: an already inserted fact owns shared lock, close waits; reverse order waits and rejects.
 const raceDate='2093-05-15T12:00:00Z',racePeriod='2093-05'
 const waitForLock=async(holder)=>{
   const [backend]=await holder.$queryRaw`SELECT pg_backend_pid() AS pid`
   for(let i=0;i<80;i++){
     // Closure now locks the current actor before F3. A raw write can
     // hold a User FK lock, so the waiter may be waiting on that row first.
     const [row]=await debtDb.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND ${backend.pid}=ANY(pg_blocking_pids(pid))`
     if(row.n>0)return
     await new Promise(resolve=>setTimeout(resolve,25))
   }
   throw Error('Expected concurrent period lock waiter')
 }
 let closeRace
 await debtDb.$transaction(async tx=>{
   await tx.transaction.create({data:{id:crypto.randomUUID(),projectId:dp,categoryId:debtIncome.id,createdBy:accountantUser.id,date:new Date(raceDate),amount:0.1,type:'income',status:'confirmed',source:'manual',updatedAt:new Date()}})
   closeRace=closePeriod(racePeriod)
   await waitForLock(tx)
 },{timeout:10000})
 const raceClosed=await closeRace
 assert.equal(raceClosed.isClosed,true)
 periodError(await createTx(raceDate,0.2,409),racePeriod)
 const race2Date='2093-06-15T12:00:00Z',race2Period='2093-06'
 let blockedRace
 await debtDb.$transaction(async tx=>{
   const now=new Date()
   await tx.periodClose.create({data:{id:crypto.randomUUID(),period:race2Period,closedBy:accountantUser.id,closedAt:now,updatedAt:now}})
   blockedRace=createTx(race2Date,0.2,409)
   await waitForLock(tx)
 },{timeout:10000})
 periodError(await blockedRace,race2Period)
 assert.equal(await debtDb.transaction.count({where:{projectId:dp,date:new Date(race2Date)}}),0)
 assert.equal(await debtDb.transaction.count({where:{projectId:dp,date:new Date(raceDate)}}),1)
 assert.ok((await financeCall(periodRoot)).some(x=>x.period===race2Period&&x.isClosed))
 console.log('E02-05: calendar hierarchy, audit/reclose, immutable old/new ledger, pending/plan exception, invoice/reopen/stage/bank/operational guards, raw bank import, report equality and both lock orders verified.')
 // E03-01: isolated orders, after all existing E02 assertions.
 const orderYear=new Date().getFullYear()
 const maxExisting=async()=>{
   const [row]=await debtDb.$queryRaw`SELECT coalesce(max(substring(n from '[0-9]+$')::int),0)::int AS n FROM (SELECT "externalNumber" AS n FROM "Project" UNION ALL SELECT number FROM "Contract") a WHERE n ~ ${'^ПМ-?'+orderYear+'-[0-9]+$'}`
   return row.n
 }
 const numberBase=await maxExisting()
 const archivedProject=await debtDb.project.create({data:{id:crypto.randomUUID(),externalNumber:'ПМ-'+orderYear+'-'+String(numberBase+20).padStart(5,'0'),name:'E03 legacy archived',deletedAt:new Date(),updatedAt:new Date()}})
 const archivedContract=await debtDb.contract.create({data:{id:crypto.randomUUID(),number:'ПМ'+orderYear+'-'+String(numberBase+30).padStart(4,'0'),title:'E03 archived contract only',contactId:client.id,deletedAt:new Date(),updatedAt:new Date()}})
 const newOrderDeal=()=>call('/api/deals',{title:'E03 атомарный заказ '+crypto.randomUUID(),contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:100.05},201,'POST',managerAuth)
 const invokeOrder=async(d,route,extra={})=>{
   const url=route.startsWith('/api/')?route:'/api/deals/'+d.id+'/'+route
   const response=await fetch(new URL(url,base),{method:'POST',headers:{...(route==='/api/contracts'?auth:managerAuth),'content-type':'application/json'},body:JSON.stringify({dealId:d.id,name:d.title,...extra})})
   return {status:response.status,body:await response.json()}
 }
 const sameDeal=await newOrderDeal()
 const routes=['convert-to-project','convert','create-project','/api/projects','/api/contracts']
 const outcomes=await Promise.all(routes.map(route=>invokeOrder(sameDeal,route)))
 assert.deepEqual(outcomes.map(x=>x.status).sort(),[201,409,409,409,409],JSON.stringify(outcomes))
 const verifyOrder=async(d)=>{
   const [p,c]=await Promise.all([debtDb.project.findUnique({where:{dealId:d.id},include:{ProjectStage:true,ProjectPayment:true,DesignerBonus:true}}),debtDb.contract.findUnique({where:{dealId:d.id}})])
   assert.ok(p&&c);assert.equal(p.externalNumber,c.number);assert.equal(p.contractId,c.id);assert.equal(p.contactId,c.contactId)
   const linked=await debtDb.deal.findUnique({where:{id:d.id}})
   assert.equal(linked.projectId,p.id);assert.equal(linked.contractId,c.id)
   assert.equal(p.ProjectStage.length,7);assert.equal(new Set(p.ProjectStage.map(x=>x.code)).size,7)
   assert.equal(p.ProjectPayment.length,2)
   assert.deepEqual(p.ProjectPayment.map(x=>[x.paymentType,Number(x.plannedAmount)]).sort(),[['final',30.01],['prepayment',70.04]])
   assert.equal(Number(p.DesignerBonus.amount),10.01);assert.equal(p.DesignerBonus.status,'pending')
   assert.equal(await debtDb.dealHistory.count({where:{dealId:d.id,comment:'Auto: created project & contract'}}),1)
   return {project:p,contract:c}
 }
 const first=await verifyOrder(sameDeal)
 assert.equal(first.project.externalNumber,'ПМ'+orderYear+'-'+String(numberBase+31).padStart(4,'0'))
 for(const outcome of outcomes.filter(x=>x.status===409)){assert.equal(outcome.body.projectId,first.project.id);assert.equal(outcome.body.contractId,first.contract.id)}
 for(const route of routes){const again=await invokeOrder(sameDeal,route);assert.equal(again.status,409);assert.equal(again.body.projectId,first.project.id);assert.equal(again.body.contractId,first.contract.id)}
 const parallelDeals=[]
 for(let i=0;i<6;i++)parallelDeals.push(await newOrderDeal())
 const parallelResults=await Promise.all(parallelDeals.map((d,i)=>invokeOrder(d,routes[i%routes.length])))
 assert.ok(parallelResults.every(x=>x.status===201),JSON.stringify(parallelResults))
 const parallelOrders=await Promise.all(parallelDeals.map(verifyOrder))
 const numbers=parallelOrders.map(x=>x.project.externalNumber).sort()
 assert.equal(new Set(numbers).size,6)
 assert.deepEqual(numbers,Array.from({length:6},(_,i)=>'ПМ'+orderYear+'-'+String(numberBase+32+i).padStart(4,'0')).sort())
 const broken=await newOrderDeal()
 const beforeBroken=await maxExisting()
 // Invalid project manager forces a FK failure AFTER contract creation.
 const bad=await fetch(new URL('/api/deals/'+broken.id+'/convert-to-project',base),{method:'POST',headers:{...auth,'content-type':'application/json'},body:JSON.stringify({managerId:'missing-E03-'+stamp})})
 assert.equal(bad.status,400,await bad.text())
 assert.equal(await debtDb.contract.count({where:{dealId:broken.id}}),0)
 assert.equal(await debtDb.project.count({where:{dealId:broken.id}}),0)
 const brokenRow=await debtDb.deal.findUnique({where:{id:broken.id}})
 assert.equal(brokenRow.projectId,null);assert.equal(brokenRow.contractId,null)
 assert.equal(await maxExisting(),beforeBroken)
 const recovered=await invokeOrder(broken,'convert-to-project')
 assert.equal(recovered.status,201,JSON.stringify(recovered))
 assert.equal((await verifyOrder(broken)).project.externalNumber,'ПМ'+orderYear+'-'+String(beforeBroken+1).padStart(4,'0'))
 // Archived reverse link without a forward pointer must still block conversion.
 const partial=await newOrderDeal()
 const partialContract=await debtDb.contract.create({data:{id:crypto.randomUUID(),dealId:partial.id,number:'Д-E03-legacy-'+stamp,title:'Старый договор',contactId:client.id,deletedAt:new Date(),updatedAt:new Date()}})
 const historical=await invokeOrder(partial,'convert-to-project')
 assert.equal(historical.status,409);assert.equal(historical.body.contractId,partialContract.id);assert.equal(historical.body.projectId,null)
 assert.equal(await debtDb.project.count({where:{dealId:partial.id}}),0)
 // Force a late failure after project stages/payment schedule/bonus are inserted.
 const late=await call('/api/deals',{title:'E03 injected late failure '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:100.05},201,'POST',managerAuth)
 const snapshot=async()=>({
   projects:await debtDb.project.count(),contracts:await debtDb.contract.count(),
   stages:await debtDb.projectStage.count(),payments:await debtDb.projectPayment.count(),bonuses:await debtDb.designerBonus.count(),
   histories:await debtDb.dealHistory.count({where:{dealId:late.id}}),
   high:(await debtDb.orderNumberSequence.findUnique({where:{year:orderYear}}))?.lastValue,
 })
 const beforeLate=await snapshot()
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e03_test_late_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
   IF NEW.comment='Auto: created project & contract' AND EXISTS(SELECT 1 FROM "Deal" WHERE id=NEW."dealId" AND title LIKE 'E03 injected late failure %') THEN
     RAISE EXCEPTION 'E03_TEST_LATE_FAILURE';
   END IF; RETURN NEW; END $$`)
 try{
   await debtDb.$executeRawUnsafe('CREATE TRIGGER e03_test_late_failure BEFORE INSERT ON "DealHistory" FOR EACH ROW EXECUTE FUNCTION e03_test_late_failure()')
   const failed=await invokeOrder(late,'convert-to-project')
   assert.equal(failed.status,500,JSON.stringify(failed));assert.match(failed.body.message,/E03_TEST_LATE_FAILURE/)
   assert.deepEqual(await snapshot(),beforeLate)
   const original=await debtDb.deal.findUnique({where:{id:late.id}})
   assert.equal(original.projectId,null);assert.equal(original.contractId,null);assert.equal(original.stageId,initialStage.id)
 }finally{
   await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e03_test_late_failure ON "DealHistory"')
   await debtDb.$executeRawUnsafe('DROP FUNCTION IF EXISTS e03_test_late_failure()')
 }
 assert.equal((await invokeOrder(late,'create-project')).status,201)
 const lateRecovered=await verifyOrder(late)
 assert.equal(lateRecovered.project.externalNumber,'ПМ'+orderYear+'-'+String(beforeLate.high+1n).padStart(4,'0'))
 await call('/api/projects/'+lateRecovered.project.id,{externalNumber:'ПМ'+orderYear+'-99999'},409,'PATCH',managerAuth)
 assert.equal((await debtDb.project.findUnique({where:{id:archivedProject.id}})).externalNumber,archivedProject.externalNumber)
 assert.equal((await debtDb.contract.findUnique({where:{id:archivedContract.id}})).number,archivedContract.number)
 console.log('E03-01: cross-route same-deal race, distinct-deal numbering, legacy/archived high-water, 7 stages/70-30/10%, repeated conflict IDs and rollback verified.')
// Test leadership removal on the disposable database. Seed has one admin, no director.
const currentAdmin=await call('/api/auth/me')
const adminId=currentAdmin.user?.id??currentAdmin.id
assert.ok(adminId)
await call('/api/users/'+adminId,{isActive:false},409,'PATCH')
await call('/api/users/'+adminId,{roleCodes:['installer']},409,'PATCH')
const createDirector=async name=>(await call('/api/users',{email:'director-'+crypto.randomUUID()+'@pilot.test',password:crypto.randomUUID(),name,roleCodes:['director']},201)).user
const directorA=await createDirector('Директор А')
const directorB=await createDirector('Директор Б')
const removals=await Promise.all([directorA,directorB].map(user=>fetch(new URL('/api/users/'+user.id,base),{method:'PATCH',headers:{...auth,'content-type':'application/json'},body:JSON.stringify({isActive:false})})))
assert.deepEqual(removals.map(r=>r.status).sort(),[200,409])
await Promise.all(removals.map(r=>r.json()))
const remainingDirectors=(await call('/api/users')).filter(u=>u.isActive&&u.roleCodes.includes('director'))
assert.equal(remainingDirectors.length,1)
await call('/api/users/'+remainingDirectors[0].id,{roleCodes:['installer']},409,'PATCH')
await call('/api/users/'+remainingDirectors[0].id,undefined,409,'DELETE')
await call('/api/users/'+remainingDirectors[0].id,{roleCodes:['constructor']},400,'PATCH')
console.log('Last admin/director protection and concurrent deactivation verified.')
 {
 // E03-02: deterministic concurrent transitions on a fresh isolated deal.
 const director=remainingDirectors[0]
 const funnelDeal=await call('/api/deals',{title:'E03-02 transitions '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const targetStages=stages.filter(x=>x.id!==initialStage.id&&!x.isWonStage&&!x.isLostStage).slice(0,2)
 assert.equal(targetStages.length,2)
 const moveUrl='/api/deals/'+funnelDeal.id+'/move'
 const move=(stageId,body={},headers=managerAuth,status=200)=>call(moveUrl,{stageId,...body},status,'POST',headers)
 const history=()=>debtDb.dealHistory.findMany({where:{dealId:funnelDeal.id},orderBy:{changedAt:'asc'}})
 const stageNotifications=()=>debtDb.notification.findMany({where:{link:'/deals/'+funnelDeal.id,type:{in:['deal_stage','deal_lost']}},orderBy:{createdAt:'asc'}})
 let pendingMoves
 // Hold the deal lock until both requests reach a conflicting write/lock.
 await debtDb.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "Deal" WHERE id=${funnelDeal.id} FOR UPDATE`
   pendingMoves=Promise.all(targetStages.map(stage=>move(stage.id,{comment:'E03-02 '+stage.id,changedBy:'forged'})))
   for(let i=0;i<120;i++){
     const [w]=await debtDb.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()`
     if(w.n>=2)return
     await new Promise(resolve=>setTimeout(resolve,25))
   }
   throw Error('E03-02 expected two waiting transitions')
 },{timeout:10000})
 const committedMoves=await pendingMoves
 assert.deepEqual(new Set(committedMoves.map(x=>x.stageId)),new Set(targetStages.map(x=>x.id)))
 const transitions=await history()
 assert.equal(transitions.length,2)
 assert.equal(transitions[0].fromStageId,initialStage.id)
 assert.equal(transitions[1].fromStageId,transitions[0].toStageId,'E03-02 stale fromStageId under concurrent move')
 assert.equal(new Set(transitions.map(x=>x.toStageId)).size,2)
 const finalDeal=await debtDb.deal.findUnique({where:{id:funnelDeal.id}})
 assert.equal(finalDeal.stageId,transitions[1].toStageId)
 assert.ok(transitions.every(x=>x.changedBy===manager.id))
 const originalNotifications=await stageNotifications()
 assert.equal(originalNotifications.length,2)
 assert.ok(originalNotifications.every(n=>n.userId===manager.id))
 for(const row of transitions){const from=stages.find(x=>x.id===row.fromStageId),to=stages.find(x=>x.id===row.toStageId);assert.ok(originalNotifications.some(n=>n.message.includes(from.name+' → '+to.name)))}
 const replay=await move(finalDeal.stageId,{comment:'no-op'})
 assert.equal(replay.stageId,finalDeal.stageId)
 assert.equal((await history()).length,2)
 assert.equal((await stageNotifications()).length,2)
 const lost=stages.find(x=>x.isLostStage),won=stages.find(x=>x.isWonStage)
 assert.ok(lost&&won)
 await move(lost.id,{},managerAuth,400)
 await move(lost.id,{lossReason:'forged'},managerAuth,400)
 const lostResult=await move(lost.id,{lossReason:'competitor',closedAt:'2000-01-01',changedBy:'forged'})
 assert.equal(lostResult.lossReason,'competitor');assert.ok(lostResult.closedAt);assert.equal(lostResult.closedAt,lostResult.actualCloseDate)
 const replayLost=await move(lost.id,{lossReason:'other'})
 assert.equal(replayLost.lossReason,'competitor');assert.equal(replayLost.closedAt,lostResult.closedAt)
 assert.equal((await history()).length,3)
 await call('/api/deals/'+funnelDeal.id,{lossReason:'other'},409,'PATCH',managerAuth)
 const reopened=await move(initialStage.id)
 assert.equal(reopened.closedAt,null);assert.equal(reopened.actualCloseDate,null);assert.equal(reopened.lossReason,null)
 const wonResult=await move(won.id,{lossReason:'other'})
 assert.ok(wonResult.closedAt);assert.equal(wonResult.closedAt,wonResult.actualCloseDate);assert.equal(wonResult.lossReason,null)
 const reopenedWon=await move(initialStage.id)
 assert.equal(reopenedWon.closedAt,null);assert.equal(reopenedWon.actualCloseDate,null);assert.equal(reopenedWon.lossReason,null)
 await move('missing-stage',{},managerAuth,400)
 await move(targetStages[0].id,{},otherManagerAuth,404)
 await move(targetStages[0].id,{},supplyAuth,403)
 assert.equal((await history()).length,6)
 const audits=()=>debtDb.auditLog.findMany({where:{entityType:'deal',entityId:funnelDeal.id,action:'stage_transition'}})
 const initialAudits=await audits()
 assert.equal(initialAudits.length,6)
 assert.ok(initialAudits.every(a=>a.userId===manager.id))
 const lostAudit=initialAudits.find(a=>a.changes.after.lossReason==='competitor')
 const reopenAudit=initialAudits.find(a=>a.changes.before.lossReason==='competitor'&&a.changes.after.lossReason===null)
 assert.ok(lostAudit&&reopenAudit);assert.equal(reopenAudit.changes.before.closedAt,lostResult.closedAt)
 assert.ok((await history()).every(h=>initialAudits.some(a=>a.metadata.historyId===h.id)))
 const notifications=await stageNotifications()
 assert.equal(notifications.length,6)
 assert.equal(notifications.filter(n=>n.type==='deal_lost').length,1)
 assert.equal(notifications.find(n=>n.type==='deal_lost').userId,director.id)
 assert.match(notifications.find(n=>n.type==='deal_lost').message,/Выбрал конкурента/)
 // Same target concurrently: exactly one transition, one history, one audit and one notification.
 await Promise.all([move(targetStages[0].id),move(targetStages[0].id)])
 assert.equal((await history()).length,7);assert.equal((await audits()).length,7);assert.equal((await stageNotifications()).length,7)
 // Cross-pipeline and bad creation rejected by shared repository rules.
 const foreignPipeline=await debtDb.pipeline.create({data:{id:crypto.randomUUID(),code:'e03-02-'+stamp,name:'Чужая воронка'}})
 const foreignStage=await debtDb.dealStage.create({data:{id:crypto.randomUUID(),pipelineId:foreignPipeline.id,code:'foreign',name:'Чужая стадия',order:0}})
 await move(foreignStage.id,{},managerAuth,400)
 for(const invalid of ['',42,[],{},null])await move(invalid,{},managerAuth,400)
 await call('/api/deals',{title:'Некорректная стадия',pipelineId:pipeline.id,stageId:foreignStage.id},400,'POST',managerAuth)
 await call('/api/deals',{title:'Отказ без причины',pipelineId:pipeline.id,stageId:lost.id},400,'POST',managerAuth)
 const bornLost=await call('/api/deals',{title:'Отказ при создании',pipelineId:pipeline.id,stageId:lost.id,lossReason:'other'},201,'POST',managerAuth)
 assert.equal(bornLost.lossReason,'other');assert.ok(bornLost.closedAt);assert.equal(bornLost.closedAt,bornLost.actualCloseDate)
 await move(lost.id,{lossReason:'too_expensive'})
 const directWin=await move(won.id,{lossReason:'other'})
 assert.equal(directWin.lossReason,null);assert.ok(directWin.closedAt)
 assert.equal((await history()).length,9);assert.equal((await audits()).length,9)
 assert.equal((await stageNotifications()).length,9)
 await call('/api/deals/'+funnelDeal.id,{closedAt:null},409,'PATCH',managerAuth)
 await call('/api/deals/'+funnelDeal.id,{lossReason:'other'},409,'PATCH',managerAuth)
 assert.equal((await history()).length,9)
 // Conversion when already at contract stage must not create a pseudo-transition.
 const alreadyContract=await call('/api/deals',{title:'E03-02 already contract '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:stages.find(s=>s.code==='contract').id,amount:0},201,'POST',managerAuth)
 await call('/api/deals/'+alreadyContract.id+'/convert-to-project',{},201,'POST',managerAuth)
 assert.equal(await debtDb.dealHistory.count({where:{dealId:alreadyContract.id}}),0)
 assert.equal(await debtDb.auditLog.count({where:{entityType:'deal',entityId:alreadyContract.id,action:'stage_transition'}}),0)
 console.log('E03-02: deterministic concurrent stage history, same-stage replay, closed/reopened fields, immutable loss reason and RBAC verified.')
 }

 // E03-03: real PostgreSQL, authenticated concurrent offer and version writes.
 {
 const year=new Date().getFullYear()
 const prefix='КП'+year+'-'
 const legacy=await debtDb.commercialOffer.create({data:{id:crypto.randomUUID(),dealId:deal.id,number:prefix+'90000',version:90,title:'Legacy E03-03',updatedAt:new Date()}})
 const url='/api/deals/'+deal.id+'/offers'
 const created=await Promise.all(Array.from({length:5},(_,i)=>call(url,{title:'Concurrent '+i,amount:123.45},201,'POST',managerAuth)))
 assert.deepEqual(created.map(o=>o.version).sort((a,b)=>a-b),[91,92,93,94,95])
 assert.deepEqual(created.map(o=>Number(o.number.slice(prefix.length))).sort((a,b)=>a-b),[90001,90002,90003,90004,90005])
 const last=created.find(o=>o.version===95)
 await call('/api/offers/'+last.id,{status:'sent',amount:12.34,validUntil:'2030-01-01'},200,'PATCH',managerAuth)
 await call('/api/offers/'+last.id,undefined,200,'DELETE',managerAuth)
 const next=await call(url,{},201,'POST',managerAuth)
 assert.equal(next.version,96);assert.equal(next.number,prefix+'90006')
 assert.equal(next.status,'draft');assert.ok(Math.abs(Date.parse(next.validUntil)-Date.now()-30*86400000)<60000)
 const audit=await debtDb.auditLog.findMany({where:{entityType:'commercial_offer',entityId:last.id}})
 assert.equal(audit.length,3);assert.ok(audit.every(a=>a.userId===manager.id))
 assert.equal(audit.find(a=>a.action==='delete').changes.before.status,'sent')
 const conditions=o=>({amount:String(o.amount),status:o.status,validUntil:o.validUntil})
 const updatedAudit=audit.find(a=>a.action==='update').changes
 assert.deepEqual(conditions(updatedAudit.before),conditions(last))
 assert.deepEqual(conditions(updatedAudit.after),{amount:'12.34',status:'sent',validUntil:'2030-01-01T00:00:00.000Z'})
 assert.deepEqual(audit.find(a=>a.action==='delete').changes.before,updatedAudit.after)
 const extraDeals=await Promise.all(Array.from({length:3},(_,i)=>call('/api/deals',{title:'E03-03 distinct '+stamp+' '+i,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)))
 const globalOffers=await Promise.all(extraDeals.flatMap(d=>[0,1].map(i=>call('/api/deals/'+d.id+'/offers',{title:'Global '+i},201,'POST',managerAuth))))
 assert.deepEqual(globalOffers.map(o=>Number(o.number.slice(prefix.length))).sort((a,b)=>a-b),[90007,90008,90009,90010,90011,90012])
 for(const d of extraDeals)assert.deepEqual(globalOffers.filter(o=>o.dealId===d.id).map(o=>o.version).sort((a,b)=>a-b),[1,2])
 // Direct duplicate version, distinct number: must fail specifically on the composite index.
 await assert.rejects(debtDb.commercialOffer.create({data:{id:crypto.randomUUID(),dealId:deal.id,number:prefix+'999999',version:96,title:'Duplicate test',updatedAt:new Date()}}),e=>e.code==='P2002' && String(e.meta?.target).includes('dealId') && String(e.meta?.target).includes('version'))
 // Inject a real uniqueness violation at INSERT, after the allocator increments.
 // Only the disposable pilot DB is touched; remove trigger even on assertion failure.
 const sequenceBefore=await debtDb.$queryRaw`SELECT "lastValue" FROM "CommercialOfferNumberSequence" WHERE "year"=${year}`
 const countBefore=await debtDb.commercialOffer.count()
 const auditBefore=await debtDb.auditLog.count({where:{entityType:'commercial_offer'}})
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e03_offer_conflict() RETURNS trigger LANGUAGE plpgsql AS $e03$ BEGIN IF NEW.title = 'E03-03 injected conflict' THEN NEW.number := (SELECT number FROM "CommercialOffer" ORDER BY number LIMIT 1); END IF; RETURN NEW; END; $e03$`)
 try {
   await debtDb.$executeRawUnsafe('CREATE TRIGGER e03_offer_conflict BEFORE INSERT ON "CommercialOffer" FOR EACH ROW EXECUTE FUNCTION e03_offer_conflict()')
   await call(url,{title:'E03-03 injected conflict'},409,'POST',managerAuth)
   assert.equal(await debtDb.commercialOffer.count(),countBefore)
   assert.equal(await debtDb.auditLog.count({where:{entityType:'commercial_offer'}}),auditBefore)
   assert.deepEqual(await debtDb.$queryRaw`SELECT "lastValue" FROM "CommercialOfferNumberSequence" WHERE "year"=${year}`,sequenceBefore)
 } finally {
   await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e03_offer_conflict ON "CommercialOffer"')
   await debtDb.$executeRawUnsafe('DROP FUNCTION e03_offer_conflict()')
 }
 const retry=await call(url,{title:'E03-03 conflict retry'},201,'POST',managerAuth)
 assert.equal(retry.number,prefix+'90013');assert.equal(retry.version,97)
 console.log('E03-03: cross-deal sequence, composite unique constraint, audit snapshots and actual P2002 HTTP 409 rollback verified.')

 for(const invalid of [{amount:-1},{amount:1.234},{amount:'1'},{amount:1e13},{status:'invalid'},{validUntil:'2026-02-30'},{title:[]},{notes:42}]) {
   await call(url,invalid,400,'POST',managerAuth)
   await call('/api/offers/'+next.id,invalid,400,'PATCH',managerAuth)
 }
 for(const key of ['number','version','dealId']) {
   await call(url,{[key]:'forged'},409,'POST',managerAuth)
   await call('/api/offers/'+next.id,{[key]:'forged'},409,'PATCH',managerAuth)
 }
 const versionsUrl='/api/contracts/'+contract.id+'/versions'
 const before=await debtDb.contractVersion.findFirst({where:{contractId:contract.id},orderBy:{version:'desc'}})
 const versions=await Promise.all(Array.from({length:5},(_,i)=>call(versionsUrl,{contentMd:'Concurrent '+i,createdBy:'forged'},201,'POST',managerAuth)))
 assert.deepEqual(versions.map(v=>v.version).sort((a,b)=>a-b),Array.from({length:5},(_,i)=>(before?.version??0)+i+1))
 assert.ok(versions.every(v=>v.createdBy===manager.id))
 for(const contentMd of ['', '  ', 42, {}, null]) await call(versionsUrl,{contentMd},400,'POST',managerAuth)
 assert.equal(await debtDb.commercialOffer.count({where:{dealId:deal.id,version:96}}),1)
 // Historical duplicate migration branch on the disposable pilot database.
 const historicalDeal=extraDeals[0]
 const historicalOffer=globalOffers.find(o=>o.dealId===historicalDeal.id&&o.version===2)
 const duplicateId=crypto.randomUUID()
 const migration=readFileSync('/app/prisma/migrations/20261216090000_offer_sequences/migration.sql','utf8')
 const tableDDL=migration.slice(0,migration.indexOf('-- Inspect historical duplicates'))
 const indexDDL=migration.slice(migration.indexOf('DO $$'))
 assert.ok(tableDDL.includes('CREATE TABLE')&&indexDDL.startsWith('DO $$'))
 const sequenceSnapshot=await debtDb.$queryRaw`SELECT "year","lastValue" FROM "CommercialOfferNumberSequence"`
 const indexExists=async()=> (await debtDb.$queryRaw`SELECT to_regclass('public."CommercialOffer_dealId_version_key"') IS NOT NULL AS present`)[0].present
 assert.equal(await indexExists(),true)
 try {
   await debtDb.$executeRawUnsafe('DROP INDEX "CommercialOffer_dealId_version_key"')
   await debtDb.commercialOffer.create({data:{id:duplicateId,dealId:historicalDeal.id,version:2,number:prefix+'90020',title:'Historical duplicate fixture',updatedAt:new Date()}})
   const historicalRows=()=>debtDb.commercialOffer.findMany({where:{id:{in:[historicalOffer.id,duplicateId]}},orderBy:{id:'asc'}})
   const original=await historicalRows()
   assert.equal(original.length,2)
   await debtDb.$executeRawUnsafe('DROP TABLE "CommercialOfferNumberSequence"')
   await debtDb.$executeRawUnsafe(tableDDL.trim())
   await debtDb.$executeRawUnsafe(indexDDL.trim())
   assert.equal(await indexExists(),false,'Migration must defer index if historical duplicates exist')
   assert.deepEqual(await historicalRows(),original,'Migration must not rewrite history')
   const fallback=await Promise.all(Array.from({length:4},(_,i)=>call('/api/deals/'+historicalDeal.id+'/offers',{title:'Fallback '+i},201,'POST',managerAuth)))
   assert.deepEqual(fallback.map(o=>o.version).sort((a,b)=>a-b),[3,4,5,6])
   assert.deepEqual(fallback.map(o=>Number(o.number.slice(prefix.length))).sort((a,b)=>a-b),[90021,90022,90023,90024])
   assert.deepEqual(await historicalRows(),original,'Allocator must preserve both historical duplicate rows')
 } finally {
   // Remove only synthetic duplicate fixture.
   await debtDb.commercialOffer.deleteMany({where:{id:duplicateId}})
   if(!await indexExists())await debtDb.$executeRawUnsafe(indexDDL.trim())
   for(const row of sequenceSnapshot)await debtDb.$executeRaw`INSERT INTO "CommercialOfferNumberSequence" ("year","lastValue") VALUES (${row.year},${row.lastValue}) ON CONFLICT ("year") DO UPDATE SET "lastValue"=GREATEST("CommercialOfferNumberSequence"."lastValue",EXCLUDED."lastValue")`
 }
 assert.equal(await indexExists(),true)
 console.log('E03-03: actual migration duplicate branch preserves history; concurrent HTTP fallback remains unique; index restored.')
 console.log('E03-03: concurrent numbering and versions, legacy high-water, deletion audit and validation verified.')
 }

 // E03-04: one fresh authenticated sale from contact to signed-contract order.
 {
 const name='E03-04 sale '+stamp
 const phone='+7800'+stamp.slice(-7)
 const contactPayload={type:'person',firstName:'Покупатель',phone}
 const buyer=await call('/api/contacts',contactPayload,201,'POST',managerAuth)
 assert.equal(buyer.ownerId,manager.id)
 assert.ok((await call('/api/contacts?search='+encodeURIComponent(phone),undefined,200,'GET',managerAuth)).some(c=>c.id===buyer.id))
 await call('/api/contacts',{type:'person',firstName:'Покупатель'},400,'POST',managerAuth)
 const payload={title:name,contactId:buyer.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:123456.78}
 // Existing archived high-water must be honored, even if it exceeds the
 // saved sequence. Distinct parallel API requests must all succeed.
 const dealYear=new Date().getFullYear()
 const dealPrefix='С-'+dealYear+'-'
 const high=(await debtDb.$queryRaw`SELECT COALESCE(MAX(substring(number from '[0-9]+$')::bigint),0) AS n FROM "Deal" WHERE number ~ ${'^'+dealPrefix+'[0-9]{1,18}$'}`)[0].n
 const saved=(await debtDb.dealNumberSequence.findUnique({where:{year:dealYear}}))?.lastValue??0n
 const legacyHigh=(high>saved?high:saved)+20n
 const archivedDeal=await debtDb.deal.create({data:{id:crypto.randomUUID(),number:dealPrefix+String(legacyHigh).padStart(5,'0'),title:'E03-04 archived legacy number',pipelineId:pipeline.id,stageId:initialStage.id,deletedAt:new Date(),updatedAt:new Date()}})
 const concurrentDeals=await Promise.all(Array.from({length:8},(_,i)=>call('/api/deals',{...payload,title:name+' numbering '+i},201,'POST',managerAuth)))
 assert.deepEqual(concurrentDeals.map(d=>BigInt(d.number.slice(dealPrefix.length))).sort((a,b)=>a<b?-1:a>b?1:0),Array.from({length:8},(_,i)=>legacyHigh+BigInt(i+1)))
 assert.equal((await debtDb.deal.findUnique({where:{id:archivedDeal.id}})).number,archivedDeal.number)
 await assert.rejects(debtDb.deal.create({data:{id:crypto.randomUUID(),number:archivedDeal.number,title:'E03-04 duplicate number fixture',pipelineId:pipeline.id,stageId:initialStage.id,updatedAt:new Date()}}),e=>e.code==='P2002'&&String(e.meta?.target).includes('number'))
 console.log('E03-04: archived deal high-water, eight concurrent deal numbers and unique constraint verified.')
 const sale=await call('/api/deals',payload,201,'POST',managerAuth)
 const root='/api/deals/'+sale.id
 const orderUrl=root+'/convert-to-project'
 const tasks=()=>debtDb.task.findMany({where:{dealId:sale.id},orderBy:{id:'asc'}})
 const leadNotices=()=>debtDb.notification.findMany({where:{userId:manager.id,type:'lead',message:'Поступил новый лид: '+name}})
 const history=()=>debtDb.dealHistory.findMany({where:{dealId:sale.id},orderBy:{changedAt:'asc'}})
 const dealAudit=()=>debtDb.auditLog.findMany({where:{entityType:'deal',entityId:sale.id}})
 const offerUrl=root+'/offers'
 const initial=await tasks()
 assert.equal(initial.length,1);assert.ok(initial[0].id.endsWith(':call'))
 for(let i=0;i<30&&(await leadNotices()).length===0;i++)await new Promise(resolve=>setTimeout(resolve,100))
 assert.equal((await leadNotices()).length,1)
 // Repeated workflow synchronization is idempotent.
 await Promise.all(Array.from({length:4},()=>call(root+'/workflow',{},200,'POST',managerAuth)))
 assert.deepEqual(await tasks(),initial)
 const offerPayload={title:'Sale offer',amount:123456.78,status:'draft',validUntil:'2000-01-01'}
 const [o1,o2]=await Promise.all([call(offerUrl,offerPayload,201,'POST',managerAuth),call(offerUrl,offerPayload,201,'POST',managerAuth)])
 assert.deepEqual([o1.version,o2.version].sort((a,b)=>a-b),[1,2])
 assert.notEqual(o1.number,o2.number)
 const chosen=o1.version===2?o1:o2
 await call('/api/offers/'+chosen.id,{status:'won',validUntil:'2099-12-31'},200,'PATCH',managerAuth)
 const offerState=await call(offerUrl,undefined,200,'GET',managerAuth)
 assert.equal(offerState.length,2)
 assert.equal(offerState.find(o=>o.id===chosen.id).status,'won')
 assert.equal(offerState.find(o=>o.id!==chosen.id).status,'draft')
 assert.equal(offerState.find(o=>o.id!==chosen.id).validUntil,'2000-01-01T00:00:00.000Z')
 await call('/api/offers/'+chosen.id,{validUntil:'2099-02-30'},400,'PATCH',managerAuth)
 await call(offerUrl,{},404,'POST',otherManagerAuth)
 await call(offerUrl,{},403,'POST',supplyAuth)
 for(const code of ['call','meeting','present','approval']){
   const [task]=await call(root+'/workflow',{},200,'POST',managerAuth)
   assert.ok(task.id.endsWith(':'+code))
   await call('/api/tasks/'+task.id,{status:'done'},200,'PATCH',managerAuth)
 }
 assert.ok((await call(root+'/workflow',{},200,'POST',managerAuth))[0].id.endsWith(':contract'))
 assert.equal((await call(root,undefined,200,'GET',managerAuth)).stage.code,'negotiation')
 const before=await debtDb.orderNumberSequence.findUnique({where:{year:new Date().getFullYear()}})
 await call(orderUrl,{amount:-1},400,'POST',managerAuth)
 await call(orderUrl,{},403,'POST',otherManagerAuth)
 await call(orderUrl,{},403,'POST',supplyAuth)
 await call('/api/deals/missing-e03-04-'+stamp+'/convert-to-project',{},404,'POST',managerAuth)
 assert.equal(await debtDb.contract.count({where:{dealId:sale.id}}),0)
 assert.equal(await debtDb.project.count({where:{dealId:sale.id}}),0)
 assert.deepEqual(await debtDb.orderNumberSequence.findUnique({where:{year:new Date().getFullYear()}}),before)
 const requests=await Promise.all(Array.from({length:5},async()=>{
   const response=await fetch(new URL(orderUrl,base),{method:'POST',headers:{...managerAuth,'content-type':'application/json'},body:'{}'})
   return {status:response.status,body:await response.json()}
 }))
 assert.deepEqual(requests.map(x=>x.status).sort(),[201,409,409,409,409],JSON.stringify(requests))
 const {project:order,contract:agreement}=requests.find(x=>x.status===201).body.data
 assert.equal(order.externalNumber,agreement.number)
 assert.equal(order.externalNumber,'ПМ'+new Date().getFullYear()+'-'+String(before.lastValue+1n).padStart(4,'0'))
 for(const x of requests.filter(x=>x.status===409)){assert.equal(x.body.projectId,order.id);assert.equal(x.body.contractId,agreement.id)}
 const linked=await call(root,undefined,200,'GET',managerAuth)
 assert.equal(linked.contactId,buyer.id);assert.equal(linked.projectId,order.id);assert.equal(linked.contractId,agreement.id)
 assert.equal(linked.project.id,order.id);assert.equal(linked.contract.id,agreement.id);assert.equal(linked.stage.code,'contract')
 const stored=await debtDb.project.findUnique({where:{id:order.id},include:{ProjectStage:true,ProjectPayment:true,DesignerBonus:true}})
 assert.equal(stored.dealId,sale.id);assert.equal(stored.contactId,buyer.id);assert.equal(stored.contractId,agreement.id)
 assert.equal(Number(stored.contractAmount),123456.78);assert.equal(stored.status,'lead')
 assert.equal(agreement.dealId,sale.id);assert.equal(agreement.contactId,buyer.id);assert.equal(Number(agreement.amount),123456.78);assert.equal(agreement.status,'draft')
 assert.equal(stored.ProjectStage.length,7);assert.equal(new Set(stored.ProjectStage.map(s=>s.code)).size,7)
 assert.ok(stored.ProjectStage.every(s=>s.status==='pending'))
 assert.deepEqual(stored.ProjectPayment.map(x=>[x.paymentType,Number(x.plannedAmount)]).sort(),[['final',37037.03],['prepayment',86419.75]])
 assert.equal(Number(stored.DesignerBonus.amount),12345.68);assert.equal(Number(stored.DesignerBonus.percent),0.1);assert.equal(stored.DesignerBonus.designerId,manager.id)
 const versionUrl='/api/contracts/'+agreement.id+'/versions'
 const v=await call(versionUrl,{contentMd:'# Условия продажи E03-04'},201,'POST',managerAuth)
 assert.equal(v.version,1);assert.equal(v.createdBy,manager.id);assert.equal(v.contractId,agreement.id)
 assert.equal((await call(versionUrl,undefined,200,'GET',managerAuth)).length,1)
 const saleHistory=await history()
 assert.equal(saleHistory.length,5)
 assert.ok(saleHistory.every(h=>h.changedBy===manager.id))
 assert.ok(saleHistory.slice(0,4).every(h=>h.comment?.startsWith('Выполнена задача:')))
 assert.equal(saleHistory[4].comment,'Auto: created project & contract')
 const conversionAudit=(await dealAudit()).filter(a=>a.action==='stage_transition')
 assert.equal(conversionAudit.length,5);assert.ok(conversionAudit.every(a=>a.userId===manager.id))
 for(const h of saleHistory)assert.ok(conversionAudit.some(a=>a.metadata.historyId===h.id))
 assert.equal(conversionAudit.find(a=>a.metadata.historyId===saleHistory[4].id)?.userId,manager.id)
 assert.deepEqual(await call(offerUrl,undefined,200,'GET',managerAuth),offerState)
 const signTask=(await call(root+'/workflow',{},200,'POST',managerAuth))[0]
 assert.ok(signTask.id.endsWith(':sign'))
 const stable={tasks:await tasks(),history:await history(),audit:await dealAudit(),notices:await leadNotices()}
 await call(orderUrl,{},409,'POST',managerAuth)
 await Promise.all(Array.from({length:3},()=>call(root+'/workflow',{},200,'POST',managerAuth)))
 assert.deepEqual(await tasks(),stable.tasks);assert.deepEqual(await history(),stable.history);assert.deepEqual(await dealAudit(),stable.audit);assert.deepEqual(await leadNotices(),stable.notices)
 assert.equal(await debtDb.project.count({where:{dealId:sale.id}}),1);assert.equal(await debtDb.contract.count({where:{dealId:sale.id}}),1)
 await call('/api/contracts/'+agreement.id,{status:'signed'},200,'PATCH',managerAuth)
 assert.ok((await call(root+'/workflow',{},200,'POST',managerAuth))[0].id.endsWith(':advance'))
 // Duplicate contact and deal are deliberately allowed today. Record observed
 // semantics, not an invented uniqueness rule for shared phones or repeat orders.
 const duplicateContact=await call('/api/contacts',contactPayload,201,'POST',managerAuth)
 assert.notEqual(duplicateContact.id,buyer.id)
 const matches=await call('/api/contacts?search='+encodeURIComponent(phone),undefined,200,'GET',managerAuth)
 assert.ok(matches.some(c=>c.id===buyer.id)&&matches.some(c=>c.id===duplicateContact.id))
 const duplicateDeal=await call('/api/deals',payload,201,'POST',managerAuth)
 assert.notEqual(duplicateDeal.id,sale.id)
 assert.equal(await debtDb.project.count({where:{dealId:duplicateDeal.id}}),0)
 assert.equal(await debtDb.contract.count({where:{dealId:duplicateDeal.id}}),0)
 console.log('E03-04: authenticated contact -> deal -> offers -> atomic contract/order -> version/signature, exact 70/30/10%, conflict replay, audit/history and workflow identity verified; contact/deal/offer replay policy remains a business gate.')
 }

 // E04-01: actual HTTP receipt against isolated PostgreSQL, including period rollback.
 {
 const receiptDeal=await call('/api/deals',{title:'E04 receipt '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:receiptProject}=await call('/api/deals/'+receiptDeal.id+'/convert-to-project',{},201,'POST',managerAuth)
 const receiptBom=await debtDb.bOM.create({data:{id:crypto.randomUUID(),projectId:receiptProject.id,updatedAt:new Date()}})
 const pr=await debtDb.purchaseRequest.create({data:{id:crypto.randomUUID(),number:'E04-01-'+stamp,projectId:receiptProject.id,supplierId:supplier.id,updatedAt:new Date()}})
 let rowNumber=0
 const part=async(name,article)=>debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:receiptBom.id,rowNumber:++rowNumber,name,article,quantity:10,unit:'шт',price:25,updatedAt:new Date()}})
 const line=async(p,quantity)=>debtDb.purchaseRequestItem.create({data:{id:crypto.randomUUID(),requestId:pr.id,bomItemId:p.id,quantity,price:20,availableQty:1}})
 const url=i=>'/api/purchase-requests/items/'+i.id+'/receive'
 const receiptPayload=i=>({quantityMicros:String(Math.round((i.quantity??1)*1e6)),valueKopecks:String(Math.round((i.quantity??1)*2000))})
 const receive=(i,status=200,headers=managerAuth)=>call(url(i),receiptPayload(i),status,'PATCH',{...headers,'Idempotency-Key':crypto.randomUUID()})
 const race=async items=>Promise.all(items.map(async i=>{
   const res=await fetch(new URL(url(i),base),{method:'PATCH',headers:{...managerAuth,'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(receiptPayload(i))})
   return {status:res.status,body:await res.json()}
 }))
 const movement=async i=>{
   const rows=await debtDb.warehouseTransaction.findMany({where:{purchaseRequestItemId:i.id}})
   assert.ok(rows.length<=1,'Full receipt must not duplicate stock movements')
   return rows[0]??null
 }
 const state=i=>debtDb.purchaseRequestItem.findUnique({where:{id:i.id}})
 const stockFor=p=>debtDb.warehouseItem.findMany({where:{OR:[{name:p.name},{article:p.article}]}})
 const p1=await part('E04 same receipt '+stamp,'E04-a-'+stamp)
 const i1=await line(p1,2.5)
 const initialPart=await part(p1.name,p1.article)
 const initialLine=await line(initialPart,10)
 await receive(initialLine)
 const initialStock=(await stockFor(p1))[0]
 const existing=await debtDb.warehouseItem.update({where:{id:initialStock.id},data:{reservedQty:3,availableQty:7}})
 // SEC-02: both users have procurement access, but neither owns this project.
  // Compare actual and absent IDs, preserving the denied mutation assertions.
  assert.equal(receiptProject.managerId,manager.id)
  assert.notEqual(receiptProject.managerId,otherManager.id)
  assert.notEqual(receiptProject.managerId,supplyUser.id)
  const receiptBefore=await state(i1)
  const absentReceipt={id:crypto.randomUUID()}
  for(const headers of [otherManagerAuth,supplyAuth]){
    const denied=await receive(i1,404,headers)
    const absent=await receive(absentReceipt,404,headers)
    assert.deepEqual(denied,absent)
    assert.deepEqual(denied,{error:'Not found',message:'Закупка или спецификация не найдена.'})
  }
  const receiptInstaller=await createPilotUser('installer','E04 receipt section denial')
  assert.deepEqual(await receive(i1,403,receiptInstaller.headers),await receive(absentReceipt,403,receiptInstaller.headers))
  assert.deepEqual(await receive(i1,401,{}),await receive(absentReceipt,401,{}))
  assert.deepEqual(await state(i1),receiptBefore)
  assert.deepEqual(await debtDb.warehouseItem.findUnique({where:{id:existing.id}}),existing)
 assert.equal((await state(i1)).itemStatus,'ordered');assert.equal(await movement(i1),null)
 const parallel=await race([i1,i1])
 assert.deepEqual(parallel.map(x=>x.status).sort(),[200,409],JSON.stringify(parallel))
 assert.equal((await state(i1)).itemStatus,'received')
 const m1=await movement(i1)
 assert.equal(m1.warehouseItemId,existing.id);assert.equal(m1.projectId,receiptProject.id);assert.equal(m1.bomItemId,p1.id)
 assert.equal(m1.type,'in');assert.equal(m1.quantity,2.5);assert.equal(m1.unitCost,null)
 assert.ok(m1.notes.includes(pr.number))
 const firstReceipt=await debtDb.purchaseItemReceipt.findUniqueOrThrow({where:{warehouseTransactionId:m1.id}})
 assert.equal(firstReceipt.purchaseRequestItemId,i1.id)
 assert.equal(firstReceipt.quantityMicros,2500000n)
 assert.equal(firstReceipt.valueKopecks,5000n)
 assert.equal(m1.createdAt.toISOString().slice(0,7),new Date().toISOString().slice(0,7))
 const after=await debtDb.warehouseItem.findUnique({where:{id:existing.id}})
 assert.equal(after.quantity,12.5);assert.equal(after.availableQty,9.5);assert.equal(after.reservedQty,3)
 await receive(i1,409)
 assert.deepEqual(await debtDb.warehouseItem.findUnique({where:{id:existing.id}}),after)
 assert.equal(await debtDb.warehouseTransaction.count({where:{purchaseRequestItemId:i1.id}}),1)
 // Different lines of the same material may be independently received.
  const p2=await part('E04 new concurrent '+stamp,'E04-b-'+stamp)
  // Same material identity may be supplied by two different BOM lines.
  const p2b=await part(p2.name,p2.article)
  const i2=await line(p2,2),i3=await line(p2b,3)
 assert.deepEqual((await race([i2,i3])).map(x=>x.status),[200,200])
 const cards=await stockFor(p2);assert.equal(cards.length,1);assert.equal(cards[0].quantity,5);assert.equal(cards[0].availableQty,5)
 assert.equal((await movement(i2)).warehouseItemId,cards[0].id);assert.equal((await movement(i3)).warehouseItemId,cards[0].id)
 // Conflicting name/article identities must not select an arbitrary card.
 const p3=await part('E04 ambiguous '+stamp,'E04-c-'+stamp),i4=await line(p3,1)
 await debtDb.warehouseItem.createMany({data:[
   {id:crypto.randomUUID(),name:p3.name,quantity:4,availableQty:4,updatedAt:new Date()},
   {id:crypto.randomUUID(),name:'E04 other '+stamp,article:p3.article,quantity:5,availableQty:5,updatedAt:new Date()}
 ]})
 const ambiguous=await stockFor(p3)
 await receive(i4,409)
 assert.equal((await state(i4)).itemStatus,'ordered');assert.equal(await movement(i4),null)
 assert.deepEqual((await stockFor(p3)).sort((a,b)=>a.id.localeCompare(b.id)),ambiguous.sort((a,b)=>a.id.localeCompare(b.id)))
  // OPS-FIX-01B: quantity<=0 is rejected by the database check constraint, so
  // an invalid row can no longer be manufactured even by a direct fixture.
  const pInvalid=await part('E04 invalid '+stamp,'E04-invalid-'+stamp)
  await assert.rejects(line(pInvalid,0))
  assert.equal(await debtDb.purchaseRequestItem.count({where:{requestId:pr.id,bomItemId:pInvalid.id}}),0)
 // Actual database-trigger failure after the stock row is created/updated.
 const p4=await part('E04 closed '+stamp,'E04-d-'+stamp),i5=await line(p4,4)
 const month=new Date().toISOString().slice(0,7)
 const closed=await financeCall('/api/accounting/periods/close',{period:month,note:'E04 receipt rollback'},201)
 try{
   const error=await receive(i5,409)
   assert.match(error.message,/закрыт/i)
   assert.equal((await state(i5)).itemStatus,'ordered');assert.equal(await movement(i5),null);assert.equal((await stockFor(p4)).length,0)
   const pBlocked=await part(p1.name,p1.article)
   const blockedExisting=await line(pBlocked,1)
   await receive(blockedExisting,409)
   assert.equal((await state(blockedExisting)).itemStatus,'ordered');assert.equal(await movement(blockedExisting),null)
   assert.deepEqual(await debtDb.warehouseItem.findUnique({where:{id:existing.id}}),after)
 }finally{
   await financeCall('/api/accounting/periods/'+closed.id+'/reopen',{reason:'E04 test cleanup'},200)
 }
 await receive(i5,200,auth)
 assert.equal((await state(i5)).itemStatus,'received');assert.equal((await stockFor(p4))[0].quantity,4)
 assert.equal((await movement(i5)).projectId,receiptProject.id)
 console.log('E04-01: same-line race, distinct-line stock identity, RBAC, trace, ambiguity and actual closed-period rollback/retry verified.')
 }

 // UAT-02c.2b SEC-RECEIPT: isolated integration fixtures, not browser business writes.
 {
 const d=await call('/api/deals',{title:'Cross receipt '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 const b=await debtDb.bOM.create({data:{id:crypto.randomUUID(),projectId:p.id,updatedAt:new Date()}})
 let seq=0
 const fixture=async(linked=true,qty=4)=>{
   const n=++seq,name='Cross receipt '+stamp+'-'+n,article='Cross-'+stamp+'-'+n
   const part=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:b.id,rowNumber:n,name,article,quantity:4,price:25,updatedAt:new Date()}})
   const initialPart=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:b.id,rowNumber:1000+n,name,article,quantity:10,price:25,updatedAt:new Date()}})
   const initialRequest=await debtDb.purchaseRequest.create({data:{id:crypto.randomUUID(),number:'Cross-opening-'+stamp+'-'+n,projectId:p.id,supplierId:supplier.id,status:'responded',updatedAt:new Date()}})
   const initialLine=await debtDb.purchaseRequestItem.create({data:{id:crypto.randomUUID(),requestId:initialRequest.id,bomItemId:initialPart.id,quantity:10,price:25}})
   await call('/api/purchase-requests/items/'+initialLine.id+'/receive',{quantityMicros:'10000000',valueKopecks:'25000'},200,'PATCH',{...managerAuth,'Idempotency-Key':crypto.randomUUID()})
   const openedStock=await debtDb.warehouseItem.findFirstOrThrow({where:{article}})
   const stock=await debtDb.warehouseItem.update({where:{id:openedStock.id},data:{reservedQty:3,availableQty:7}})
   const pr=await debtDb.purchaseRequest.create({data:{id:crypto.randomUUID(),number:'Cross-PR-'+stamp+'-'+n,projectId:p.id,supplierId:supplier.id,status:'responded',updatedAt:new Date()}})
   const line=await debtDb.purchaseRequestItem.create({data:{id:crypto.randomUUID(),requestId:pr.id,bomItemId:part.id,quantity:4,price:25}})
   // Preserve a real addressed reservation on the stock card.
   const reservation=await debtDb.warehouseReservation.create({data:{id:crypto.randomUUID(),warehouseItemId:stock.id,purchaseRequestItemId:line.id,projectId:p.id,bomItemId:part.id,quantity:3,remaining:3}})
   const createBill=async(link=linked)=> {
     const bill=await debtDb.invoice.create({data:{id:crypto.randomUUID(),number:'Cross-INV-'+stamp+'-'+n,projectId:p.id,supplierId:supplier.id,purchaseRequestId:link?pr.id:null,status:'approved',totalAmount:qty*25,updatedAt:new Date(),InvoiceItem:{create:{id:crypto.randomUUID(),name,quantity:qty,price:25,bomItemId:part.id,isMatch:true}}},include:{InvoiceItem:true}})
     const delivery=await call('/api/deliveries',{projectId:p.id,supplierId:supplier.id,invoiceId:bill.id},201,'POST',managerAuth)
     return {bill,delivery}
   }
   return {part,stock,pr,line,reservation,createBill}
 }
 const direct=x=>'/api/purchase-requests/items/'+x.line.id+'/receive'
 const directPayload={quantityMicros:'4000000',valueKopecks:'10000'}
 const directCall=(x,status)=>call(direct(x),directPayload,status,'PATCH',{...managerAuth,'Idempotency-Key':crypto.randomUUID()})
 const delivered=x=>'/api/deliveries/'+x.delivery.id+'/status'
 const snapshot=async x=>({stock:await debtDb.warehouseItem.findUnique({where:{id:x.stock.id}}),reserve:await debtDb.warehouseReservation.findUnique({where:{id:x.reservation.id}}),line:await debtDb.purchaseRequestItem.findUnique({where:{id:x.line.id}}),pr:await debtDb.purchaseRequest.findUnique({where:{id:x.pr.id}}),moves:await debtDb.warehouseTransaction.findMany({where:{purchaseRequestItemId:x.line.id},orderBy:{id:'asc'}})})
 const patch=async(url,body)=>{const r=await fetch(new URL(url,base),{method:'PATCH',headers:{...managerAuth,'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(url.endsWith('/receive')?directPayload:body)});return {status:r.status,body:await r.json()}}
 const x=await fixture(),ship=await x.createBill(),before=await snapshot(x)
 // Negative-only API security probes. The successful manual invoice is
 // created through the browser in crm-uat, not via a fixture.
 const payload={projectId:p.id,supplierId:supplier.id,purchaseRequestId:x.pr.id,items:[{name:x.part.name,quantity:4,price:25}]}
 const invoiceCount=await debtDb.invoice.count({where:{projectId:p.id}})
 const rejectLink=async(data,headers,status)=>{
   const response=await fetch(new URL('/api/invoices',base),{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(data)})
   const body=await response.json()
   assert.equal(response.status,status,JSON.stringify(body));assert.equal(Object.hasOwn(body,'data'),false)
   return body
 }
 for(const headers of [auth,managerAuth]){
   const additional=await call('/api/invoices',{...payload,items:[{...payload.items[0],quantity:1}]},201,'POST',headers)
   assert.equal(additional.purchaseRequestId,x.pr.id)
   assert.equal(additional.totalAmount,25)
   await call('/api/invoices/'+additional.id,undefined,200,'DELETE',headers)
   const missing=await rejectLink({...payload,purchaseRequestId:crypto.randomUUID()},headers,404)
   assert.deepEqual(await rejectLink({...payload,supplierId:bodySupplier.id},headers,404),missing)
   assert.deepEqual(await rejectLink({...payload,projectId:project.id},headers,404),missing)
 }
 await rejectLink(payload,otherManagerAuth,404)
 assert.equal(await debtDb.invoice.count({where:{projectId:p.id}}),invoiceCount)
 assert.deepEqual(await snapshot(x),before)
 console.log('INVOICE-LINK: additional partial draft allowed; wrong supplier/project, missing PR and foreign actor rejected; no stock changes.')
 await directCall(x,409)
 assert.deepEqual(await snapshot(x),before)
 const race=await Promise.all([patch(direct(x),{}),patch(delivered(ship),{status:'delivered'}),patch(delivered(ship),{status:'delivered'}),patch(direct(x),{})])
 assert.equal(race[0].status,409,JSON.stringify(race));assert.equal(race[3].status,409,JSON.stringify(race))
 assert.deepEqual([race[1].status,race[2].status].sort(),[200,409],JSON.stringify(race))
 const after=await snapshot(x)
 assert.equal(after.stock.quantity,14);assert.equal(after.stock.availableQty,11);assert.equal(after.stock.reservedQty,3)
 assert.deepEqual(after.reserve,before.reserve);assert.equal(after.line.itemStatus,'received');assert.equal(after.pr.status,'closed')
 assert.equal(after.moves.length,1);assert.equal(after.moves[0].purchaseRequestItemId,x.line.id);assert.equal(after.moves[0].deliveryId,ship.delivery.id);assert.equal(after.moves[0].deliveryInvoiceItemId,ship.bill.InvoiceItem[0].id);assert.equal(after.moves[0].quantity,4)
 await directCall(x,409);await call(delivered(ship),{status:'delivered'},409,'PATCH',managerAuth)
 assert.deepEqual(await snapshot(x),after)
 // Reverse ordering: legacy direct receipt first, linked invoice later.
 const y=await fixture()
 await directCall(y,200)
 const later=await y.createBill(),yBefore=await snapshot(y)
 await call(delivered(later),{status:'delivered'},409,'PATCH',managerAuth)
 assert.deepEqual(await snapshot(y),yBefore);assert.equal((await debtDb.delivery.findUnique({where:{id:later.delivery.id}})).status,'pending')
 // An unlinked ambiguous invoice cannot post. A linked partial invoice can.
 const z=await fixture(false,4),doc=await z.createBill(),saved=await snapshot(z)
 await directCall(z,409);await call(delivered(doc),{status:'delivered'},409,'PATCH',managerAuth)
 assert.deepEqual(await snapshot(z),saved);assert.equal((await debtDb.delivery.findUnique({where:{id:doc.delivery.id}})).status,'pending')
 const partial=await fixture(true,3),partialDoc=await partial.createBill()
 await directCall(partial,409)
 await call(delivered(partialDoc),{status:'delivered'},200,'PATCH',managerAuth)
 const partialAfter=await snapshot(partial)
 assert.equal(partialAfter.stock.quantity,13)
 assert.equal(partialAfter.stock.reservedQty,3)
 assert.equal(partialAfter.line.receivedQuantityMicros,3000000n)
 assert.equal(partialAfter.moves.length,1)
 assert.equal(partialAfter.moves[0].quantity,3)
 console.log('SEC-RECEIPT: linked receipt, cross-path race, repeat refusal, reverse order, unlinked ambiguity and linked partial quantity verified.')
 }

 // SEC-WAREHOUSE-01: shared physical stock, scoped project history.
 {
 const name='Warehouse scope '+stamp,article='SEC-WH-'+stamp
 const w=await debtDb.warehouseItem.create({data:{id:crypto.randomUUID(),name,article,quantity:12,reservedQty:3,availableQty:9,updatedAt:new Date()}})
 const projectFixture=async(owner,label)=>debtDb.project.create({data:{id:crypto.randomUUID(),externalNumber:'SEC-WH-'+stamp+'-'+label,name:'Scope '+label,managerId:owner,updatedAt:new Date()}})
 const own=await projectFixture(manager.id,'own'),other=await projectFixture(otherManager.id,'foreign')
 const deleted=await projectFixture(manager.id,'deleted')
 const archivedBom=await debtDb.bOM.create({data:{id:crypto.randomUUID(),projectId:deleted.id,updatedAt:new Date()}})
 const archivedPart=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:archivedBom.id,rowNumber:1,name,article,quantity:1,price:25,updatedAt:new Date()}})
 const b=await debtDb.bOM.create({data:{id:crypto.randomUUID(),projectId:other.id,updatedAt:new Date()}})
 const part=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:b.id,rowNumber:1,name,article,quantity:1,price:25,updatedAt:new Date()}})
 const movement=async(data)=>debtDb.warehouseTransaction.create({data:{id:crypto.randomUUID(),warehouseItemId:w.id,type:'in',quantity:1,...data}})
 const common=await movement({notes:'general free text '+other.id})
 const a=await movement({projectId:own.id,notes:'own '+own.id})
 const z=await movement({projectId:other.id,bomItemId:part.id,notes:'foreign '+other.id})
 const legacy=await movement({bomItemId:part.id,notes:'legacy '+other.id})
 const orphan=await movement({deliveryId:crypto.randomUUID(),notes:'orphan '+other.id})
 // Legacy BOM-only movement may outlive its archived project. The
 // active-financial-project trigger prohibits a direct association to an
 // already archived project, so exercise that guard rather than bypass it.
 const removed=await movement({bomItemId:archivedPart.id,notes:'deleted '+deleted.id})
 await debtDb.project.update({where:{id:deleted.id},data:{deletedAt:new Date()}})
 // Prisma maps SQLSTATE 23503 raised by the active-project trigger to
 // P2003, hiding the trigger's text. Verify the actual invariant instead
 // of matching a driver-dependent error message.
 const archived=await debtDb.project.findUniqueOrThrow({where:{id:deleted.id}})
 assert.ok(archived.deletedAt);assert.equal(archived.managerId,manager.id)
 const archiveStockBefore=await debtDb.warehouseItem.findUniqueOrThrow({where:{id:w.id}})
 const archiveMovesBefore=await debtDb.warehouseTransaction.findMany({where:{warehouseItemId:w.id},orderBy:{id:'asc'}})
 const rejectedId=crypto.randomUUID()
 await assert.rejects(
   movement({id:rejectedId,projectId:deleted.id,notes:'prohibited'}),
   error=>error?.code==='P2003'
 )
 assert.equal(await debtDb.warehouseTransaction.findUnique({where:{id:rejectedId}}),null)
 assert.deepEqual(await debtDb.warehouseTransaction.findMany({where:{warehouseItemId:w.id},orderBy:{id:'asc'}}),archiveMovesBefore)
 assert.deepEqual(await debtDb.warehouseItem.findUniqueOrThrow({where:{id:w.id}}),archiveStockBefore)
 assert.deepEqual(await debtDb.project.findUniqueOrThrow({where:{id:deleted.id}}),archived)
 // Conflicting direct and BOM scope must not disclose a foreign BOM.
 const mixed=await movement({projectId:own.id,bomItemId:part.id,notes:'mixed '+other.id})
 const root='/api/warehouse/'+w.id
 const missing='/api/warehouse/'+crypto.randomUUID()
 const director=await createPilotUser('director','Warehouse scope director')
 const tech=await createPilotUser('technologist','Warehouse scope technologist')
 const installer=await createPilotUser('installer','Warehouse scope installer')
 const keeper=await createPilotUser('storekeeper','Warehouse scope keeper')
 const cases=[
   ['admin',auth,[common.id,a.id,z.id,legacy.id,mixed.id],false],
   ['director',director.headers,[common.id,a.id,z.id,legacy.id,mixed.id],false],
   ['manager_designer',managerAuth,[common.id,a.id],true],
   ['technologist',tech.headers,[common.id,a.id,z.id,legacy.id,mixed.id],false],
   ['supply',supplyAuth,[common.id,a.id,z.id,legacy.id,mixed.id],false],
   ['installer',installer.headers,null,true],
   ['accountant',accountantAuth,[common.id,a.id,z.id,legacy.id,mixed.id],false],
   ['storekeeper',keeper.headers,[common.id],true],
   ['foreign_manager',otherManagerAuth,[common.id,z.id,legacy.id],true],
 ]
 const evidence=[]
 for(const [role,headers,ids,restricted] of cases){
   const status=ids?200:403
   const list=await call('/api/warehouse?search='+encodeURIComponent(article),undefined,status,'GET',headers)
   if(ids){assert.equal(list.length,1);assert.equal(list[0].id,w.id);assert.equal(list[0].quantity,12);assert.equal(list[0].reservedQty,3);assert.equal(list[0].availableQty,9);assert.equal(Object.hasOwn(list[0],'WarehouseTransaction'),false)}
   const detail=await call(root,undefined,status,'GET',headers)
   const absent=await call(missing,undefined,ids?404:403,'GET',headers)
   if(!ids){assert.deepEqual(detail,absent);assert.equal(Object.hasOwn(detail,'data'),false)}
   else{
     assert.equal(detail.id,w.id);assert.equal(detail.quantity,12);assert.equal(detail.reservedQty,3);assert.equal(detail.availableQty,9)
     assert.deepEqual(detail.transactions,detail.WarehouseTransaction)
     assert.deepEqual(detail.transactions.map(t=>t.id).sort(),[...ids].sort(),role)
     assert.equal(detail.transactions.find(t=>t.id===common.id).notes,restricted?null:common.notes)
     const raw=JSON.stringify(detail)
     for(const hidden of [orphan,removed,...(role==='manager_designer'?[z,legacy,mixed]:role==='foreign_manager'?[a,mixed]:role==='storekeeper'?[a,z,legacy,mixed]:[])])assert.equal(raw.includes(hidden.id),false,role)
     if(role==='manager_designer'||role==='storekeeper')assert.equal(raw.includes(other.id),false,role)
     if(role==='foreign_manager'||role==='storekeeper')assert.equal(raw.includes(own.id),false,role)
   }
   evidence.push({role,listStatus:status,detailStatus:status,missingStatus:ids?404:403,expectedHistory:ids?.length??0,actualHistory:detail.transactions?.length??0})
 }
 await call(root,undefined,401,'GET',{});await call('/api/warehouse',undefined,401,'GET',{})
 assert.equal(await debtDb.warehouseTransaction.count({where:{warehouseItemId:w.id}}),7)
 assert.deepEqual(await debtDb.warehouseItem.findUnique({where:{id:w.id}}),w)
 console.log('SEC-WAREHOUSE-01 '+JSON.stringify(evidence))
 }

 // E04-02: addressed reservation lifecycle on real HTTP and PostgreSQL.
 {
 const d=await call('/api/deals',{title:'E04 reserve '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 // OPS-FIX-01B: creating requests is allowed only against a locked BOM.
 const b=await debtDb.bOM.create({data:{id:crypto.randomUUID(),projectId:p.id,status:'locked',updatedAt:new Date()}})
 const name='E04 reservation '+stamp,article='E04-R-'+stamp
  // OPS-FIX-01B: several live requests allocate the same BOM item; keep demand
  // above the sum exercised below (stock capacity still drives the old asserts).
  const part=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:b.id,rowNumber:1,name,article,quantity:100,price:25,updatedAt:new Date()}})
  const other=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:b.id,rowNumber:2,name,article,quantity:100,price:25,updatedAt:new Date()}})
 const stock=await supplyCall('/api/warehouse',{name,article,quantity:10},201)
 const root='/api/warehouse/'+stock.id+'/transactions'
  const create=(part,qty,number,status=201)=>call('/api/purchase-requests',{projectId:p.id,supplierId:supplier.id,number,idempotencyKey:'smoke-E04-res-'+number+'-'+stamp,items:[{bomItemId:part.id,quantity:10,warehouseReservation:{warehouseItemId:stock.id,quantity:qty}}]},status,'POST',auth)
 const balances=async()=>{const x=await debtDb.warehouseItem.findUnique({where:{id:stock.id}});return [x.quantity,x.reservedQty,x.availableQty]}
 const count=()=>debtDb.purchaseRequest.count({where:{projectId:p.id}})
 await create(part,-1,'E04-negative-'+stamp,400);assert.equal(await count(),0)
 const first=await create(part,6,'E04-first-'+stamp)
 const line=first.PurchaseRequestItem[0]
  assert.equal(line.receivedQuantityMicros,'0')
  assert.equal(line.receivedValueKopecks,'0')
  assert.deepEqual(await create(part,6,'E04-first-'+stamp),first)
  const firstDetails=await call('/api/purchase-requests/'+first.id)
  assert.equal(firstDetails.items[0].receivedQuantityMicros,'0')
  assert.equal(firstDetails.items[0].receivedValueKopecks,'0')
 assert.deepEqual(await balances(),[10,6,4])
 const reservation=await debtDb.warehouseReservation.findUnique({where:{purchaseRequestItemId:line.id}})
 assert.equal(reservation.projectId,p.id);assert.equal(reservation.bomItemId,part.id);assert.equal(reservation.remaining,6)
 const trace=await debtDb.warehouseTransaction.findMany({where:{reservationId:reservation.id}})
 assert.equal(trace.length,1);assert.equal(trace[0].type,'reserve');assert.equal(trace[0].quantity,6);assert.equal(trace[0].projectId,p.id)
 await create(other,5,'E04-over-'+stamp,409);assert.equal(await count(),1)
 await supplyCall(root,{type:'release',quantity:1,idempotencyKey:'smoke-e04-release-address-only-'+stamp},400)
 await call(root,{type:'out',quantity:5,bomItemId:other.id,idempotencyKey:'smoke-e04-over-plan-'+stamp},400,'POST',auth)
 assert.deepEqual(await balances(),[10,6,4])
 const candidates=await Promise.all([0,1].map(async n=>{
    const res=await fetch(new URL('/api/purchase-requests',base),{method:'POST',headers:{...auth,'content-type':'application/json'},body:JSON.stringify({projectId:p.id,supplierId:supplier.id,number:'E04-race-'+stamp+'-'+n,idempotencyKey:'smoke-E04-race-'+stamp+'-'+n,items:[{bomItemId:other.id,quantity:10,warehouseReservation:{warehouseItemId:stock.id,quantity:3}}]})})
   return {status:res.status,json:await res.json()}
 }))
 assert.deepEqual(candidates.map(x=>x.status).sort(),[201,409],JSON.stringify(candidates))
 assert.deepEqual(await balances(),[10,9,1]);assert.equal(await count(),2)
 const second=candidates.find(x=>x.status===201).json.data
 const secondLine=second.PurchaseRequestItem[0]
 const secondReservation=await debtDb.warehouseReservation.findUnique({where:{purchaseRequestItemId:secondLine.id}})
 const cancel='/api/purchase-requests/items/'+secondLine.id+'/reservation'
 assert.deepEqual(await call(cancel,undefined,404,'DELETE',otherManagerAuth),await call('/api/purchase-requests/items/'+crypto.randomUUID()+'/reservation',undefined,404,'DELETE',otherManagerAuth))
  assert.deepEqual(await balances(),[10,9,1])
  assert.deepEqual(await debtDb.warehouseReservation.findUnique({where:{id:secondReservation.id}}),secondReservation)
 const month=new Date().toISOString().slice(0,7)
 const closed=await financeCall('/api/accounting/periods/close',{period:month,note:'E04 reservation issue rollback'},201)
 try{
    await call(root,{type:'out',quantity:4,bomItemId:part.id,idempotencyKey:'smoke-e04-closed-'+stamp},409,'POST',auth)
   assert.deepEqual(await balances(),[10,9,1])
   assert.equal((await debtDb.warehouseReservation.findUnique({where:{id:reservation.id}})).remaining,6)
 }finally{await financeCall('/api/accounting/periods/'+closed.id+'/reopen',{reason:'E04 reservation cleanup'},200)}
 await call(root,{type:'out',quantity:7,bomItemId:part.id,idempotencyKey:'smoke-e04-issue-'+stamp},201,'POST',auth)
 assert.deepEqual(await balances(),[3,3,0])
 assert.equal((await debtDb.warehouseReservation.findUnique({where:{id:reservation.id}})).remaining,0)
 assert.equal((await debtDb.warehouseReservation.findUnique({where:{id:secondReservation.id}})).remaining,3)
 await call(cancel,undefined,200,'DELETE',managerAuth)
 await call(cancel,undefined,200,'DELETE',managerAuth)
 assert.deepEqual(await balances(),[3,0,3])
 assert.equal(await debtDb.warehouseTransaction.count({where:{reservationId:secondReservation.id,type:'release'}}),1)
 // Existing cancellation and deletion routes must release exactly their own residual.
 const cancelPR=await create(part,1,'E04-cancel-pr-'+stamp)
 const deletePR=await create(other,1,'E04-delete-pr-'+stamp)
 const deleteLinePR=await create(other,1,'E04-delete-line-'+stamp)
 assert.deepEqual(await balances(),[3,3,0])
 const cancelUrl='/api/purchase-requests/'+cancelPR.id+'/status'
 assert.deepEqual(await call(cancelUrl,{status:'cancelled'},404,'PATCH',otherManagerAuth),await call('/api/purchase-requests/'+crypto.randomUUID()+'/status',{status:'cancelled'},404,'PATCH',otherManagerAuth))
  assert.deepEqual(await balances(),[3,3,0])
 const cancelled=await Promise.all([0,1].map(()=>call(cancelUrl,{status:'cancelled'},200,'PATCH',managerAuth)))
 assert.ok(cancelled.every(x=>x.status==='cancelled'))
 assert.deepEqual(await balances(),[3,2,1])
 const deleteUrl='/api/purchase-requests/'+deletePR.id
 assert.deepEqual(await call(deleteUrl,undefined,404,'DELETE',otherManagerAuth),await call('/api/purchase-requests/'+crypto.randomUUID(),undefined,404,'DELETE',otherManagerAuth))
  assert.deepEqual(await balances(),[3,2,1])
 await call(deleteUrl,undefined,200,'DELETE',managerAuth)
 assert.deepEqual(await balances(),[3,1,2])
 const lineUrl='/api/purchase-requests/items/'+deleteLinePR.PurchaseRequestItem[0].id
 assert.deepEqual(await call(lineUrl,undefined,404,'DELETE',otherManagerAuth),await call('/api/purchase-requests/items/'+crypto.randomUUID(),undefined,404,'DELETE',otherManagerAuth))
  assert.deepEqual(await balances(),[3,1,2])
 await call(lineUrl,undefined,200,'DELETE',managerAuth)
 assert.deepEqual(await balances(),[3,0,3])
 for(const pr of [cancelPR,deletePR,deleteLinePR]){
   const r=await debtDb.warehouseReservation.findUnique({where:{purchaseRequestItemId:pr.PurchaseRequestItem[0].id}})
   assert.equal(r.remaining,0)
   assert.equal(await debtDb.warehouseTransaction.count({where:{reservationId:r.id,type:'release'}}),1)
 }
 // Force a late failure after release, prove atomic rollback for both parent
 // cancellation/deletion and child deletion without touching production.
 const rollbackPR=await create(part,2,'E04-rollback-'+stamp)
 const rollbackLine=rollbackPR.PurchaseRequestItem[0]
 const rollbackReservation=await debtDb.warehouseReservation.findUnique({where:{purchaseRequestItemId:rollbackLine.id}})
 const rollbackBalance=await balances()
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e04_abort_pr() RETURNS trigger LANGUAGE plpgsql AS $e04$ BEGIN IF OLD.number LIKE 'E04-rollback-%' THEN RAISE EXCEPTION 'E04_TEST_ABORT'; END IF; IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END; $e04$`)
 try{
   await debtDb.$executeRawUnsafe('CREATE TRIGGER e04_abort_pr BEFORE UPDATE OR DELETE ON "PurchaseRequest" FOR EACH ROW EXECUTE FUNCTION e04_abort_pr()')
   await call('/api/purchase-requests/'+rollbackPR.id+'/status',{status:'cancelled'},500,'PATCH',managerAuth)
   await call('/api/purchase-requests/'+rollbackPR.id,undefined,500,'DELETE',managerAuth)
   assert.deepEqual(await balances(),rollbackBalance)
   assert.equal((await debtDb.purchaseRequest.findUnique({where:{id:rollbackPR.id}})).status,'draft')
   assert.equal((await debtDb.warehouseReservation.findUnique({where:{id:rollbackReservation.id}})).remaining,2)
   assert.equal(await debtDb.warehouseTransaction.count({where:{reservationId:rollbackReservation.id,type:'release'}}),0)
 }finally{
   await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e04_abort_pr ON "PurchaseRequest"')
   await debtDb.$executeRawUnsafe('DROP FUNCTION e04_abort_pr()')
 }
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e04_abort_line() RETURNS trigger LANGUAGE plpgsql AS $e04$ BEGIN IF OLD.id = '${rollbackLine.id}' THEN RAISE EXCEPTION 'E04_TEST_ABORT'; END IF; RETURN OLD; END; $e04$`)
 try{
   await debtDb.$executeRawUnsafe('CREATE TRIGGER e04_abort_line BEFORE DELETE ON "PurchaseRequestItem" FOR EACH ROW EXECUTE FUNCTION e04_abort_line()')
   await call('/api/purchase-requests/items/'+rollbackLine.id,undefined,500,'DELETE',managerAuth)
   assert.deepEqual(await balances(),rollbackBalance)
   assert.equal((await debtDb.warehouseReservation.findUnique({where:{id:rollbackReservation.id}})).remaining,2)
   assert.equal(await debtDb.warehouseTransaction.count({where:{reservationId:rollbackReservation.id,type:'release'}}),0)
 }finally{
   await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e04_abort_line ON "PurchaseRequestItem"')
   await debtDb.$executeRawUnsafe('DROP FUNCTION e04_abort_line()')
 }
 await call('/api/purchase-requests/'+rollbackPR.id,undefined,200,'DELETE',managerAuth)
 assert.deepEqual(await balances(),[3,0,3])
 console.log('E04-02: positive addressed reservation, atomic PR rollback, concurrent over-reserve rejection, foreign stock protection, closed-period issue rollback, own consumption and replay-safe cancellation verified.')
 }


 // UAT-02d.2a: isolated integration fixtures for cross-card issue race and
 // shortage. Successful business issues in the kitchen UAT remain UI-only.
 {
 // OPS-FIX-02: non-empty article is unique across stock cards. This legacy
 // cross-card race fixture represents an unbarcoded nomenclature (nullable
 // article); cards match the BOM row by name, as the repository specifies.
 const name='Issue race '+stamp,article=null
 const deal=await call('/api/deals',{title:name,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p}=await call('/api/deals/'+deal.id+'/convert-to-project',{},201,'POST',managerAuth)
 const b=await debtDb.bOM.create({data:{id:crypto.randomUUID(),projectId:p.id,updatedAt:new Date()}})
 const part=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:b.id,rowNumber:1,name,article,quantity:5,price:25,updatedAt:new Date()}})
 const shortagePart=await debtDb.bOMItem.create({data:{id:crypto.randomUUID(),bomId:b.id,rowNumber:2,name,article,quantity:10,price:25,updatedAt:new Date()}})
 const cards=await Promise.all([0,1].map(()=>debtDb.warehouseItem.create({data:{id:crypto.randomUUID(),name,article,quantity:4,reservedQty:0,availableQty:4,updatedAt:new Date()}})))
 const ids=cards.map(c=>c.id)
 const snapshot=async()=>({
  cards:await debtDb.warehouseItem.findMany({where:{id:{in:ids}},orderBy:{id:'asc'}}),
  moves:await debtDb.warehouseTransaction.findMany({where:{warehouseItemId:{in:ids}},orderBy:{id:'asc'}}),
  reservations:await debtDb.warehouseReservation.findMany({where:{warehouseItemId:{in:ids}},orderBy:{id:'asc'}})
 })
 let issueSeq=0
 const issue=async(card,bomItemId,quantity)=>{
  const response=await fetch(new URL('/api/warehouse/'+card.id+'/transactions',base),{method:'POST',headers:{...managerAuth,'content-type':'application/json'},body:JSON.stringify({type:'out',quantity,bomItemId,idempotencyKey:'smoke-issue-race-'+stamp+'-'+(issueSeq++)})})
  return {status:response.status,body:await response.json()}
 }
 const before=await snapshot()
 const shortage=await issue(cards[0],shortagePart.id,5)
 assert.equal(shortage.status,400,JSON.stringify(shortage))
 assert.match(shortage.body.message,/Insufficient available stock/)
 assert.deepEqual(await snapshot(),before)
 const race=await Promise.all(cards.map(card=>issue(card,part.id,4)))
 assert.deepEqual(race.map(r=>r.status).sort(),[201,409],JSON.stringify(race))
 const after=await snapshot()
 assert.equal(after.moves.length,1);assert.equal(after.moves[0].quantity,4);assert.equal(after.moves[0].bomItemId,part.id);assert.equal(Number(after.moves[0].unitCost),25)
 assert.equal(after.cards.reduce((n,c)=>n+c.quantity,0),4)
 assert.equal(after.cards.reduce((n,c)=>n+c.availableQty,0),4)
 assert.deepEqual(after.reservations,before.reservations)
 assert.ok(after.cards.every(c=>c.reservedQty===0))
 const remaining=after.cards.find(c=>c.quantity===4)
 const cap=await issue(remaining,part.id,2)
 assert.equal(cap.status,409,JSON.stringify(cap));assert.deepEqual(await snapshot(),after)
 const partial=await issue(remaining,part.id,1)
 assert.equal(partial.status,201,JSON.stringify(partial))
 const final=await snapshot()
 assert.equal(final.moves.reduce((n,m)=>n+m.quantity,0),5);assert.equal(final.cards.reduce((n,c)=>n+c.quantity,0),3)
 const replay=await issue(remaining,part.id,1)
 assert.equal(replay.status,409);assert.deepEqual(await snapshot(),final)
 console.log('UAT-02d.2a: shortage unchanged, cross-card 4+4 race one success, partial remaining 1, total 5, replay 409 with 3 units still stocked.')
 }

 // E04-03: transactional BOM lifecycle and real PostgreSQL obligation checks.
 {
 const make=async(label)=>{
   const d=await call('/api/deals',{title:'E04 BOM '+label+' '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
   const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
   const b=await call('/api/bom',{projectId:p.id,items:[{name:'E04 BOM part '+label+' '+stamp,quantity:2,price:25,unit:'шт',rowNumber:1}]},201,'POST',managerAuth)
   return {p,b,i:b.items[0],root:'/api/bom/'+b.id,item:'/api/bom/items/'+b.items[0].id}
 }
 const clean=await make('clean')
 // Scoped BOM denial must conceal existence for owner-only roles.
 const bomSnapshot=async()=>({
   bom:await debtDb.bOM.findUnique({where:{id:clean.b.id}}),
   items:await debtDb.bOMItem.findMany({where:{bomId:clean.b.id},orderBy:{id:'asc'}})
 })
 const pristine=await bomSnapshot()
 const missingBom='/api/bom/'+crypto.randomUUID()
 const missingItem='/api/bom/items/'+crypto.randomUUID()
 const missingProject=crypto.randomUUID()
 for(const [method,actual,absent,body] of [
   ['GET','/api/bom?projectId='+clean.p.id,'/api/bom?projectId='+missingProject,undefined],
   ['GET',clean.root,missingBom,undefined],
   ['GET',clean.root+'/items',missingBom+'/items',undefined],
   ['GET',clean.item,missingItem,undefined],
   ['POST',clean.root+'/lock',missingBom+'/lock',{}],
   ['POST',clean.root+'/unlock',missingBom+'/unlock',{}],
   ['PATCH',clean.root,missingBom,{status:'locked'}],
   ['POST',clean.root+'/items',missingBom+'/items',{items:[{name:'foreign add',quantity:1}]}],
   ['PATCH',clean.item,missingItem,{name:'foreign edit'}],
   ['DELETE',clean.item,missingItem,undefined],
   ['DELETE',clean.root,missingBom,undefined],
   ['POST','/api/bom','/api/bom',{projectId:clean.p.id,items:[]}]
 ]){
   const request=async(url,payload)=>{
     const response=await fetch(new URL(url,base),{method,headers:{...otherManagerAuth,'content-type':'application/json'},...(payload===undefined?{}:{body:JSON.stringify(payload)})})
     const json=await response.json()
     assert.equal(response.status,404,method+' '+url+' '+JSON.stringify(json))
     assert.equal(Object.hasOwn(json,'data'),false)
     return json
   }
   const foreign=await request(actual,body)
   const missing=await request(absent,method==='POST'&&actual==='/api/bom'?{projectId:missingProject,items:[]}:body)
   assert.deepEqual(foreign,missing,method+' '+actual+' existence leak')
   assert.deepEqual(await bomSnapshot(),pristine,method+' '+actual+' unexpectedly mutated BOM')
 }
 // Keep positive reads and role-wide denials explicit.
 for(const headers of [managerAuth,auth,supplyAuth,accountantAuth]){
   assert.equal((await call(clean.root,undefined,200,'GET',headers)).id,clean.b.id)
   assert.equal((await call(clean.item,undefined,200,'GET',headers)).id,clean.i.id)
 }
 for(const target of [clean.item,missingItem]){
   await call(target,{name:'accountant edit'},403,'PATCH',accountantAuth)
   await call(target,undefined,403,'DELETE',accountantAuth)
 }
 assert.deepEqual(await bomSnapshot(),pristine)
 console.log('E04-03 scope: 12 foreign/missing pairs with identical 404 and unchanged DB; 8 positive reads; 4 accountant denials.')
 await call(clean.root,{status:'locked'},409,'PATCH',managerAuth)
 await call(clean.root+'/lock',{},200,'POST',managerAuth)
 const locked=await debtDb.bOM.findUnique({where:{id:clean.b.id}})
 await call(clean.root+'/lock',{},200,'POST',managerAuth)
 assert.deepEqual(await debtDb.bOM.findUnique({where:{id:clean.b.id}}),locked)
 await call(clean.root,{status:'draft'},409,'PATCH',managerAuth)
 await call(clean.item,{quantity:9},409,'PATCH',managerAuth)
 await call(clean.root+'/items',{items:[{name:'blocked',quantity:1}]},409,'POST',managerAuth)
 await call(clean.item,undefined,409,'DELETE',managerAuth)
 await call(clean.root,undefined,409,'DELETE',managerAuth)
 await call(clean.root+'/unlock',{},200,'POST',managerAuth)
 const draft=await debtDb.bOM.findUnique({where:{id:clean.b.id}})
 await call(clean.root+'/unlock',{},200,'POST',managerAuth)
 assert.deepEqual(await debtDb.bOM.findUnique({where:{id:clean.b.id}}),draft)
 await call(clean.item,{quantity:3},200,'PATCH',managerAuth)
 await call(clean.root+'/items',{items:[{name:'safe add',quantity:1}]},201,'POST',managerAuth)
 await call(clean.item,undefined,200,'DELETE',managerAuth)
 await call(clean.root,undefined,200,'DELETE',managerAuth)
 assert.equal(await debtDb.bOM.findUnique({where:{id:clean.b.id}}),null)
 for(const kind of ['pr','reservation','movement','invoice']){
   const x=await make(kind)
   if(kind==='pr'){
     await debtDb.purchaseRequest.create({data:{id:crypto.randomUUID(),projectId:x.p.id,supplierId:supplier.id,number:'E04-BOM-'+stamp,updatedAt:new Date(),PurchaseRequestItem:{create:{id:crypto.randomUUID(),bomItemId:x.i.id,quantity:1}}}})
   }else if(kind==='invoice'){
     await debtDb.invoice.create({data:{id:crypto.randomUUID(),number:'E04-BOM-INV-'+stamp,projectId:x.p.id,supplierId:supplier.id,totalAmount:25,updatedAt:new Date(),InvoiceItem:{create:{id:crypto.randomUUID(),bomItemId:x.i.id,name:x.i.name,quantity:1,price:25,totalPrice:25}}}})
   }else{
     const w=await supplyCall('/api/warehouse',{name:x.i.name,quantity:10},201)
     if(kind==='reservation')await debtDb.warehouseReservation.create({data:{id:crypto.randomUUID(),purchaseRequestItemId:crypto.randomUUID(),warehouseItemId:w.id,projectId:x.p.id,bomItemId:x.i.id,quantity:1,remaining:0}})
     else await debtDb.warehouseTransaction.create({data:{id:crypto.randomUUID(),warehouseItemId:w.id,projectId:x.p.id,bomItemId:x.i.id,type:'in',quantity:1}})
   }
   const before=await debtDb.bOMItem.findUnique({where:{id:x.i.id}})
   await call(x.item,{quantity:99},409,'PATCH',managerAuth)
   await call(x.root+'/items',{items:[{name:'blocked used',quantity:1}]},409,'POST',managerAuth)
   await call(x.item,undefined,409,'DELETE',managerAuth)
   await call(x.root,undefined,409,'DELETE',managerAuth)
   await call(x.root+'/lock',{},200,'POST',managerAuth)
   await call(x.root+'/unlock',{},409,'POST',managerAuth)
   assert.equal((await debtDb.bOM.findUnique({where:{id:x.b.id}})).status,'locked')
   assert.deepEqual(await debtDb.bOMItem.findUnique({where:{id:x.i.id}}),before)
 }
 // Hold the real BOM row lock, queue HTTP mutations, then commit locked status.
 for(const op of ['edit','add','delete']){
   const x=await make('race-'+op)
   let pending
   await debtDb.$transaction(async tx=>{
     await tx.$queryRaw`SELECT id FROM "BOM" WHERE id=${x.b.id} FOR UPDATE`
     const url=op==='add'?x.root+'/items':x.item
     const method=op==='add'?'POST':op==='edit'?'PATCH':'DELETE'
     const body=op==='add'?{items:[{name:'race add',quantity:1}]}:op==='edit'?{quantity:77}:undefined
     pending=fetch(new URL(url,base),{method,headers:{...managerAuth,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})})
     await new Promise(resolve=>setTimeout(resolve,150))
     await tx.bOM.update({where:{id:x.b.id},data:{status:'locked',updatedAt:new Date()}})
   })
   const response=await pending
   assert.equal(response.status,409,await response.text())
   assert.equal((await debtDb.bOM.findUnique({where:{id:x.b.id}})).status,'locked')
   const rows=await debtDb.bOMItem.findMany({where:{bomId:x.b.id}})
   assert.equal(rows.length,1);assert.equal(rows[0].quantity,2)
 }
 console.log('E04-03: locked and used BOM mutation rejection, four independent obligation types, ownership, safe draft deletion and concurrent lock/edit/add/delete verified.')
 }

 // E04-04: authorization and transactional log-based mail.
 {
 const d=await call('/api/deals',{title:'E04 mail '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 const b=await call('/api/bom',{projectId:p.id,items:[{name:'Mail material',quantity:6,price:25,supplierId:supplier.id}]},201,'POST',managerAuth)
 await call('/api/bom/'+b.id+'/lock',{},200,'POST',managerAuth)
 const create=async(label,supplierId=supplier.id)=>call('/api/purchase-requests',{projectId:p.id,supplierId,number:'E04-mail-'+label+'-'+stamp,idempotencyKey:'smoke-E04-mail-'+label+'-'+stamp,items:[{bomItemId:b.items[0].id,quantity:2}]},201,'POST',managerAuth)
 const pr=await create('first')
 const root='/api/purchase-requests/'+pr.id
 const logs=()=>debtDb.emailLog.findMany({where:{purchaseRequestId:pr.id},orderBy:{sentAt:'asc'}})
 const stored=()=>debtDb.purchaseRequest.findUnique({where:{id:pr.id}})
 const initial=await stored()
 // Security fixtures only: real unrelated project/BOM, separate from UAT business order.
 const otherDeal=await call('/api/deals',{title:'E04 cross-BOM '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:otherProject}=await call('/api/deals/'+otherDeal.id+'/convert-to-project',{},201,'POST',managerAuth)
 const otherBom=await call('/api/bom',{projectId:otherProject.id,items:[{name:'Foreign material '+stamp,quantity:1,price:50}]},201,'POST',managerAuth)
 const beforeCross=await debtDb.purchaseRequestItem.findMany({where:{requestId:pr.id},orderBy:{id:'asc'}})
 const beforeCount=await debtDb.purchaseRequest.count({where:{projectId:p.id}})
 const missing=crypto.randomUUID()
 for(const headers of [managerAuth,auth]){
   const reject=async(url,body)=>{
     const res=await fetch(new URL(url,base),{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)})
     const json=await res.json();assert.equal(res.status,404,JSON.stringify(json));assert.equal(Object.hasOwn(json,'data'),false);return json
   }
   for(const route of ['/api/purchase-requests',root+'/items']){
      const payload=id=>route===root+'/items'?{bomItemId:id,quantity:1}:{projectId:p.id,supplierId:supplier.id,idempotencyKey:'smoke-E04-cross-'+stamp,items:[{bomItemId:b.items[0].id,quantity:1},{bomItemId:id,quantity:1}]}
     assert.deepEqual(await reject(route,payload(otherBom.items[0].id)),await reject(route,payload(missing)))
     assert.equal(await debtDb.purchaseRequest.count({where:{projectId:p.id}}),beforeCount)
     assert.deepEqual(await debtDb.purchaseRequestItem.findMany({where:{requestId:pr.id},orderBy:{id:'asc'}}),beforeCross)
   }
 }
 await call('/api/projects/'+p.id+'/history',undefined,200,'GET',managerAuth)
 await call('/api/projects/'+p.id+'/history',undefined,404,'GET',otherManagerAuth)
 await call('/api/projects/'+missing+'/history',undefined,404,'GET',otherManagerAuth)
 console.log('SEC-PR-BOM: 8 denied cross/absent create/add calls, identical bodies, no side effects; scoped history.')
 for(const [url,method,body] of [
   ['/api/purchase-requests/group?bomId='+b.id,'GET',undefined],
   [root,'GET',undefined],[root+'/items','GET',undefined],
   [root+'/items','POST',{bomItemId:b.items[0].id,quantity:1}],
   ...['generate-email','send','resend'].map(a=>[root+'/'+a,'POST',{}])
 ]){
   await call(url,body,401,method,{})
   const absentUrl=url.startsWith('/api/purchase-requests/group?bomId=')?'/api/purchase-requests/group?bomId='+crypto.randomUUID():url.replace(root,'/api/purchase-requests/'+crypto.randomUUID())
    assert.deepEqual(await call(url,body,404,method,otherManagerAuth),await call(absentUrl,body,404,method,otherManagerAuth))
 }
 assert.deepEqual(await stored(),initial);assert.equal((await logs()).length,0)
 assert.ok(!(await call('/api/purchase-requests',undefined,200,'GET',otherManagerAuth)).some(x=>x.id===pr.id))
 assert.equal((await call(root+'/items',undefined,200,'GET',supplyAuth)).length,1)
 assert.equal((await call('/api/purchase-requests/group?bomId='+b.id,undefined,200,'GET',managerAuth)).length,1)
 await call(root+'/generate-email',{},200,'POST',managerAuth)
 await call(root+'/resend',{},409,'POST',managerAuth)
 assert.equal((await logs()).length,0)
 const requests=await Promise.all([0,1].map(async()=>{const res=await fetch(new URL(root+'/send',base),{method:'POST',headers:{...managerAuth,'content-type':'application/json'},body:'{}'});return {status:res.status,json:await res.json()}}))
 assert.deepEqual(requests.map(x=>x.status).sort(),[200,409],JSON.stringify(requests))
 const first=await stored();assert.equal(first.status,'sent');assert.ok(first.sentAt)
 let rows=await logs();assert.equal(rows.length,1);assert.equal(rows[0].sentAt.toISOString(),first.sentAt.toISOString());assert.equal(rows[0].projectId,p.id);assert.equal(rows[0].supplierId,supplier.id);assert.equal(rows[0].direction,'outbound')
 await call(root+'/send',{},409,'POST',managerAuth)
 assert.equal((await logs()).length,1)
 for(const state of ['sent','responded','partial']){
   if(state!=='sent')await call(root+'/status',{status:state},200,'PATCH',managerAuth)
   const result=await call(root+'/resend',{},200,'POST',managerAuth)
   assert.equal(result.status,'sent')
 }
 assert.equal((await logs()).length,4)
 // Deterministic overlap: hold the advisory lock used by mail, verify rejection.
 await debtDb.$transaction(async tx=>{
   await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'purchase-mail:'+pr.id},0))`
   await call(root+'/resend',{},409,'POST',managerAuth)
 })
 assert.equal((await logs()).length,4)
 await call(root+'/status',{status:'closed',reason:'E04 mail test closure'},200,'PATCH',managerAuth)
 await call(root+'/send',{},409,'POST',managerAuth);await call(root+'/resend',{},409,'POST',managerAuth)
 assert.equal((await logs()).length,4)
 const bad=await create('no-email',bodySupplier.id)
 await call('/api/purchase-requests/'+bad.id+'/send',{},400,'POST',managerAuth)
 assert.equal(await debtDb.emailLog.count({where:{purchaseRequestId:bad.id}}),0)
 const rollback=await create('rollback')
 const rollbackRoot='/api/purchase-requests/'+rollback.id
 const before=await debtDb.purchaseRequest.findUnique({where:{id:rollback.id}})
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e04_abort_mail() RETURNS trigger LANGUAGE plpgsql AS $e04$ BEGIN IF NEW.id = '${rollback.id}' AND NEW.status='sent' THEN RAISE EXCEPTION 'E04_MAIL_ABORT'; END IF; RETURN NEW; END; $e04$`)
 try{
   await debtDb.$executeRawUnsafe('CREATE TRIGGER e04_abort_mail BEFORE UPDATE ON "PurchaseRequest" FOR EACH ROW EXECUTE FUNCTION e04_abort_mail()')
   await call(rollbackRoot+'/send',{},500,'POST',managerAuth)
   assert.deepEqual(await debtDb.purchaseRequest.findUnique({where:{id:rollback.id}}),before)
   assert.equal(await debtDb.emailLog.count({where:{purchaseRequestId:rollback.id}}),0)
 }finally{
   await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e04_abort_mail ON "PurchaseRequest"')
   await debtDb.$executeRawUnsafe('DROP FUNCTION e04_abort_mail()')
 }
 await call(rollbackRoot+'/send',{},200,'POST',managerAuth)
 assert.equal(await debtDb.emailLog.count({where:{purchaseRequestId:rollback.id}}),1)
 console.log('E04-04: purchase scope, owner send/resend, concurrent rejection, traced mail and late failure rollback verified.')
 }

 // E04-05: production/stage authorization, validation and serialized lifecycle.
 {
 const d=await call('/api/deals',{title:'E04 production '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p,contract:c}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 const order=await call('/api/projects/'+p.id+'/productions',{title:'E04 lifecycle',materialMode:'our_materials',idempotencyKey:'smoke-prod-e04-lifecycle-'+stamp},201,'POST',managerAuth)
 const root='/api/productions/'+order.id,stagesUrl=root+'/stages'
 const stage=order.ProductionStage[0],stageUrl='/api/stages/'+stage.id
 for(const [url,method,body] of [[root,'GET',undefined],[stagesUrl,'GET',undefined],[stageUrl,'GET',undefined],[stagesUrl,'POST',{code:'extra',name:'Extra',order:9}]]){
   await call(url,body,401,method,{})
   // E matrix: foreign reads are concealed; stage structure is leadership-only.
   await call(url,body,method==='POST'?403:404,method,otherManagerAuth)
 }
 assert.equal((await call(stagesUrl,undefined,200,'GET',managerAuth)).length,8)
 await call(stageUrl,{status:'completed'},403,'PATCH',managerAuth)
 for(const body of [{name:'x'},{code:'x',name:'',order:9},{code:'x',name:'x',order:1.5},{code:'x',name:'x',order:9,productionId:order.id},{code:'x',name:'x',order:9,status:'fake'},{code:'x',name:'x',order:9,completedAt:'2026-12-01'}])await call(stagesUrl,body,400,'POST')
 const extra=await call(stagesUrl,{code:'extra',name:'Extra',order:9},201,'POST')
 const extraUrl='/api/stages/'+extra.id
 await call(extraUrl,{startDate:'2026-02-30'},400,'PATCH')
 await call(extraUrl,{startDate:'2026-12-20',endDate:'2026-12-19'},400,'PATCH')
 const done=await call(extraUrl,{status:'completed'},200,'PATCH')
 assert.ok(done.completedAt)
 await call(extraUrl,{status:'pending'},409,'PATCH')
 await call(extraUrl,undefined,409,'DELETE')
 for(const body of [{progress:-1},{progress:101},{progress:'NaN'},{progress:null},{plannedStartDate:'2026-02-30'},{plannedStartDate:'2026-12-20',plannedEndDate:'2026-12-19'},{status:'fake'}])await call(root,body,400,'PATCH')
 await call(root,{status:'active'},409,'PATCH')
 await call(root,{status:'active',materialsReceived:true},409,'PATCH')
 assert.equal((await debtDb.production.findUnique({where:{id:order.id}})).materialsReceivedAt,null)
 await call(root,{progress:25},200,'PATCH')
 await call(root,undefined,409,'DELETE')
 // Keep the terminal guard on the original order; use this isolated zero-value order for valid transitions.
 const closedProductionPayload={title:'E04 forbidden after closure',materialMode:'partner_materials',idempotencyKey:'smoke-prod-e04-closed-'+stamp}
 await supplyCall(prefix+'/productions',closedProductionPayload,409)
 await call(topUrl,{plannedEndDate:'2099-06-20'},409,'PATCH')
 await supplyCall(topUrl+'/mail',{action:'confirm-date',date:'2099-06-20'},409)
 await call('/api/contracts/'+c.id,{status:'signed'},200,'PATCH')
 const livePrefix='/api/projects/'+p.id
 assert.equal((await call(livePrefix)).kickoff.ready,true)
 await call(livePrefix,{status:'active'},200,'PATCH',managerAuth)
 // C3 uses its own project so the E04 restore fixture remains exactly two orders.
 const cancelDeal=await call('/api/deals',{title:'C3 cancellation '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:cancelProject}=await call('/api/deals/'+cancelDeal.id+'/convert-to-project',{},201,'POST',managerAuth)
 const cancelOrder=await supplyCall('/api/projects/'+cancelProject.id+'/productions',{title:'C3 cancellation',materialMode:'our_materials',idempotencyKey:'smoke-prod-c3-'+stamp},201)
 const cancelRoot='/api/productions/'+cancelOrder.id
 const cancelCommand={reason:'Synthetic smoke cancellation',idempotencyKey:'smoke-cancel-c3-'+stamp}
 await call(cancelRoot+'/cancel',cancelCommand,401,'POST',{})
 await call(cancelRoot+'/cancel',cancelCommand,403,'POST',managerAuth)
 await call(cancelRoot+'/cancel',{...cancelCommand,reason:''},400,'POST')
 const firstCancel=await call(cancelRoot+'/cancel',cancelCommand,200,'POST')
 assert.equal(firstCancel.status,'cancelled')
 assert.equal(firstCancel.replayed,false)
 const repeatCancel=await call(cancelRoot+'/cancel',cancelCommand,200,'POST')
 assert.equal(repeatCancel.replayed,true)
 await call(cancelRoot+'/cancel',{...cancelCommand,reason:'changed'},409,'POST')
 await call(cancelRoot,{status:'active'},409,'PATCH')
 await call(cancelRoot,undefined,409,'DELETE')
 assert.equal(await debtDb.productionCancellation.count({where:{productionId:cancelOrder.id}}),1)
 assert.equal(await debtDb.productionHistory.count({where:{productionId:cancelOrder.id,action:'cancel'}}),1)
 assert.equal(await debtDb.productionWorkflowOutbox.count({where:{productionId:cancelOrder.id,operation:'production:cancelled'}}),1)
 console.log('OPS03C3_CANCEL',cancelOrder.id)
 const live=await supplyCall(livePrefix+'/productions',{title:'E04 race',materialMode:'partner_materials',partnerId:supplier.id,idempotencyKey:'smoke-prod-e04-race-'+stamp},201)
 const liveUrl='/api/productions/'+live.id
 await call(liveUrl,{status:'active'},409,'PATCH')
 await supplyCall(liveUrl,{partnerMaterialsConfirmed:true},200,'PATCH')
 await call(liveUrl,{status:'active'},200,'PATCH')
 await finishFactoryStages(liveUrl)
 await call(liveUrl,{status:'paused'},200,'PATCH')
 await call(liveUrl,{status:'completed'},409,'PATCH')
 await call(liveUrl,{status:'active'},200,'PATCH')
 const racers=await Promise.all([{status:'paused'},{status:'completed'}].map(async body=>{
   const res=await fetch(new URL(liveUrl,base),{method:'PATCH',headers:{...auth,'content-type':'application/json'},body:JSON.stringify(body)})
   return {status:res.status,json:await res.json()}
 }))
 assert.deepEqual(racers.map(r=>r.status).sort(),[200,409],JSON.stringify(racers))
 let current=await debtDb.production.findUnique({where:{id:live.id}})
 if(current.status==='paused'){await call(liveUrl,{status:'active'},200,'PATCH');await call(liveUrl,{status:'completed'},200,'PATCH')}
 current=await debtDb.production.findUnique({where:{id:live.id}})
 assert.equal(current.status,'completed');assert.equal(current.progress,100);assert.ok(current.actualEndDate)
 console.log('E04_RESTORE '+p.id+' '+live.id)
 await call(liveUrl,{status:'active'},409,'PATCH')
 await call(liveUrl,{progress:99},409,'PATCH')
 // Parent lock serializes stage completion against deletion.
 const race=await call(stagesUrl,{code:'race',name:'Race',order:10},201,'POST')
 const raceUrl='/api/stages/'+race.id
 const outcomes=await Promise.all([['PATCH',{status:'completed'}],['DELETE',undefined]].map(async([method,body])=>{
  const res=await fetch(new URL(raceUrl,base),{method,headers:{...auth,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})})
  return res.status
 }))
 assert.equal(outcomes.filter(x=>x===200).length,1)
 assert.ok(outcomes.some(x=>x===404||x===409),JSON.stringify(outcomes))
 const last=await debtDb.productionStage.findUnique({where:{id:race.id}})
 if(last){assert.equal(last.status,'completed');assert.ok(last.completedAt)}
 console.log('E04-05: scoped stage access, validation, kickoff rollback, production terminal state and stage races verified.')
 }

 // E05-01 isolated logistics access, transition races and lifecycle.
 {
 const d=await call('/api/deals',{title:'E05 logistics '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 const list='/api/projects/'+p.id+'/installations'
 const inst=await call(list,{cost:0},201,'POST',managerAuth)
 const root='/api/installations/'+inst.id
 const delivery=await call('/api/deliveries',{projectId:p.id,supplierId:supplier.id},201,'POST',managerAuth)
 const dr='/api/deliveries/'+delivery.id
 for(const [url,method,body] of [[dr,'GET',undefined],[root,'GET',undefined],[list,'GET',undefined],[list,'POST',{cost:0}]]){
   await call(url,body,401,method,{})
   const denied=await call(url,body,404,method,otherManagerAuth)
    if(url===dr)assert.deepEqual(denied,await call('/api/deliveries/'+crypto.randomUUID(),body,404,method,otherManagerAuth))
 }
 assert.equal((await call(dr,undefined,200,'GET',managerAuth)).id,delivery.id)
 assert.equal((await supplyCall(root)).id,inst.id)
 assert.equal((await call(list,undefined,200,'GET',managerAuth)).length,1)
 assert.ok(!(await call('/api/deliveries',undefined,200,'GET',otherManagerAuth)).some(x=>x.id===delivery.id))
 for(const body of [{status:'completed'},{cost:-1},{advancePercent:101},{advanceAmount:'5'},{plannedStartDate:'2099-02-29'},{cost:0.001}])await call(list,body,400,'POST',managerAuth)
 for(const body of [{cost:-1},{advancePercent:-1},{plannedStartDate:'invalid'},{actualEndDate:'2099-01-01'}])await call(root,body,400,'PATCH')
 const before=await debtDb.installation.findUnique({where:{id:inst.id}})
 await call(root+'/status',{status:'started'},409,'PATCH',managerAuth)
 await call(root+'/status',{status:'started',paymentExceptionReason:'not allowed'},403,'PATCH',managerAuth)
 assert.deepEqual(await debtDb.installation.findUnique({where:{id:inst.id}}),before)
 const race=async(url,payloads,headers)=>Promise.all(payloads.map(async body=>{
   const res=await fetch(new URL(url,base),{method:'PATCH',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)})
   return {status:res.status,json:await res.json()}
 }))
 const ds=await race(dr+'/status',[{status:'shipped'},{status:'shipped'}],supplyAuth)
 assert.deepEqual(ds.map(x=>x.status).sort(),[200,409],JSON.stringify(ds))
 const terminal=await race(dr+'/status',[{status:'delivered'},{status:'cancelled'}],supplyAuth)
 assert.deepEqual(terminal.map(x=>x.status).sort(),[200,409],JSON.stringify(terminal))
 const ir=await race(root+'/status',[{status:'cancelled'},{status:'cancelled'}],managerAuth)
 assert.deepEqual(ir.map(x=>x.status).sort(),[200,409],JSON.stringify(ir))
 await call(root,undefined,409,'DELETE',managerAuth)
 const spare=await call(list,{cost:0},201,'POST',managerAuth)
 await call('/api/installations/'+spare.id,undefined,200,'DELETE',managerAuth)
 assert.equal(await debtDb.installation.findUnique({where:{id:spare.id}}),null)
 console.log('E05-01: logistics access, validated input, kickoff rollback, serialized delivery/install transitions and deletion verified.')
 }

 // E05-02: isolated acceptance act fixtures, existing completed project unchanged.
 {
 const make=async label=>{
   const d=await call('/api/deals',{title:'E05 act '+label+' '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
   const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
   return p
 }
 const p=await make('race'),url='/api/projects/'+p.id+'/acceptance-act'
 const {user:installer,headers:installerAuth}=await createPilotUser('installer','E05 act installer')
 const {headers:techAuth}=await createPilotUser('technologist','E05 act technologist')
 for(const [method,body] of [['GET',undefined],['POST',{}]]){
   await call(url,body,401,method,{})
   await call(url,body,404,method,otherManagerAuth)
   await call(url,body,404,method,installerAuth)
 }
 await call('/api/projects/'+crypto.randomUUID()+'/acceptance-act',{},404,'POST',managerAuth)
 await call(url,{signerType:'invalid'},400,'POST',managerAuth)
 await call(url,{signMethod:'invalid'},400,'POST',managerAuth)
 await call(url,{actFileId:crypto.randomUUID()},400,'POST',managerAuth)
 await call(url,{notes:5},400,'POST',managerAuth)
 await call(url,{status:'signed'},400,'POST',managerAuth)
 const invoke=async(path,method,body,headers)=>{const res=await fetch(new URL(path,base),{method,headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});return {status:res.status,json:await res.json()}}
 const created=await Promise.all([0,1].map(()=>invoke(url,'POST',{},managerAuth)))
 assert.deepEqual(created.map(x=>x.status).sort(),[200,201],JSON.stringify(created))
 const id=created[0].json.data.id,root='/api/acceptance-acts/'+id
 assert.equal(created[1].json.data.id,id)
 assert.equal(await debtDb.acceptanceAct.count({where:{projectId:p.id}}),1)
 assert.equal((await call(url,undefined,200,'GET',techAuth)).id,id)
 await call(root,{notes:'draft'},200,'PATCH')
 for(const body of [{status:'signed'},{signedAt:'2099-01-01'},{signedById:'forged'},{signMethod:'invalid'}])await call(root,body,400,'PATCH')
 await call(root+'/sign',{},404,'PATCH',installerAuth)
 await call(root+'/sign',{},404,'PATCH',otherManagerAuth)
 const results=await Promise.all([invoke(root+'/sign','PATCH',{signMethod:'paper',signedById:'forged'},managerAuth),invoke(root+'/sign','PATCH',{signMethod:'edo',signedById:'forged'},auth)])
 assert.deepEqual(results.map(x=>x.status).sort(),[200,409],JSON.stringify(results))
 const winner=results.find(x=>x.status===200).json.data
 const stored=await debtDb.acceptanceAct.findUnique({where:{id}})
 assert.equal(stored.signedById,winner.signedById)
 assert.notEqual(stored.signedById,'forged')
 assert.equal(stored.signedAt.toISOString(),winner.signedAt)
 assert.equal(stored.signMethod,winner.signMethod)
 for(const body of [{notes:'changed'},{status:'draft'},{signMethod:'paper'},{actFileId:null},{signedAt:'2099-01-01'},{signedById:'forged'}])await call(root,body,409,'PATCH')
 await call(root,undefined,409,'DELETE',managerAuth)
 await call(root+'/sign',{},409,'PATCH',managerAuth)
 assert.deepEqual(await debtDb.acceptanceAct.findUnique({where:{id}}),stored)
 const q=await make('installer'),qu='/api/projects/'+q.id+'/acceptance-act'
 // Explicitly use the existing person-contact rule for assigned installers.
 await debtDb.contact.update({where:{id:client.id},data:{type:'person'}})
 const job=await call('/api/projects/'+q.id+'/installations',{cost:0},201,'POST',managerAuth)
 await debtDb.installationWorker.create({data:{id:crypto.randomUUID(),installationId:job.id,userId:installer.id}})
 const draft=await call(qu,{},201,'POST',installerAuth)
 assert.equal(draft.signerType,'individual')
 assert.equal((await call(qu,undefined,200,'GET',installerAuth)).id,draft.id)
 const signed=await call('/api/acceptance-acts/'+draft.id+'/sign',{signedById:'forged',signMethod:'paper'},200,'PATCH',installerAuth)
 assert.equal(signed.signedById,installer.id)
 const z=await make('draft'),zu='/api/projects/'+z.id+'/acceptance-act'
 const unused=await call(zu,{},201,'POST',managerAuth)
 await call('/api/acceptance-acts/'+unused.id,undefined,200,'DELETE',managerAuth)
 assert.equal(await debtDb.acceptanceAct.findUnique({where:{id:unused.id}}),null)
 console.log('E05-02: scoped acceptance acts, concurrent create/sign, server signer identity, signed immutability and assigned installer verified.')
 }
 // E05-03: isolated unsigned project must reject active/completed transitions.
 {
 const d=await call('/api/deals',{title:'E05 stage kickoff '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 const stage=await debtDb.projectStage.findFirstOrThrow({where:{projectId:p.id}})
 const url='/api/projects/'+p.id+'/stages/'+stage.id
 for(const status of ['active','completed'])await call(url,{status},409,'PATCH',managerAuth)
 assert.deepEqual(await debtDb.projectStage.findUnique({where:{id:stage.id}}),stage)
 await call(url,{status:'blocked'},200,'PATCH',managerAuth)
 await call(url,{status:'pending'},200,'PATCH')
 await call('/api/projects/'+p.id+'/stages/'+crypto.randomUUID(),{status:'pending'},404,'PATCH',managerAuth)
 }
 // E05-04: independent ready order, concurrent first closure.
 {
 const d=await call('/api/deals',{title:'E05 close duplicate '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:1000},201,'POST',managerAuth)
 const {project:p,contract:c}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 await debtDb.contract.update({where:{id:c.id},data:{status:'signed',signedAt:new Date()}})
 await debtDb.projectStage.updateMany({where:{projectId:p.id},data:{status:'completed',completedAt:new Date()}})
 const url='/api/projects/'+p.id
 const draft=await call(url+'/acceptance-act',{},201,'POST',managerAuth)
 const closureOb=await financeCall(url+'/finance/obligations',{code:'E05-CLOSURE',amountKopecks:'100000'},201)
 await financeCall(url+'/finance/allocations',{acceptanceActId:draft.id,obligationId:closureOb.id,amountKopecks:'100000'},201)
 await financeCall(url+'/designer-bonus',{amount:100,designerId:manager.id},200,'PUT')
 for(const payment of await financeCall(url+'/payments')){
   await financeCall('/api/project-payments/'+payment.id+'/record',{amount:Number(payment.plannedAmount),idempotencyKey:crypto.randomUUID()},201)
 }
 await call('/api/acceptance-acts/'+draft.id+'/sign',{},200,'PATCH',managerAuth)
 // Conversion creates a pending designer bonus; this order is otherwise ready.
 // Never revert an already paid bonus: protect_designer_bonus must remain effective.
 const beforeBonus=await call(url+'/closure-readiness')
 assert.equal(beforeBonus.ready,false)
 assert.deepEqual(beforeBonus.conditions.filter(c=>!c.met).map(c=>c.key),['designer_bonus_paid'])
 const snapshotBeforeBonus=async()=>({
  project:await debtDb.project.findUniqueOrThrow({where:{id:p.id}}),
  deal:await debtDb.deal.findUniqueOrThrow({where:{id:d.id}}),
  projectHistory:await debtDb.projectStatusHistory.findMany({where:{projectId:p.id},orderBy:{id:'asc'}}),
  dealHistory:await debtDb.dealHistory.findMany({where:{dealId:d.id},orderBy:{id:'asc'}}),
  bonus:await debtDb.designerBonus.findUnique({where:{projectId:p.id}})
 })
 const beforePendingBonus=await snapshotBeforeBonus()
 assert.ok(beforePendingBonus.bonus)
 assert.equal(beforePendingBonus.bonus.status,'pending')
 assert.equal(beforePendingBonus.bonus.paidAt,null)
 await call(url+'/complete',{},409,'POST',managerAuth)
 assert.deepEqual(await snapshotBeforeBonus(),beforePendingBonus)
 // A fully accepted and paid order has an earned but unpaid bonus.
 const bonusId=beforePendingBonus.bonus.id
 await call('/api/designer-bonuses/'+bonusId+'/mark-paid',{},403,'PATCH',managerAuth)
 // E05-05: observe actual HTTP writers waiting on the canonical lock.
 // Hold Project using the canonical shared lock, queue bonus writer, then closure.
 // In the reverse order, hold exclusive advisory and Project, queue closure then writer.
 const waitFor=async(predicate,label)=>{
  for(let i=0;i<100;i++){
   const rows=await debtDb.$queryRaw`SELECT pid,query,wait_event,pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE wait_event_type='Lock' AND pid<>pg_backend_pid()`
   const match=rows.find(predicate)
   if(match)return match
   await new Promise(resolve=>setTimeout(resolve,20))
  }
  throw Error('E05-05 lock wait not observed: '+label)
 }
 const request=(path,method,body)=>fetch(new URL(path,base),{method,headers:{...auth,'content-type':'application/json'},body:JSON.stringify(body)})
 const hold=async(exclusive,fn)=>{
  let ready,release
  const started=new Promise(resolve=>{ready=resolve}),gate=new Promise(resolve=>{release=resolve})
  const holder=debtDb.$transaction(async tx=>{
   if(exclusive)await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,45)`
   else await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`
   await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${p.id} FOR UPDATE`
   const [row]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid`
   ready(row.pid);await gate
  },{timeout:15000})
  try{const pid=await Promise.race([started,holder.then(()=>{throw Error('holder exited early')})]);return await fn(pid,async()=>{release();await holder})}
  finally{release();await holder}
 }
 const bonusRoute=url+'/designer-bonus',closeRoute=url+'/complete'
 await hold(false,async(pid,release)=>{
  const writing=request(bonusRoute,'PUT',{notes:'E05-05 writer-first'})
  const writer=await waitFor(row=>row.blockers.includes(pid)&&row.query.includes('FOR UPDATE'),'bonus update waits on Project')
  const closing=request(closeRoute,'POST',{})
   await waitFor(row=>row.blockers.includes(writer.pid),'closure waits on bonus writer')
  await release()
  const [w,c]=await Promise.all([writing,closing])
  assert.equal(w.status,200,await w.text());assert.equal(c.status,409,await c.text())
 })
 assert.equal((await debtDb.designerBonus.findUniqueOrThrow({where:{id:bonusId}})).notes,'E05-05 writer-first')
 assert.equal(await debtDb.projectStatusHistory.count({where:{projectId:p.id,toStatus:'completed'}}),0)
 const paid=await hold(true,async(pid,release)=>{
  const closing=request(closeRoute,'POST',{})
  const closer=await waitFor(row=>row.blockers.includes(pid)&&row.query.includes('pg_advisory_xact_lock(19261216,45)'),'closure queued first')
   const writing=request('/api/designer-bonuses/'+bonusId+'/mark-paid','PATCH',{})
   await waitFor(row=>row.blockers.includes(pid)||row.blockers.includes(closer.pid),'bonus writer waits before Project')
  await release()
  const [c,w]=await Promise.all([closing,writing])
  assert.equal(c.status,409,await c.text())
  const body=await w.json();assert.equal(w.status,200,JSON.stringify(body));return body.data
 })
 assert.equal(await debtDb.projectStatusHistory.count({where:{projectId:p.id,toStatus:'completed'}}),0)
 console.log('E05-05: actual bonus update/payment and closure lock queues verified in both orders.')

 assert.equal(paid.id,bonusId)
 assert.equal(paid.status,'paid')
 assert.ok(Number.isFinite(Date.parse(paid.paidAt)))
 assert.equal(await debtDb.designerBonus.count({where:{projectId:p.id}}),1)
 const paidRow=await debtDb.designerBonus.findUniqueOrThrow({where:{id:bonusId}})
 assert.equal(paidRow.status,'paid')
 assert.equal(paidRow.paidAt.toISOString(),paid.paidAt)
 assert.equal(paidRow.amount.toString(),beforePendingBonus.bonus.amount.toString())
 assert.equal((await call(url+'/closure-readiness')).ready,true)
 const responses=await Promise.all([auth,managerAuth].map(headers=>fetch(new URL(url+'/complete',base),{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'})))
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
 const bodies=await Promise.all(responses.map(r=>r.json()))
 const winner=bodies[responses.findIndex(r=>r.status===200)].data
 assert.equal(winner.project.status,'completed')
 assert.equal(await debtDb.projectStatusHistory.count({where:{projectId:p.id,toStatus:'completed'}}),1)
 assert.equal(await debtDb.dealHistory.count({where:{dealId:d.id,toStageId:winner.deal.stageId}}),1)
 const stored=await debtDb.project.findUniqueOrThrow({where:{id:p.id}})
 assert.equal(stored.warrantyStartDate.toISOString(),winner.project.warrantyStartDate)
 assert.equal(stored.warrantyEndDate.toISOString(),winner.project.warrantyEndDate)
 assert.equal(stored.warrantyNotes,winner.project.warrantyNotes)
 await call(url+'/complete',{},409)
 assert.deepEqual(await debtDb.project.findUniqueOrThrow({where:{id:p.id}}),stored)
 }
 // E06-01: independent org templates, parallel real HTTP materialization.
 {
 const start='2026-01-01T12:00:00.000Z',end='2026-01-03T12:00:00.000Z'
 const fields={title:'E06 recurring '+stamp,description:'Occurrence identity',priority:'high',dtStart:start,dtEnd:end,assigneeStrategy:'fixed',fixedAssigneeId:manager.id}
 await call('/api/org/templates',{...fields,rrule:'FREQ=INVALID'},400)
 const a=await call('/api/org/templates',{...fields,rrule:'FREQ=DAILY'},201)
 const b=await call('/api/org/templates',{...fields,title:'E06 weekly '+stamp,rrule:'FREQ=WEEKLY'},201)
 const once=await call('/api/org/templates',{...fields,title:'E06 one time '+stamp,rrule:null,dtStart:'2099-01-01T12:00:00.000Z',dtEnd:null},201)
 const original=await debtDb.task.findFirstOrThrow({where:{templateId:once.id}})
 assert.equal(original.plannedDate.toISOString(),'2099-01-01T12:00:00.000Z')
 assert.equal(original.dueDate.toISOString(),original.plannedDate.toISOString())
 // Preserve a previously edited instance, including changed assignment and dueDate.
 const retained=await debtDb.task.create({data:{id:crypto.randomUUID(),title:'E06 retained',type:'org',status:'done',priority:'low',templateId:a.id,plannedDate:new Date(start),dueDate:new Date('2026-02-01T12:00:00Z'),assigneeId:null,createdBy:original.createdBy,updatedAt:new Date()}})
 const ids=[a.id,b.id,once.id]
 const read=async()=>debtDb.task.findMany({where:{templateId:{in:ids}},orderBy:[{templateId:'asc'},{plannedDate:'asc'}]})
 const responses=await Promise.all([call('/api/tasks?type=org'),call('/api/tasks?type=org'),call('/api/org/tasks')])
 const rows=await read()
 assert.equal(rows.length,5)
 assert.equal(rows.filter(t=>t.templateId===a.id).length,3)
 assert.equal(rows.filter(t=>t.templateId===b.id).length,1)
 assert.equal(rows.filter(t=>t.templateId===once.id).length,1)
 const expected=rows.map(t=>t.id).sort()
 for(const response of responses)assert.deepEqual(response.filter(t=>ids.includes(t.templateId)).map(t=>t.id).sort(),expected)
 assert.deepEqual(rows.find(t=>t.id===retained.id),retained)
 assert.deepEqual(rows.find(t=>t.id===original.id),original)
 for(const t of rows.filter(t=>t.templateId!==once.id&&t.id!==retained.id)){
  assert.equal(t.assigneeId,manager.id);assert.equal(t.priority,'high')
  assert.equal(t.description,fields.description);assert.equal(t.status,'todo')
  assert.equal(t.title,t.templateId===a.id?a.title:b.title)
  assert.equal(t.dueDate.toISOString(),t.plannedDate.toISOString())
 }
 assert.deepEqual(rows.filter(t=>t.templateId===a.id).map(t=>t.plannedDate.toISOString()),[start,'2026-01-02T12:00:00.000Z',end])
 await call('/api/tasks?type=org');await call('/api/org/tasks')
 assert.deepEqual(await read(),rows)
 // Independent raw ORM writer cannot create a duplicate occurrence.
 await assert.rejects(debtDb.task.create({data:{id:crypto.randomUUID(),title:'Duplicate occurrence',templateId:a.id,plannedDate:new Date(start),createdBy:original.createdBy,updatedAt:new Date()}}),{code:'P2002'})
 // Deleted historical occurrences must not be regenerated.
 const removed=rows.find(t=>t.templateId===a.id&&t.id!==retained.id)
 await debtDb.task.update({where:{id:removed.id},data:{deletedAt:new Date()}})
 await call('/api/tasks?type=org')
 assert.equal((await read()).length,5)
 // Inject a legacy invalid rule; preserve existing skip policy while valid templates still materialize.
 const invalid=await debtDb.taskTemplate.create({data:{id:crypto.randomUUID(),title:'E06 invalid legacy '+stamp,rrule:'FREQ=INVALID',dtStart:new Date(start),createdBy:original.createdBy,updatedAt:new Date()}})
 await call('/api/tasks?type=org')
 assert.equal(await debtDb.task.count({where:{templateId:invalid.id}}),0)
 await debtDb.taskTemplate.update({where:{id:invalid.id},data:{isActive:false}})
 // Force a real DB insert error; neither list endpoint may return a misleading successful list.
 const failing=await call('/api/org/templates',{...fields,title:'E06 failure '+stamp,rrule:'FREQ=DAILY;COUNT=1'},201)
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e06_fail_task_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."templateId" = '${failing.id}' THEN RAISE EXCEPTION 'E06_TEST_INSERT_FAILURE'; END IF; RETURN NEW; END $$`)
 try{
  await debtDb.$executeRawUnsafe('CREATE TRIGGER e06_fail_task_insert BEFORE INSERT ON "Task" FOR EACH ROW EXECUTE FUNCTION e06_fail_task_insert()')
  await call('/api/tasks?type=org',undefined,500)
  await call('/api/org/tasks',undefined,500)
  assert.equal(await debtDb.task.count({where:{templateId:failing.id}}),0)
 }finally{
  await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e06_fail_task_insert ON "Task"')
  await debtDb.$executeRawUnsafe('DROP FUNCTION IF EXISTS e06_fail_task_insert()')
 }
 await call('/api/tasks?type=org')
 assert.equal(await debtDb.task.count({where:{templateId:failing.id}}),1)
 console.log('E06-01: parallel task lists, occurrence uniqueness, retained fields, one-time, invalid rule and visible failure verified.')
 }
 // E06-02: isolated notification fixtures; task list must await best-effort effects.
 {
 const due=new Date(Date.now()-86400000),keys=[]
 const fixtures=[]
 for(const [status,assigneeId,date] of [['todo',manager.id,due],['in_progress',manager.id,due],['done',manager.id,due],['cancelled',manager.id,due],['failed',manager.id,due],['todo',null,due],['todo',manager.id,new Date(Date.now()+86400000)]]){
  const task=await debtDb.task.create({data:{id:crypto.randomUUID(),title:'E06 notification '+stamp,type:'general',status,assigneeId,dueDate:date,createdBy:manager.id,updatedAt:new Date()}})
  fixtures.push(task);keys.push('task_overdue:'+task.id)
 }
 const read=()=>debtDb.notification.findMany({where:{dedupeKey:{in:keys}},orderBy:{id:'asc'}})
 await Promise.all([call('/api/tasks?type=general'),call('/api/tasks?type=general'),call('/api/tasks?type=general')])
 const first=await read()
 assert.deepEqual(first.map(n=>n.dedupeKey).sort(),keys.slice(0,2).sort())
 assert.ok(first.every(n=>!n.isRead&&n.userId===manager.id))
 await call('/api/tasks?type=general');assert.deepEqual(await read(),first)
 const n=first.find(n=>n.dedupeKey===keys[0])
 await assert.rejects(debtDb.notification.create({data:{id:crypto.randomUUID(),userId:manager.id,type:'task_overdue',title:'duplicate',message:'duplicate',dedupeKey:keys[0]}}),{code:'P2002'})
 await call('/api/notifications/'+n.id,{},200,'PATCH',managerAuth)
 await Promise.all([call('/api/tasks?type=general'),call('/api/tasks?type=general')])
 assert.equal(await debtDb.notification.count({where:{dedupeKey:keys[0]}}),2)
 assert.equal(await debtDb.notification.count({where:{dedupeKey:keys[0],isRead:false}}),1)
 await debtDb.task.update({where:{id:fixtures[0].id},data:{status:'done'}})
 await debtDb.notification.updateMany({where:{dedupeKey:keys[0]},data:{isRead:true,readAt:new Date()}})
 await call('/api/tasks?type=general')
 assert.equal(await debtDb.notification.count({where:{dedupeKey:keys[0]}}),2)
 // New active project; change daysLeft while retaining the same notification identity.
 const d=await call('/api/deals',{title:'E06 deadline '+stamp,contactId:client.id,pipelineId:pipeline.id,stageId:initialStage.id,amount:0},201,'POST',managerAuth)
 const {project:p}=await call('/api/deals/'+d.id+'/convert-to-project',{},201,'POST',managerAuth)
 const deadlineKey='project_deadline_60d:'+p.id
 const deadlines=()=>debtDb.notification.findMany({where:{userId:manager.id,type:'project_deadline',link:'/projects/'+p.id},orderBy:{id:'asc'}})
 for(const days of [60,59,58]){
  await debtDb.project.update({where:{id:p.id},data:{endDate:new Date(Date.now()+days*86400000-60000)}})
  await Promise.all([call('/api/tasks?type=general'),call('/api/tasks?type=general')])
  const rows=await deadlines();assert.equal(rows.length,1);assert.equal(rows[0].dedupeKey,deadlineKey)
 }
 const deadline=(await deadlines())[0]
 await call('/api/notifications/'+deadline.id,{},200,'PATCH',managerAuth)
 // Existing old-key unread warning suppresses a new stable-key warning.
 const legacy=await debtDb.notification.create({data:{id:crypto.randomUUID(),userId:manager.id,type:'project_deadline',title:'legacy',message:'legacy',link:'/projects/'+p.id,dedupeKey:'project_deadline_59d:'+p.id}})
 await call('/api/tasks?type=general');assert.equal((await deadlines()).length,2)
 await call('/api/notifications/'+legacy.id,{},200,'PATCH',managerAuth)
 await call('/api/tasks?type=general');assert.equal((await deadlines()).length,3)
 assert.equal((await deadlines()).filter(n=>!n.isRead).length,1)
 // Real insert failure stays best-effort, with successful retry after trigger removal.
 const fault=await debtDb.task.create({data:{id:crypto.randomUUID(),title:'E06 notification failure',type:'general',status:'todo',assigneeId:manager.id,dueDate:due,createdBy:manager.id,updatedAt:new Date()}})
 const faultKey='task_overdue:'+fault.id
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e06_fail_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."dedupeKey" = '${faultKey}' THEN RAISE EXCEPTION 'E06_TEST_NOTIFICATION_FAILURE'; END IF; RETURN NEW; END $$`)
 try{
  await debtDb.$executeRawUnsafe('CREATE TRIGGER e06_fail_notification BEFORE INSERT ON "Notification" FOR EACH ROW EXECUTE FUNCTION e06_fail_notification()')
  const rows=await call('/api/tasks?type=general')
  assert.ok(rows.some(t=>t.id===fault.id))
  assert.equal(await debtDb.notification.count({where:{dedupeKey:faultKey}}),0)
 }finally{
  await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e06_fail_notification ON "Notification"')
  await debtDb.$executeRawUnsafe('DROP FUNCTION IF EXISTS e06_fail_notification()')
 }
 await call('/api/tasks?type=general')
 assert.equal(await debtDb.notification.count({where:{dedupeKey:faultKey}}),1)
 console.log('E06-02: parallel unread identity, read repeat, terminal exclusion, stable deadline, legacy warning and best-effort retry verified.')
 }
 // E06-03: independent lineage fixtures, real concurrent HTTP mutations.
 {
 const create=()=>call('/api/tasks',{title:'E06 lineage '+stamp,description:'lineage fixture',type:'general',priority:'high',assigneeId:manager.id,dueDate:'2027-01-01'},201)
 const path=id=>'/api/tasks/'+id
 const body={dueDate:'2027-02-01',failedReason:'Retry visit',assigneeId:manager.id}
 const post=(id,suffix,payload=body,headers=auth)=>fetch(new URL(path(id)+'/'+suffix,base),{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(payload)})
 const children=id=>debtDb.task.findMany({where:{parentTaskId:id}})
 for(const pair of [['reschedule','reschedule'],['recreate','recreate'],['reschedule','recreate']]){
  const old=await create()
  await call(path(old.id)+'/reschedule',body,403,'POST',otherManagerAuth)
  const responses=await Promise.all(pair.map(suffix=>post(old.id,suffix)))
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409])
  const winner=(await responses.find(r=>r.status===201).json()).data
  const stored=await debtDb.task.findUniqueOrThrow({where:{id:old.id}})
  assert.equal(stored.status,'failed');assert.equal(stored.failedReason,body.failedReason)
  assert.equal(winner.parentTaskId,old.id);assert.equal(winner.originalTaskId,old.id)
  for(const field of ['title','description','type','priority','assigneeId','createdBy','contactId','projectId','dealId'])assert.equal(winner[field],old[field])
  assert.equal(winner.dueDate,'2027-02-01T00:00:00.000Z')
  assert.equal((await children(old.id)).length,1)
  await call(path(old.id)+'/recreate',body,409)
  await call(path(old.id),{status:'todo'},409,'PATCH')
  assert.deepEqual(await debtDb.task.findUniqueOrThrow({where:{id:old.id}}),stored)
  await assert.rejects(debtDb.task.create({data:{id:crypto.randomUUID(),title:'Duplicate child',parentTaskId:old.id,originalTaskId:old.id,createdBy:old.createdBy,updatedAt:new Date()}}),{code:'P2002'})
  const next=await call(path(winner.id)+'/reschedule',{...body,cancel:true,assigneeId:otherManager.id},201)
  assert.equal(next.parentTaskId,winner.id);assert.equal(next.originalTaskId,old.id);assert.equal(next.assigneeId,otherManager.id)
  assert.equal((await debtDb.task.findUniqueOrThrow({where:{id:winner.id}})).status,'cancelled')
 }
 const fault=await create()
 const before=await debtDb.task.findUniqueOrThrow({where:{id:fault.id}})
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e06_fail_successor() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."parentTaskId" = '${fault.id}' THEN RAISE EXCEPTION 'E06_TEST_SUCCESSOR_FAILURE'; END IF; RETURN NEW; END $$`)
 try{
  await debtDb.$executeRawUnsafe('CREATE TRIGGER e06_fail_successor BEFORE INSERT ON "Task" FOR EACH ROW EXECUTE FUNCTION e06_fail_successor()')
  await call(path(fault.id)+'/reschedule',body,500)
  assert.deepEqual(await debtDb.task.findUniqueOrThrow({where:{id:fault.id}}),before)
  assert.equal((await children(fault.id)).length,0)
 }finally{
  await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e06_fail_successor ON "Task"')
  await debtDb.$executeRawUnsafe('DROP FUNCTION IF EXISTS e06_fail_successor()')
 }
 await call(path(fault.id)+'/reschedule',body,201)
 const race=await create()
 const results=await Promise.all([post(race.id,'reschedule'),fetch(new URL(path(race.id),base),{method:'PATCH',headers:{...auth,'content-type':'application/json'},body:JSON.stringify({status:'done'})})])
 const statuses=results.map(r=>r.status).sort()
 assert.ok(JSON.stringify(statuses)===JSON.stringify([201,409])||JSON.stringify(statuses)===JSON.stringify([200,409]),JSON.stringify(statuses))
 const raceRow=await debtDb.task.findUniqueOrThrow({where:{id:race.id}})
 assert.equal((await children(race.id)).length,raceRow.status==='done'?0:1)
 console.log('E06-03: concurrent lineage, replay, assignment, uniqueness, rollback and PATCH race verified.')
 }
 // E06-04: user audit is atomic, session attributed and append-only.
 {
 const create=()=>call('/api/tasks',{title:'E06 audit '+stamp,description:'before',type:'general',priority:'medium',dueDate:'2027-01-01',assigneeId:manager.id,userId:otherManager.id,createdBy:otherManager.id},201,'POST',managerAuth)
 const path=id=>'/api/tasks/'+id
 const logs=id=>debtDb.auditLog.findMany({where:{entityType:'task',entityId:id},orderBy:[{createdAt:'asc'},{id:'asc'}]})
 const task=await create()
 let rows=await logs(task.id)
 assert.equal(rows.length,1);assert.equal(rows[0].action,'create');assert.equal(rows[0].userId,manager.id)
 assert.equal(rows[0].changes.before,null);assert.equal(rows[0].changes.after.id,task.id)
 const edits={title:'edited',description:'after',priority:'urgent',status:'in_progress',dueDate:'2027-02-01',assigneeId:otherManager.id,userId:manager.id}
 await call(path(task.id),edits,200,'PATCH',auth)
 rows=await logs(task.id)
 assert.equal(rows.length,2)
 const edit=rows.find(x=>x.action==='edit')
 assert.equal(edit.changes.before.assigneeId,manager.id);assert.equal(edit.changes.after.assigneeId,otherManager.id)
 assert.equal(edit.changes.before.description,'before');assert.equal(edit.changes.after.description,'after')
 assert.equal(edit.changes.after.priority,'urgent');assert.equal(edit.changes.after.status,'in_progress')
 assert.equal(edit.changes.after.dueDate,'2027-02-01T00:00:00.000Z')
 assert.notEqual(edit.userId,manager.id)
 const before=await debtDb.task.findUniqueOrThrow({where:{id:task.id}})
 await call(path(task.id),edits,200,'PATCH',auth)
 assert.deepEqual(await logs(task.id),rows)
 assert.deepEqual(await debtDb.task.findUniqueOrThrow({where:{id:task.id}}),before)
 await call(path(task.id),{status:'invalid'},400,'PATCH',auth)
 await call(path(task.id),{title:'forbidden'},403,'PATCH',supplyAuth)
 assert.deepEqual(await logs(task.id),rows)
 await call(path(task.id),undefined,200,'DELETE',otherManagerAuth)
 rows=await logs(task.id);assert.equal(rows.length,3)
 const del=rows.find(x=>x.action==='soft_delete')
 assert.equal(del.userId,otherManager.id);assert.equal(del.changes.before.deletedAt,null);assert.ok(del.changes.after.deletedAt)
 for(const suffix of ['reschedule','recreate']){
  const old=await create()
  const request=()=>fetch(new URL(path(old.id)+'/'+suffix,base),{method:'POST',headers:{...managerAuth,'content-type':'application/json'},body:JSON.stringify({dueDate:'2027-03-01',failedReason:'audit reason',userId:otherManager.id})})
  const responses=await Promise.all([request(),request()])
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409])
  const child=(await responses.find(r=>r.status===201).json()).data
  const history=await logs(old.id)
  assert.equal(history.length,2)
  const event=history.find(x=>x.action===suffix)
  assert.equal(event.userId,manager.id);assert.equal(event.changes.before.status,'todo')
  assert.equal(event.changes.after.status,'failed');assert.equal(event.changes.after.failedReason,'audit reason')
  assert.equal(event.changes.successor.id,child.id);assert.equal(event.changes.successor.parentTaskId,old.id)
  assert.equal(event.changes.successor.originalTaskId,old.id);assert.equal(event.metadata.reason,'audit reason')
  assert.equal(event.metadata.successorId,child.id);assert.equal((await logs(child.id)).length,0)
 }
 const fault=await create()
 const snapshot=await debtDb.task.findUniqueOrThrow({where:{id:fault.id}})
 const history=await logs(fault.id)
 await debtDb.$executeRawUnsafe(`CREATE FUNCTION e06_fail_task_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."entityType" = 'task' AND NEW."entityId" = '${fault.id}' THEN RAISE EXCEPTION 'E06_TEST_AUDIT_FAILURE'; END IF; RETURN NEW; END $$`)
 try{
  await debtDb.$executeRawUnsafe('CREATE TRIGGER e06_fail_task_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION e06_fail_task_audit()')
  await call(path(fault.id),{title:'rollback'},500,'PATCH',managerAuth)
  await call(path(fault.id)+'/reschedule',{dueDate:'2027-03-01'},500,'POST',managerAuth)
  await call(path(fault.id),undefined,500,'DELETE',managerAuth)
  assert.deepEqual(await debtDb.task.findUniqueOrThrow({where:{id:fault.id}}),snapshot)
  assert.equal(await debtDb.task.count({where:{parentTaskId:fault.id}}),0)
  assert.deepEqual(await logs(fault.id),history)
 }finally{
  await debtDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS e06_fail_task_audit ON "AuditLog"')
  await debtDb.$executeRawUnsafe('DROP FUNCTION IF EXISTS e06_fail_task_audit()')
 }
 await assert.rejects(debtDb.auditLog.update({where:{id:history[0].id},data:{action:'tamper'}}))
 await assert.rejects(debtDb.auditLog.delete({where:{id:history[0].id}}))
 assert.deepEqual(await logs(fault.id),history)
 const template=await call('/api/org/templates',{title:'E06 audit system '+stamp,rrule:'FREQ=DAILY;COUNT=1',dtStart:'2026-01-01T12:00:00Z',assigneeStrategy:'fixed',fixedAssigneeId:manager.id},201)
 await call('/api/tasks?type=org',undefined,200,'GET',managerAuth)
 const generated=await debtDb.task.findFirstOrThrow({where:{templateId:template.id}})
 assert.equal((await logs(generated.id)).length,0)
 console.log('E06-04: session audit, no-op, concurrent lineage, audit rollback, immutable log and system materialization verified.')
 }
 // E07-01: actual default and reordered pipeline snapshot analytics.
 {
 const defaultStages=await debtDb.dealStage.findMany({where:{pipelineId:pipeline.id},orderBy:{order:'asc'}})
 const first=defaultStages.find(s=>!s.isWonStage&&!s.isLostStage)
 const won=defaultStages.find(s=>s.isWonStage),lost=defaultStages.find(s=>s.isLostStage)
 assert.ok(first&&won&&lost);assert.equal(defaultStages.at(-1).id,lost.id)
 const add=async(p,s,owner,year=2041,deletedAt=null,amount=100)=>debtDb.deal.create({data:{id:crypto.randomUUID(),number:'E07-'+crypto.randomUUID(),title:'E07 conversion',pipelineId:p,stageId:s,managerId:owner,amount,lossReason:s===lost.id?'price':null,createdAt:new Date(year+'-06-15T12:00:00Z'),updatedAt:new Date(),deletedAt}})
 const query=(p,year=2041)=>'?pipelineId='+p+'&period='+year
 const funnel=(p,year=2041,headers=auth)=>call('/api/analytics/funnel'+query(p,year),undefined,200,'GET',headers)
 const team=(p,year=2041)=>call('/api/analytics/team-performance'+query(p,year))
 await add(pipeline.id,first.id,manager.id)
 await add(pipeline.id,won.id,manager.id)
 for(let i=0;i<3;i++)await add(pipeline.id,lost.id,manager.id)
 await add(pipeline.id,won.id,otherManager.id)
 await add(pipeline.id,won.id,manager.id,2040)
 await add(pipeline.id,won.id,manager.id,2041,new Date())
 const f=await funnel(pipeline.id)
 assert.equal(f.summary.totalDeals,6);assert.equal(f.summary.totalAmount,600);assert.equal(f.summary.totalLost,3)
 assert.equal(f.summary.overallConversion,33)
 assert.equal(f.stages.find(s=>s.stageId===won.id).stageToStageConversion,null)
 assert.equal(f.stages.find(s=>s.stageId===lost.id).stageToStageConversion,null)
 const own=await funnel(pipeline.id,2041,managerAuth)
 assert.equal(own.summary.totalDeals,5);assert.equal(own.summary.overallConversion,20);assert.equal(own.summary.totalLost,3)
 const perf=(await team(pipeline.id)).managers.find(x=>x.userId===manager.id)
 assert.equal(perf.dealCount,5);assert.equal(perf.conversion,20);assert.equal(perf.winRate,25)
 assert.equal(perf.wonCount,1);assert.equal(perf.lostCount,3);assert.equal(perf.wonAmount,100)
 await call('/api/analytics/team-performance'+query(pipeline.id),undefined,403,'GET',managerAuth)
 await call('/api/analytics/funnel'+query(pipeline.id),undefined,403,'GET',supplyAuth)
 assert.equal((await funnel(pipeline.id,2040)).summary.overallConversion,100)
 const makePipeline=async(code)=>debtDb.pipeline.create({data:{id:crypto.randomUUID(),code:'e07-'+code+'-'+stamp,name:'E07 '+code}})
 const makeStage=async(p,code,order,isWonStage=false,isLostStage=false)=>debtDb.dealStage.create({data:{id:crypto.randomUUID(),pipelineId:p.id,code,name:code,order,isWonStage,isLostStage}})
 const custom=await makePipeline('reordered'),empty=await makePipeline('empty'),noWon=await makePipeline('no-won')
 const c0=await makeStage(custom,'initial',0),cl=await makeStage(custom,'lost',1,false,true),cw=await makeStage(custom,'won',2,true),cw2=await makeStage(custom,'won2',3,true),cend=await makeStage(custom,'active',4)
 for(const s of [c0,cl,cw,cw2,cend])await add(custom.id,s.id,manager.id)
 const cf=await funnel(custom.id)
 assert.equal(cf.summary.overallConversion,40);assert.equal(cf.summary.totalLost,1)
 assert.equal(cf.stages.find(s=>s.stageId===c0.id).nextStageName,'won')
 for(const s of [cl,cw,cw2,cend])assert.equal(cf.stages.find(x=>x.stageId===s.id).stageToStageConversion,null)
 assert.equal((await team(custom.id)).managers.find(x=>x.userId===manager.id).conversion,40)
 const ns=await makeStage(noWon,'initial',0),nl=await makeStage(noWon,'lost',1,false,true)
 await add(noWon.id,ns.id,manager.id);await add(noWon.id,nl.id,manager.id)
 assert.equal((await funnel(noWon.id)).summary.overallConversion,0)
 assert.equal((await team(noWon.id)).managers.find(x=>x.userId===manager.id).conversion,0)
 for(const p of [empty.id,custom.id]){
  const zero=await funnel(p,2042);assert.equal(zero.summary.totalDeals,0);assert.equal(zero.summary.overallConversion,0)
  assert.ok(zero.stages.every(s=>Number.isFinite(s.conversionRate)&&(s.stageToStageConversion===null||Number.isFinite(s.stageToStageConversion))))
  const z=await team(p,2042);assert.equal(z.summary.totalDeals,0);assert.equal(z.summary.avgConversion,0)
 }
 console.log('E07-01: default/reordered/multi-won/empty/no-won pipelines, period, scope and conversion versus win rate verified.')
 }
 // E07 final: procurement metrics share bounded reporting period and active-project visibility.
 {
 const active=await debtDb.project.create({data:{id:crypto.randomUUID(),externalNumber:'E07-active-'+stamp+'-'+crypto.randomUUID(),name:'E07 active '+stamp,updatedAt:new Date()}})
 const archived=await debtDb.project.create({data:{id:crypto.randomUUID(),externalNumber:'E07-archived-'+stamp+'-'+crypto.randomUUID(),name:'E07 archived '+stamp,deletedAt:new Date(),updatedAt:new Date()}})
 const p='/api/analytics/procurement-metrics?period=2043-06'
 const add=async(projectId,date,amount)=>{
  const pr=await debtDb.purchaseRequest.create({data:{id:crypto.randomUUID(),number:'E07-'+crypto.randomUUID(),projectId,supplierId:supplier.id,createdAt:date,updatedAt:new Date()}})
  const inv=await debtDb.invoice.create({data:{id:crypto.randomUUID(),number:'E07-'+crypto.randomUUID(),projectId,supplierId:supplier.id,purchaseRequestId:pr.id,totalAmount:amount,createdAt:date,updatedAt:new Date()}})
  await debtDb.delivery.create({data:{id:crypto.randomUUID(),projectId,supplierId:supplier.id,invoiceId:inv.id,createdAt:date,updatedAt:new Date()}})
 }
 const before=new Date('2043-05-15T12:00:00Z'),within=new Date('2043-06-15T12:00:00Z'),after=new Date('2043-07-15T12:00:00Z')
 await add(active.id,within,0.1);await add(active.id,within,0.2)
 await add(active.id,before,10);await add(active.id,after,20)
 // E01 forbids new financial links to an archived project. Do not bypass the guard.
 await assert.rejects(add(archived.id,within,30),{code:'P2003'})
 assert.equal(await debtDb.purchaseRequest.count({where:{projectId:archived.id}}),0)
 assert.equal(await debtDb.invoice.count({where:{projectId:archived.id}}),0)
 assert.equal(await debtDb.delivery.count({where:{projectId:archived.id}}),0)
 // Conversely, a project with financial links cannot be archived.
 await call('/api/projects/'+active.id,undefined,409,'DELETE')
 assert.equal((await debtDb.project.findUniqueOrThrow({where:{id:active.id}})).deletedAt,null)
 // Historical archived projects with pre-existing financial links are not
 // manufactured here; their exclusion is checked in the route predicate.

 const report=await call(p)
 assert.equal(report.summary.purchaseRequestCount,2)
 assert.equal(report.summary.invoiceCount,2);assert.equal(report.summary.deliveryCount,2)
 assert.equal(report.summary.totalProcurementSpend,0.3)
 assert.equal(report.topSuppliers.length,1);assert.equal(report.topSuppliers[0].totalAmount,0.3)
 assert.deepEqual(report.monthlyTrend,[{month:'2043-06',amount:0.3}])
 assert.deepEqual(await supplyCall(p),report)
 await call(p,undefined,403,'GET',managerAuth)
 for(const route of ['procurement-metrics','funnel','team-performance'])await call('/api/analytics/'+route+'?period=invalid',undefined,400)
 console.log('E07 final: procurement period boundaries, archive invariants, cent-exact supplier totals and existing RBAC verified.')
 }
} finally { await debtDb.$disconnect() }
// End of the scenario: assert old cookies cannot be reused after revocation.
await call('/api/auth/me',undefined,200,'GET',otherManagerAuth)
await call('/api/auth/logout',{},200,'POST',otherManagerAuth)
await call('/api/auth/me',undefined,401,'GET',otherManagerAuth)
await call('/api/contacts',undefined,401,'GET',otherManagerAuth)
await call('/api/pipelines',undefined,401,'GET',otherManagerAuth)
await call('/api/files/download?key=unknown',undefined,401,'GET',otherManagerAuth)
// Exercise every protected route/method with both missing and revoked credentials.
const manifest=JSON.parse(readFileSync('/app/api-session-manifest.json','utf8'))
assert.ok(manifest.length>=146)
const probes=manifest.flatMap(route=>route.methods.flatMap(method=>[{},otherManagerAuth].map(headers=>({path:route.path,method,headers}))))
for(let offset=0;offset<probes.length;offset+=12){
  await Promise.all(probes.slice(offset,offset+12).map(async probe=>{
    const response=await fetch(new URL(probe.path,base),{method:probe.method,headers:probe.headers,redirect:'manual'})
    await response.arrayBuffer()
    assert.equal(response.status,401,probe.method+' '+probe.path+' must reject missing/revoked credentials')
  }))
}
console.log('E01 API session gate: '+manifest.length+' protected routes, '+probes.length+' rejected requests.')
const revokedPage=await fetch(new URL('/deals',base),{headers:otherManagerAuth,redirect:'manual'})
assert.ok([302,303,307,308].includes(revokedPage.status))
assert.equal(new URL(revokedPage.headers.get('location'),base).pathname,'/login')
await call('/api/users/'+supplyUser.id,{isActive:false},200,'PATCH')
await call('/api/auth/me',undefined,401,'GET',supplyAuth)
await call('/api/users/'+supplyUser.id,{isActive:true},200,'PATCH')
await call('/api/auth/me',undefined,401,'GET',supplyAuth)
await call('/api/users/'+accountantUser.id,{password:crypto.randomUUID()},200,'PATCH')
await call('/api/auth/me',undefined,401,'GET',accountantAuth)
await financeCall('/api/finance/summary',undefined,401,'GET')
await call('/api/users/'+manager.id,{roleCodes:['installer']},200,'PATCH')
await call('/api/auth/me',undefined,401,'GET',managerAuth)
await call('/api/auth/me',undefined,200,'GET')
console.log('Session replay denied after logout, reactivation, password reset and role replacement.')
console.log('PASS '+project.id+': deal, contract, 70/30, specification, two orders, SMTP/IMAP, manual mail assignment, material guard, bank replay, delivery, installation with payment exception ('+earlyJob.id+'), act, bonus, closure, warranty and 25% margin.')
