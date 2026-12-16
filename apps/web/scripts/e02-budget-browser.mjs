import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'

const origin='http://127.0.0.1:3028'
if(process.env.GITHUB_ACTIONS!=='true') throw Error('Run only in isolated GitHub Actions CRM')
const out=path.join(process.env.RUNNER_TEMP,'signature-report')
await fs.mkdir(out,{recursive:true})
const browser=await chromium.launch()
const context=await browser.newContext({viewport:{width:1440,height:900},locale:'ru-RU'})
const page=await context.newPage()
const failures=[]
page.on('pageerror',e=>failures.push(String(e)))
const call=async(url,data)=>{
  const response=data===undefined?await context.request.get(origin+url):await context.request.post(origin+url,{data})
  if(!response.ok()) throw Error(url+' HTTP '+response.status()+' '+await response.text())
  const json=await response.json();return json.data??json
}
const waitReport=async(endpoint,period,action)=>{
  const responsePromise=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname===endpoint&&u.searchParams.get('period')===period&&r.request().method()==='GET'})
  await action()
  const response=await responsePromise;assert.equal(response.status(),200)
  return (await response.json()).data
}
const choose=async(label,endpoint,period)=>waitReport(endpoint,period,async()=>{
  await page.locator('main [data-slot="select-trigger"]').first().click()
  await page.getByRole('option',{name:label,exact:true}).click()
})
const show=async(route,endpoint,period)=>waitReport(endpoint,period,()=>page.goto(origin+route,{waitUntil:'domcontentloaded'}))
const capture=async(name)=>{await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true)}
try {
  const login=await context.request.post(origin+'/api/auth/login',{data:{email:process.env.CRM_BOOTSTRAP_ADMIN_EMAIL,password:process.env.CRM_BOOTSTRAP_ADMIN_PASSWORD}})
  assert.equal(login.status(),200)
  const [pipeline]=await call('/api/pipelines')
  const stages=(await call('/api/pipelines/'+pipeline.id)).DealStage
  const stage=stages.find(x=>!x.isWonStage&&!x.isLostStage&&x.code!=='contract')
  const client=await call('/api/contacts',{type:'person',firstName:'Тестовый',lastName:'Заказчик',phone:'+70000000001',email:'e02@example.invalid'})
  const deal=await call('/api/deals',{title:'E02 Browser Budget',contactId:client.id,pipelineId:pipeline.id,stageId:stage.id,amount:1000})
  const {project}=await call('/api/deals/'+deal.id+'/convert-to-project',{})
  const category=await call('/api/categories',{name:'E02 Browser Expense',type:'expense'})
  const now=new Date(),year=now.getFullYear()-1,current=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')
  for(const [period,amount] of [[String(year),120.05],[year+'-Q1',60.01],[year+'-02',30.03]]){
    for(const projectId of [project.id,null])await call('/api/budgets',{categoryId:category.id,projectId,period,amount})
  }
  const planEndpoint='/api/accounting/plan-fact'
  await show('/accounting/plan-fact',planEndpoint,current)
  for(const [label,period,expected] of [['Февраль '+year,year+'-02',30.03],['1 квартал '+year,year+'-Q1',70.04],['Год '+year,String(year),160.06]]){
    const data=await choose(label,planEndpoint,period)
    assert.equal(data.summary.totalPlanned,expected)
    const categoryRow=page.getByRole('row').filter({hasText:'E02 Browser Expense'})
    await categoryRow.waitFor()
    assert.match(await categoryRow.textContent(),new RegExp(expected.toFixed(2).replace('.',',')))
    await page.getByText(/Месяц заменяет квартал/i).first().waitFor()
    await capture('plan-fact-'+period)
  }
  const financeEndpoint='/api/finance/summary'
  await show('/finance',financeEndpoint,current)
  for(const [label,period,expected] of [['Февраль '+year,year+'-02',60.06],['1 квартал '+year,year+'-Q1',140.08],['Год '+year,String(year),320.12],['Всё время (без плана)','all',null]]){
    const data=await choose(label,financeEndpoint,period)
    assert.equal(data.budgets.totalBudgeted,expected)
    await page.getByText(/Подтверждённые проводки \(кассовый контур\)/).waitFor()
    if(period==='all')await page.getByText('Нет ограниченного периода',{exact:true}).waitFor()
    else await page.getByText(new RegExp(expected.toFixed(2).replace('.',',')+'.*эффективный план')).waitFor()
    await capture('finance-'+period)
  }
  const margin=await show('/analytics/margin','/api/analytics/margin','all')
  assert.equal(margin.budgetComparisonAvailable,false)
  assert.equal(margin.projects.find(p=>p.projectId===project.id).budgetUsage,null)
  const row=page.getByRole('row').filter({hasText:'E02 Browser Budget'})
  await row.getByTestId('margin-budget-usage').waitFor()
  assert.equal((await row.getByTestId('margin-budget-usage').textContent()).trim(),'—')
  await capture('margin-all')
  const widgetResponse=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/budgets'&&u.searchParams.get('projectId')===project.id})
  await page.goto(origin+'/projects/'+project.id,{waitUntil:'domcontentloaded'})
  const wr=await widgetResponse;assert.equal(wr.status(),200)
  const plan=(await wr.json()).effectivePlan
  assert.deepEqual(plan.years,[{year:String(year),income:0,expense:160.06}])
  assert.equal(plan.overriddenMonthShares,4)
  await page.getByText('Эффективный план по годам',{exact:true}).waitFor()
  assert.match(await page.getByTestId('effective-budget-year').textContent(),/160,06/)
  assert.equal(await page.getByTestId('effective-budget-row').count(),3)
  await page.getByText(/Замещено долей: 4/).waitFor()
  await page.getByTestId('effective-budget-year').scrollIntoViewIfNeeded()
  await capture('budget-widget')
  // E02-03: exercise the changed debt UI through actual authenticated finance writes.
  const incomeCategory=await call('/api/categories',{name:'E02 Browser Income',type:'income'})
  const receipt=amount=>call('/api/transactions',{projectId:project.id,categoryId:incomeCategory.id,date:new Date().toISOString(),type:'income',amount,status:'confirmed'})
  await receipt(999.99)
  const debtsEndpoint='/api/finance/debts'
  const cent=await show('/finance/debts',debtsEndpoint,null)
  assert.equal(cent.receivables.find(r=>r.projectId===project.id).amount,0.01)
  const debtRow=page.getByRole('row').filter({has:page.locator('a[href="/projects/'+project.id+'"]')})
  await debtRow.waitFor()
  assert.match(await debtRow.getByRole('cell').nth(4).textContent(),/^0,01/)
  await capture('debts-one-kopeck')
  await receipt(0.02)
  const advance=await show('/finance/debts',debtsEndpoint,null)
  assert.ok(!advance.receivables.some(r=>r.projectId===project.id))
  assert.equal(advance.overpayments.find(r=>r.projectId===project.id).amount,0.01)
  await page.getByText('Нет дебиторской задолженности',{exact:true}).waitFor()
  await page.getByText(/Переплата отдельно: 0,01/).waitFor()
  await capture('debts-advance')
  const order=await show('/projects/'+project.id,'/api/projects/'+project.id+'/finances',null)
  assert.equal(order.receivable,0);assert.equal(order.overpayment,0.01)
  await page.locator('#order-finances').getByText(/Переплата отдельно: 0,01/).waitFor()
  await page.locator('#order-finances').scrollIntoViewIfNeeded()
  await capture('order-finances-advance')
  console.log('E02-03 browser: one-kopeck debt and separate advance rendered on real debt/order screens')
  // E02-04: import real statement via UI and verify exact cents and manual review.
  const bankContent='15.02.2095;Тестовый банк;Приход;0,10\n15.02.2095;Тестовый банк;Приход второй;0,20\n15.02.2095;Тестовый банк;Расход;-0,31'
  await show('/finance/statements','/api/finance/statements',null)
  const input=page.getByLabel('Выбрать выписку')
  const uploadBank=async(name)=>{
    const responsePromise=page.waitForResponse(r=>r.url().endsWith('/api/finance/statements/import')&&r.request().method()==='POST')
    await input.setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(bankContent)})
    const response=await responsePromise;assert.equal(response.status(),201)
    return (await response.json()).data
  }
  const bank=await uploadBank('e02-04-browser.txt')
  assert.equal(bank.totalIncome,0.3);assert.equal(bank.totalExpense,0.31)
  await page.getByText(/приход 0,30.*расход 0,31/).waitFor()
  const bankList=page.getByRole('button').filter({hasText:'3 транзакций'})
  await bankList.waitFor();assert.equal(await bankList.count(),1)
  await capture('bank-statement-exact')
  const replay=await uploadBank('renamed-browser.txt')
  assert.equal(replay.id,bank.id)
  await bankList.waitFor();assert.equal(await bankList.count(),1)
  const bankDetailPromise=page.waitForResponse(r=>r.url().endsWith('/api/finance/statements/'+bank.id)&&r.request().method()==='GET')
  await bankList.click();assert.equal((await bankDetailPromise).status(),200)
  await page.getByText('Транзакции выписки',{exact:true}).waitFor()
  const matchPromise=page.waitForResponse(r=>r.url().endsWith('/api/finance/statements/'+bank.id+'/match')&&r.request().method()==='POST')
  await page.getByRole('button',{name:'Авто-сверка'}).click()
  const matchResponse=await matchPromise;assert.equal(matchResponse.status(),200)
  const match=(await matchResponse.json()).data
  assert.equal(match.total,1);assert.equal(match.matched,0)
  await page.getByText(/Предложения: 0; требуют ручного разбора: 1/).waitFor()
  await capture('bank-statement-manual-review')
  console.log('E02-04 browser: exact signed totals, renamed import replay and manual review rendered')
  // E02-05: actual close and reopen via authorized UI, required reason, rejected ledger write.
  const periodEndpoint='/api/accounting/periods', testPeriod='2092-01'
  await show('/accounting/periods',periodEndpoint,null)
  await page.getByLabel('Период',{exact:true}).fill(testPeriod)
  await page.getByLabel('Примечание',{exact:true}).fill('Проверка закрытия в браузере')
  const closePromise=page.waitForResponse(r=>r.url().endsWith(periodEndpoint+'/close')&&r.request().method()==='POST')
  await page.getByRole('button',{name:'Закрыть период',exact:true}).click()
  const closeResponse=await closePromise;assert.equal(closeResponse.status(),201)
  const closed=(await closeResponse.json()).data
  const periodRow=page.getByTestId('period-'+testPeriod)
  await periodRow.getByText('Закрыт',{exact:true}).waitFor()
  await capture('period-closed')
  const payload={projectId:project.id,categoryId:incomeCategory.id,date:'2092-01-15T12:00:00Z',type:'income',amount:0.01,status:'confirmed'}
  const rejected=await context.request.post(origin+'/api/transactions',{data:payload})
  assert.equal(rejected.status(),409);assert.match((await rejected.json()).message,/2092-01/)
  await periodRow.getByRole('button',{name:'Переоткрыть',exact:true}).click()
  const reopenButton=periodRow.getByRole('button',{name:'Подтвердить переоткрытие'})
  assert.equal(await reopenButton.isDisabled(),true)
  await periodRow.getByLabel('Причина переоткрытия').fill('Контрольный аудит браузера')
  const reopenPromise=page.waitForResponse(r=>r.url().endsWith(periodEndpoint+'/'+closed.id+'/reopen')&&r.request().method()==='POST')
  await reopenButton.click()
  const reopened=await reopenPromise;assert.equal(reopened.status(),200)
  assert.equal((await reopened.json()).data.isReopened,true)
  await periodRow.getByText('Переоткрыт',{exact:true}).waitFor()
  await periodRow.getByText('Причина: Контрольный аудит браузера',{exact:true}).waitFor()
  assert.equal((await context.request.post(origin+'/api/transactions',{data:payload})).status(),201)
  await capture('period-reopened')
  const parent=await call(periodEndpoint+'/close',{period:'2092-Q1',note:'Проверка родительского периода'})
  await show('/accounting/periods',periodEndpoint,null)
  await periodRow.getByText('Вложенный период всё ещё заблокирован закрытым родительским периодом.',{exact:true}).waitFor()
  const inherited=await context.request.post(origin+'/api/transactions',{data:payload})
  assert.equal(inherited.status(),409);assert.match((await inherited.json()).message,/2092-Q1/)
  await capture('period-parent-lock')
  await call(periodEndpoint+'/'+parent.id+'/reopen',{reason:'Проверка снятия родительской блокировки'})
  await show('/accounting/periods',periodEndpoint,null)
  await periodRow.getByText('Переоткрыт',{exact:true}).waitFor()
  assert.equal(await periodRow.getByText(/Вложенный период всё ещё заблокирован/).count(),0)
  assert.equal((await context.request.post(origin+'/api/transactions',{data:payload})).status(),201)
  console.log('E02-05 browser: authorized close, blocked posting, mandatory reopen reason, successful posting after reopen, inherited parent lock and warning verified')
  // E03-02: loss reason is read-only in the edit form; existing transition UI reopens.
  const lostStage=stages.find(x=>x.isLostStage)
  const funnel=await call('/api/deals',{title:'E03-02 Browser Transition',contactId:client.id,pipelineId:pipeline.id,stageId:stage.id,amount:0})
  const moveEndpoint='/api/deals/'+funnel.id+'/move'
  await call(moveEndpoint,{stageId:lostStage.id,lossReason:'competitor'})
  await show('/deals/'+funnel.id,'/api/deals/'+funnel.id,null)
  await page.getByRole('button',{name:'Изменить',exact:true}).click()
  const reasonView=page.getByTestId('deal-loss-reason-readonly')
  await reasonView.waitFor();assert.equal((await reasonView.textContent()).trim(),'Выбрал конкурента')
  assert.equal(await page.locator('textarea#lossReason').count(),0)
  await capture('deal-loss-reason-protected')
  const rejectReason=await context.request.patch(origin+'/api/deals/'+funnel.id,{data:{lossReason:'other'}})
  assert.equal(rejectReason.status(),409)
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/deals/'+funnel.id)&&r.request().method()==='PATCH')
  await page.getByRole('button',{name:'Сохранить',exact:true}).click()
  const savedResponse=await saved;assert.equal(savedResponse.status(),200)
  assert.equal(savedResponse.request().postDataJSON().lossReason,undefined)
  await reasonView.waitFor({state:'hidden'})
  const result=await call(moveEndpoint,{stageId:stage.id})
  assert.equal(result.closedAt,null);assert.equal(result.actualCloseDate,null);assert.equal(result.lossReason,null)
  await show('/deals/'+funnel.id,'/api/deals/'+funnel.id,null)
  await page.getByRole('button',{name:'Изменить',exact:true}).waitFor()
  assert.equal(await page.getByText('Выбрал конкурента',{exact:true}).count(),0)
  await capture('deal-reopened')
  console.log('E03-02 browser: protected loss reason, ordinary edit preserves reason, reopened deal has no active refusal')

  // E04-02: actual browser reservation workflow, no mocked network responses.
  const rd=await call('/api/deals',{title:'E04 Browser Reserve',contactId:client.id,pipelineId:pipeline.id,stageId:stage.id,amount:0})
  const {project:rp}=await call('/api/deals/'+rd.id+'/convert-to-project',{})
  const rs=await call('/api/counterparties',{name:'E04 Browser Supplier',type:'supplier',email:'e04@example.invalid'})
  const material='E04 Browser Material',article='E04-BROWSER-RESERVE'
  const rb=await call('/api/bom',{projectId:rp.id,items:[{rowNumber:1,name:material,article,quantity:6,unit:'шт',price:25,supplierId:rs.id}]})
  await call('/api/bom/'+rb.id+'/lock',{})
  const stock=await call('/api/warehouse',{name:material,article,quantity:10})
  const stockEndpoint='/api/warehouse/'+stock.id
  const verifyStock=async(total,reserved,available)=>{
    const data=await call(stockEndpoint)
    assert.deepEqual([data.quantity,data.reservedQty,data.availableQty],[total,reserved,available])
  }
  await show('/procurement/purchase-requests','/api/purchase-requests',null)
  await page.getByRole('button',{name:'Создать из спецификации',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.locator('#projectId').fill('E04 Browser Reserve')
  await page.getByRole('option').filter({hasText:'E04 Browser Reserve'}).click()
  await dialog.getByRole('button',{name:'Предпросмотр групп'}).click()
  await dialog.getByText('Свободно: 10 · резерв: 0 шт',{exact:true}).waitFor()
  await capture('e04-reservation-preview')
  let submissions=0
  const countPost=request=>{if(new URL(request.url()).pathname==='/api/purchase-requests'&&request.method()==='POST')submissions++}
  page.on('request',countPost)
  const responsePromise=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/purchase-requests'&&r.request().method()==='POST')
  const createButton=dialog.getByRole('button',{name:'Создать 1 запрос(ов)',exact:true})
  await createButton.evaluate(el=>{el.click();el.click()})
  const response=await responsePromise;assert.equal(response.status(),201)
  const request=(await response.json()).data
  await dialog.getByText(/Запрошенные складские резервы сохранены/).waitFor()
  assert.equal(submissions,1)
  await verifyStock(10,6,4)
  const prs=await call('/api/purchase-requests?projectId='+rp.id)
  assert.equal(prs.length,1)
  page.off('request',countPost)
  await dialog.getByRole('button',{name:'Готово'}).click()
  await show('/procurement/warehouse/'+stock.id,stockEndpoint,null)
  await page.getByText('Резерв',{exact:true}).first().waitFor()
  await page.getByText('Доступно',{exact:true}).first().waitFor()
  await capture('e04-reserved-stock')
  await page.goto(origin+'/projects/'+rp.id,{waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:'Списать со склада',exact:true}).click()
  const issueDialog=page.getByRole('dialog',{name:'Списать материал на заказ',exact:true})
  const stockSelect=issueDialog.getByRole('combobox',{name:'Складская позиция',exact:true})
  await stockSelect.locator('option[value="'+stock.id+'"]').waitFor({state:'attached'})
  assert.equal(await stockSelect.count(),1)
  await stockSelect.selectOption(stock.id)
  assert.equal(await stockSelect.inputValue(),stock.id)
  assert.match(await stockSelect.textContent(),/свободно 4 · общий резерв 6/)
  assert.equal(await issueDialog.getByRole('combobox',{name:'Производственный наряд',exact:true}).inputValue(),'')
  await issueDialog.locator('input[type="number"]').fill('5')
  const issuePromise=page.waitForResponse(r=>r.url().endsWith(stockEndpoint+'/transactions')&&r.request().method()==='POST')
  await issueDialog.getByRole('button',{name:'Подтвердить списание'}).click()
  assert.equal((await issuePromise).status(),201)
  await issueDialog.waitFor({state:'hidden'})
  await verifyStock(5,1,4)
  await show('/procurement/purchase-requests/'+request.id,'/api/purchase-requests/'+request.id,null)
  const lineId=request.PurchaseRequestItem[0].id
  const detail=await call('/api/purchase-requests/'+request.id)
  assert.equal(detail.items.length,1)
  assert.equal(detail.items[0].id,lineId)
  assert.equal(detail.items[0].bomItem.name,material)
  const releaseButton=page.getByRole('row').filter({hasText:material}).filter({has:page.getByRole('button',{name:'Отменить резерв',exact:true})}).getByRole('button',{name:'Отменить резерв',exact:true})
  await releaseButton.waitFor({state:'visible'})
  const releasePath='/api/purchase-requests/items/'+lineId+'/reservation'
  const [released]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===releasePath&&r.request().method()==='DELETE'),
    releaseButton.click()
  ])
  assert.equal(released.status(),200)
  assert.equal((await released.json()).data.id,lineId)
  await verifyStock(5,0,5)
  await show('/procurement/warehouse/'+stock.id,stockEndpoint,null)
  await page.getByText('Доступно',{exact:true}).first().waitFor()
  await capture('e04-released-stock')
  console.log('E04-02 browser: real create, double-click guard, available/reserved preview, own reserved issue and cancellation verified')
  // E04-04: real send and resend with double-click guard.
  const mailRoot='/api/purchase-requests/'+request.id
  await show('/procurement/purchase-requests/'+request.id,mailRoot,null)
  for(const [action,label] of [['send','Отправить'],['resend','Отправить повторно']]){
    let count=0
    const observe=req=>{if(new URL(req.url()).pathname===mailRoot+'/'+action&&req.method()==='POST')count++}
    page.on('request',observe)
    const button=page.getByRole('button',{name:label,exact:true})
    await button.waitFor()
    const result=page.waitForResponse(r=>new URL(r.url()).pathname===mailRoot+'/'+action&&r.request().method()==='POST')
    await button.evaluate(el=>{el.click();el.click()})
    const sent=await result;assert.equal(sent.status(),200)
    assert.equal((await sent.json()).data.status,'sent')
    await page.getByRole('button',{name:'Отправить повторно',exact:true}).waitFor()
    await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Отправить повторно')?.disabled)
    assert.equal(count,1)
    page.off('request',observe)
  }
  await capture('e04-purchase-mail')
  const anon=await browser.newContext()
  try{assert.equal((await anon.request.post(origin+mailRoot+'/send',{data:{}})).status(),401)}finally{await anon.close()}
  console.log('E04-04 browser: send/resend double-click guard and anonymous API denial verified')
  // E07-01: corrected metric caption and terminal-stage display on actual page.
  const e07Funnel=await show('/analytics/funnel','/api/analytics/funnel','all')
  await page.getByText('Выигранные / все сделки',{exact:true}).waitFor()
  const summary=page.getByText('Общая конверсия',{exact:true}).locator('..')
  assert.match(await summary.textContent(),new RegExp(e07Funnel.summary.overallConversion+'%'))
  assert.equal(await page.getByText('Конверсия в '+stages.find(s=>s.isLostStage).name+':',{exact:false}).count(),0)
  for(const stage of e07Funnel.stages.filter(s=>s.stageToStageConversion===null)){
    const row=page.getByRole('row').filter({has:page.getByRole('cell',{name:stage.stageName,exact:true})})
    assert.equal((await row.locator('td').last().textContent()).trim(),'—')
  }
  await capture('e07-funnel-conversion')
  assert.deepEqual(failures,[])
  console.log('E02-02 browser: month/quarter/year plan and finance, all margin, effective widget verified')
}finally{
  await context.close()
  await browser.close()
}
