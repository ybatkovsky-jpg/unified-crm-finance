import { PrismaClient } from '@prisma/client'
import { initializeInventoryValuation, postInventoryIssue, postInventoryReceipt, preclaimInventoryMovement } from '@/lib/db/inventory-valuation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { warehouse } from '@/lib/db/warehouse'
const root=new PrismaClient(); const RUN=process.env.INV_RUN_ID||`inv-basic-${Date.now()}`; const now=new Date(); const M=1_000_000n
function assert(c:unknown,m:string):asserts c{if(!c)throw new Error(m)}
async function main(){
 const actorId=`${RUN}-admin`,itemId=`${RUN}-item`
 await root.user.create({data:{id:actorId,email:`${RUN}@invalid`,name:'INV verify',passwordHash:'not-login',updatedAt:now}})
  await root.role.create({ data: { id: RUN + '-admin-role', code: 'admin', name: 'Test admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actorId, roleId: RUN + '-admin-role' } })
 await root.warehouseItem.create({data:{id:itemId,name:`INV ${RUN}`,article:RUN,quantity:100,reservedQty:0,availableQty:100,updatedAt:now}})
 const tx=root as any
 const opening=await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:itemId,actorId,entryKey:`${RUN}-opening-0001`,quantityMicros:100n*M,valueKopecks:5_000_000n}))
 let v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}}); assert(v.quantityMicros===100n*M&&v.valueKopecks===5_000_000n&&v.status==='ACTIVE','opening100×50000к')
 const rec=await root.$transaction(async tx=>{
  const pre=await preclaimInventoryMovement(tx as any,{kind:'RECEIPT',warehouseItemId:itemId,warehouseTransactionId:`${RUN}-receipt-tr`,actorId,entryKey:`${RUN}-receipt-0001`,valueKopecks:4_000_000n})
  await tx.warehouseItem.update({where:{id:itemId},data:{quantity:150,availableQty:150,updatedAt:new Date()}})
  const tr=await tx.warehouseTransaction.create({data:{id:`${RUN}-receipt-tr`,warehouseItemId:itemId,type:'in',quantity:50}})
  return postInventoryReceipt(tx as any,{warehouseItemId:itemId,warehouseTransactionId:tr.id,actorId,entryKey:`${RUN}-receipt-0001`,valueKopecks:4_000_000n,preclaim:pre})
 })
 v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}}); assert(v.quantityMicros===150n*M&&v.valueKopecks===9_000_000n,'after receipt150/90000к')
 const iss=await root.$transaction(async tx=>{
  const pre=await preclaimInventoryMovement(tx as any,{kind:'ISSUE',warehouseItemId:itemId,warehouseTransactionId:`${RUN}-issue-tr`,actorId,entryKey:`${RUN}-issue-0001`})
  await tx.warehouseItem.update({where:{id:itemId},data:{quantity:90,availableQty:90,updatedAt:new Date()}})
  const tr=await tx.warehouseTransaction.create({data:{id:`${RUN}-issue-tr`,warehouseItemId:itemId,type:'out',quantity:60}})
  return postInventoryIssue(tx as any,{warehouseItemId:itemId,warehouseTransactionId:tr.id,actorId,entryKey:`${RUN}-issue-0001`,preclaim:pre})
 })
 v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}}); const rows=await root.inventoryValuationLedger.findMany({where:{valuationId:v.id},orderBy:{sequence:'asc'}})
 assert(v.quantityMicros===90n*M&&v.valueKopecks===5_400_000n,'after issue90/54000к'); assert(rows.length===3&&rows[2].quantityDeltaMicros===-60n*M&&rows[2].valueDeltaKopecks===-3_600_000n,'issue ledger−60/−36000к')
 const replay=await root.$transaction(tx=>postInventoryReceipt(tx as any,{warehouseItemId:itemId,warehouseTransactionId:`${RUN}-receipt-tr`,actorId,entryKey:`${RUN}-receipt-0001`,valueKopecks:4_000_000n})); assert(replay.replayed===true,'receipt replay')
 assert(await root.inventoryValuationLedger.count({where:{valuationId:v.id}})===3,'replay adds no ledger')
 let changed='';try{await root.$transaction(tx=>postInventoryReceipt(tx as any,{warehouseItemId:itemId,warehouseTransactionId:`${RUN}-receipt-tr`,actorId,entryKey:`${RUN}-receipt-0001`,valueKopecks:4_100_000n}))}catch(e){changed=String((e as any)?.message||e)}
 assert(changed.includes('другими параметрами'),'same command key changed payload rejected409')
 let over='';try{await root.$transaction(async tx=>{const tr=await tx.warehouseTransaction.create({data:{id:`${RUN}-over-tr`,warehouseItemId:itemId,type:'out',quantity:100}});await postInventoryIssue(tx as any,{warehouseItemId:itemId,warehouseTransactionId:tr.id,actorId,entryKey:`${RUN}-over-0001`})})}catch(e){over=String((e as any)?.message||e)}
 assert(over.length>0,'over-issue rejected');assert(await root.warehouseTransaction.count({where:{id:`${RUN}-over-tr`}})===0,'over-issue rollback removes transaction');v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}});assert(v.quantityMicros===90n*M&&v.valueKopecks===5_400_000n,'over-issue leaves valuation unchanged')
 let mismatch='';try{await root.inventoryValuation.update({where:{id:v.id},data:{valueKopecks:v.valueKopecks+1n}})}catch(e){mismatch=String((e as any)?.message||e)}
 assert(mismatch.includes('FIN_INVENTORY_VALUATION_SUM_MISMATCH'),'direct valuation edit without ledger rejected at commit');v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}});assert(v.valueKopecks===5_400_000n,'mismatch rolled back')
 let immutable='';try{await root.inventoryValuationLedger.update({where:{id:rows[0].id},data:{kind:'RECEIPT'}})}catch(e){immutable=String((e as any)?.message||e)};assert(immutable.includes('FIN_INVENTORY_VALUATION_LEDGER_IMMUTABLE'),'ledger update rejected')
 let trunc='';try{await root.$executeRawUnsafe('TRUNCATE "InventoryValuationLedger" CASCADE')}catch(e){trunc=String((e as any)?.message||e)};assert(trunc.includes('FIN_INVENTORY_VALUATION_LEDGER_IMMUTABLE'),'TRUNCATE rejected');assert(await root.inventoryValuationLedger.count({where:{valuationId:v.id}})===3,'ledger survived truncate attempt')
 const period=vladivostokBusinessPeriod(now).periodKey;await periodCloses.close({period,note:'FIN-B.1 closed period test'},actorId)
 let closed='';try{await root.$transaction(async tx=>{await tx.warehouseItem.update({where:{id:itemId},data:{quantity:100,availableQty:100,updatedAt:new Date()}});const tr=await tx.warehouseTransaction.create({data:{id:`${RUN}-closed-tr`,warehouseItemId:itemId,type:'in',quantity:10}});await postInventoryReceipt(tx as any,{warehouseItemId:itemId,warehouseTransactionId:tr.id,actorId,entryKey:`${RUN}-closed-receipt-0001`,valueKopecks:1_000_000n})})}catch(e){closed=String((e as any)?.message||e)}
 assert(closed.includes('CRM_PERIOD_CLOSED'),'closed period rejects valuation ledger insert');assert(await root.warehouseTransaction.count({where:{id:`${RUN}-closed-tr`}})===0,'INV24 ledger failure rollback removes warehouse transaction');assert(await root.financialCommand.findUnique({where:{idempotencyKey:`inventory-valuation:RECEIPT:${RUN}-closed-receipt-0001`}})===null,'INV24 ledger failure rollback removes FinancialCommand');v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}});assert(v.quantityMicros===90n*M&&v.valueKopecks===5_400_000n,'closed period leaves valuation unchanged')
 // Fractional residual: 3 units for 100 kopecks must issue 33,34,33 and finish at zero.
 const closedRow=await root.periodClose.findUniqueOrThrow({where:{period}});await periodCloses.reopen(closedRow.id,{reason:'continue FIN-B.1 fractional test'},actorId)
 const fracId=`${RUN}-frac-item`;await root.warehouseItem.create({data:{id:fracId,name:`INV fraction ${RUN}`,article:`${RUN}-f`,quantity:3,reservedQty:0,availableQty:3,updatedAt:now}})
 await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:fracId,actorId,entryKey:`${RUN}-frac-opening-0001`,quantityMicros:3n*M,valueKopecks:100n}))
 const issued:bigint[]=[]
 for(let i=0;i<3;i++){
  await root.$transaction(async tx=>{await tx.warehouseItem.update({where:{id:fracId},data:{quantity:2-i,availableQty:2-i,updatedAt:new Date()}});const tr=await tx.warehouseTransaction.create({data:{id:`${RUN}-frac-out-${i}`,warehouseItemId:fracId,type:'out',quantity:1}});const r=await postInventoryIssue(tx as any,{warehouseItemId:fracId,warehouseTransactionId:tr.id,actorId,entryKey:`${RUN}-frac-out-key-${i}`,businessDate:now});issued.push(-(await tx.inventoryValuationLedger.findUniqueOrThrow({where:{id:r.ledgerId}})).valueDeltaKopecks)})
 }
 const fv=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:fracId}});assert(issued.join(',')==='33,34,33'&&fv.quantityMicros===0n&&fv.valueKopecks===0n,'fractional sequential issue33/34/33 residual0')
 // Integration: existing warehouse.applyTransaction with active valuation and preclaim before item lock.
 const intId=`${RUN}-integrated-item`;await root.warehouseItem.create({data:{id:intId,name:`INV integrated ${RUN}`,article:`${RUN}-int`,quantity:100,reservedQty:0,availableQty:100,updatedAt:now}})
 await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:intId,actorId,entryKey:`${RUN}-int-opening-0001`,quantityMicros:100n*M,valueKopecks:5_000_000n}))
 await warehouse.applyTransaction(intId,{type:'in',quantity:50,notes:'FIN-B1 valued receipt'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-int-receipt-0001`,valueKopecks:4_000_000n,businessDate:now}})
 await warehouse.applyTransaction(intId,{type:'out',quantity:60,notes:'FIN-B1 valued issue'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-int-issue-0001`,businessDate:now}})
 const iv=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:intId},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
 const wi=await root.warehouseItem.findUniqueOrThrow({where:{id:intId}})
 assert(wi.quantity===90&&wi.availableQty===90&&iv.quantityMicros===90n*M&&iv.valueKopecks===5_400_000n,'warehouse.applyTransaction integrated valued receipt+issue')
 assert(iv.ledgerRows.length===3&&iv.ledgerRows[2].warehouseTransactionId!==null&&iv.ledgerRows[2].kind==='ISSUE'&&iv.ledgerRows[2].valueDeltaKopecks===-3_600_000n,'integrated ledger linked to warehouse movements')
 // INV-18 repeated OPENING and activation of already-active stock.
 const replayOpening=await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:intId,actorId,entryKey:`${RUN}-int-opening-0001`,quantityMicros:100n*M,valueKopecks:5_000_000n}))
 assert(replayOpening.replayed===true,'INV18 same OPENING key replays')
 let reactivate='';try{await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:intId,actorId,entryKey:`${RUN}-int-opening-other-0001`,quantityMicros:90n*M,valueKopecks:5_400_000n}))}catch(e){reactivate=String((e as any)?.message||e)}
 assert(reactivate.includes('уже активирован'),'INV18 second OPENING different key rejected')
 // INV-19 direct physical edit without valuation update is rejected at COMMIT.
 let directEdit='';try{await root.warehouseItem.update({where:{id:intId},data:{quantity:91,availableQty:91,updatedAt:new Date()}})}catch(e){directEdit=String((e as any)?.message||e)}
 assert(directEdit.includes('FIN_INVENTORY_VALUATION_PHYSICAL_MISMATCH'),'INV19 direct ACTIVE stock quantity edit rejected');const wiAfter=await root.warehouseItem.findUniqueOrThrow({where:{id:intId}});assert(wiAfter.quantity===90,'INV19 rollback leaves physical90')
 // INV-20 receipt without confirmed value rejected before mutation.
 const beforeMissing=await root.warehouseTransaction.count({where:{warehouseItemId:intId}});let missing='';try{await warehouse.applyTransaction(intId,{type:'in',quantity:1},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-missing-cost-0001`}})}catch(e){missing=String((e as any)?.message||e)}
 assert(missing.includes('стоимост'),'INV20 missing receipt value rejected');assert(await root.warehouseTransaction.count({where:{warehouseItemId:intId}})===beforeMissing,'INV20 no movement created')
 // INV-22 same command by another actor cannot replay first actor's result.
 const actor2=`${RUN}-other`;await root.user.create({data:{id:actor2,email:`${actor2}@invalid`,name:'INV other actor',passwordHash:'not-login',updatedAt:now}})
 let wrongActor='';try{await root.$transaction(tx=>postInventoryReceipt(tx as any,{warehouseItemId:itemId,warehouseTransactionId:`${RUN}-receipt-tr`,actorId:actor2,entryKey:`${RUN}-receipt-0001`,valueKopecks:4_000_000n}))}catch(e){wrongActor=String((e as any)?.message||e)}
 assert(wrongActor.includes('другими параметрами'),'INV22 replay by another actor rejected')
 // INV-23: explicit historical date is stored in command.createdAt; replay without date must use that stored date, not today's new Date().
 const oldDate=new Date('2026-12-20T03:00:00.000Z'),inv23Key=`${RUN}-inv23-idem-0001`,inv23Entry=`${RUN}-inv23-entry-0001`
 await warehouse.applyTransaction(intId,{type:'in',quantity:5,notes:'INV23 historical date'},undefined,undefined,undefined,undefined,{actorId,idempotencyKey:inv23Key,valuation:{entryKey:inv23Entry,valueKopecks:500_000n,businessDate:oldDate}})
 const stored23=await root.financialCommand.findUniqueOrThrow({where:{idempotencyKey:`inventory-valuation:RECEIPT:${inv23Entry}`}});assert(stored23.createdAt.getTime()===oldDate.getTime(),'INV23 command stores canonical original date')
 const inv23Before=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:intId},include:{ledgerRows:true}})
 const replayedNextDay=await warehouse.applyTransaction(intId,{type:'in',quantity:5,notes:'INV23 historical date'},undefined,undefined,undefined,undefined,{actorId,idempotencyKey:inv23Key,valuation:{entryKey:inv23Entry,valueKopecks:500_000n}})
 const inv23After=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:intId},include:{ledgerRows:true}})
 assert(replayedNextDay.transaction.id===inv23Before.ledgerRows.find(r=>r.kind==='RECEIPT'&&r.warehouseTransactionId===replayedNextDay.transaction.id)?.warehouseTransactionId,'INV23 replay returns original movement')
 assert(inv23After.quantityMicros===inv23Before.quantityMicros&&inv23After.valueKopecks===inv23Before.valueKopecks&&inv23After.ledgerRows.length===inv23Before.ledgerRows.length,'INV23 replay without date adds no valuation movement')
 // Vera re-review P0-02: preclaim value changed before finalization must be detected and rolled back.
 let tampered='';try{await root.$transaction(async tx=>{const trId=`${RUN}-tamper-tr`;const pre=await preclaimInventoryMovement(tx as any,{kind:'RECEIPT',warehouseItemId:intId,warehouseTransactionId:trId,actorId,entryKey:`${RUN}-tamper-entry-0001`,valueKopecks:100_000n});await tx.warehouseItem.update({where:{id:intId},data:{quantity:100,availableQty:100,updatedAt:new Date()}});await tx.warehouseTransaction.create({data:{id:trId,warehouseItemId:intId,type:'in',quantity:5}});await postInventoryReceipt(tx as any,{warehouseItemId:intId,warehouseTransactionId:trId,actorId,entryKey:`${RUN}-tamper-entry-0001`,valueKopecks:200_000n,preclaim:pre})})}catch(e){tampered=String((e as any)?.message||e)}
 assert(tampered.includes('изменились'),'P0-02 preclaim amount change detected');assert(await root.warehouseTransaction.count({where:{id:`${RUN}-tamper-tr`}})===0&&await root.financialCommand.findUnique({where:{idempotencyKey:`inventory-valuation:RECEIPT:${RUN}-tamper-entry-0001`}})===null,'P0-02 tamper rollback removes movement and command');const still23=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:intId}});assert(still23.quantityMicros===inv23Before.quantityMicros&&still23.valueKopecks===inv23Before.valueKopecks,'P0-02 tamper leaves valuation unchanged')
 // Vera re-review P0-04: two valued movements of same item inside one transaction commit successfully.
 await root.$transaction(async tx=>{await warehouse.applyTransaction(intId,{type:'in',quantity:5,notes:'P0-04 first movement'},tx as any,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-same-tx-a-0001`,valueKopecks:500_000n,businessDate:now}});await warehouse.applyTransaction(intId,{type:'in',quantity:5,notes:'P0-04 second movement'},tx as any,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-same-tx-b-0001`,valueKopecks:500_000n,businessDate:now}})})
 const both=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:intId}});const wboth=await root.warehouseItem.findUniqueOrThrow({where:{id:intId}});assert(both.quantityMicros===105n*M&&wboth.quantity===105&&both.valueKopecks===6_900_000n,'P0-04 two movements one tx commit with exact final quantity/value')
 console.log(JSON.stringify({run:RUN,opening:opening.replayed,receipt:rec.replayed,receiptReplay:replay.replayed,issue:iss.replayed,quantityMicros:v.quantityMicros.toString(),valueKopecks:v.valueKopecks.toString(),ledger:rows.map(r=>({kind:r.kind,q:r.quantityDeltaMicros.toString(),v:r.valueDeltaKopecks.toString(),afterQ:r.quantityAfterMicros.toString(),afterV:r.valueAfterKopecks.toString()})),commands:await root.financialCommand.count({where:{actorId,status:'POSTED'}})}))
 console.log('FIN_B1_INV_BASIC PASS')
}
main().catch(e=>{console.error('FIN_B1_INV_BASIC FAIL',e?.stack||e);process.exitCode=1}).finally(async()=>{try{await root.$disconnect()}catch{}try{await disconnectPrisma()}catch{}})
