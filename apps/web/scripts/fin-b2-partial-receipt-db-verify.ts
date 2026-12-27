import { PrismaClient } from '@prisma/client'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { receivePurchaseItemPartial } from '@/lib/db/purchase-receipt'
import { disconnectPrisma } from '@/lib/db/prisma'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
const root=new PrismaClient();const RUN=process.env.PRCRUN||`prc-${Date.now()}`;const now=new Date();const M=1_000_000n
function assert(c:unknown,m:string):asserts c{if(!c)throw new Error(m)}
async function main(){
 const actor:any={id:`${RUN}-actor`,email:`${RUN}@invalid`,name:'PRC verify',roleCodes:['admin'],isActive:true}
 const ctc=`${RUN}-customer`,cid=`${RUN}-contract`,projectId=`${RUN}-project`,supplierId=`${RUN}-supplier`,bomId=`${RUN}-bom`,partId=`${RUN}-part`,reqId=`${RUN}-pr`,itemId=`${RUN}-item`,stockId=`${RUN}-stock`
 await root.user.create({data:{id:actor.id,email:actor.email,name:actor.name,passwordHash:'not-login',updatedAt:now}})
 await root.role.create({data:{id:`${RUN}-role-admin`,code:'admin',name:'Admin',updatedAt:now}})
 await root.userRole.create({data:{userId:actor.id,roleId:`${RUN}-role-admin`}})
 await root.contact.create({data:{id:ctc,type:'company',companyName:'PRC customer',updatedAt:now}})
 await root.contract.create({data:{id:cid,number:`NUM-${RUN}`,contactId:ctc,title:'PRC',amount:'100000.00',status:'signed',signedAt:now,updatedAt:now}})
 await root.project.create({data:{id:projectId,externalNumber:`EXT-${RUN}`,name:'PRC verify',contractId:cid,contactId:ctc,contractAmount:'100000.00',managerId:actor.id,updatedAt:now}})
 await root.counterparty.create({data:{id:supplierId,name:'PRC supplier',type:'supplier',updatedAt:now}})
 await root.bOM.create({data:{id:bomId,projectId,status:'draft',updatedAt:now}})
 await root.bOMItem.create({data:{id:partId,bomId,rowNumber:1,name:`PRC material ${RUN}`,article:`ART-${RUN}`,quantity:100,unit:'шт',price:20,isFromWarehouse:true,updatedAt:now}})
 await root.purchaseRequest.create({data:{id:reqId,number:`PRC-${RUN}`,projectId,supplierId,status:'sent',updatedAt:now}})
 await root.purchaseRequestItem.create({data:{id:itemId,requestId:reqId,bomItemId:partId,quantity:100,price:20,itemStatus:'ordered',availableQty:0}})
 await root.warehouseItem.create({data:{id:stockId,name:`PRC material ${RUN}`,article:`ART-${RUN}`,unit:'шт',quantity:0,reservedQty:0,availableQty:0,updatedAt:now}})
 await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:stockId,actorId:actor.id,entryKey:`${RUN}-opening-00001`,quantityMicros:0n,valueKopecks:0n}))
 const concA=await Promise.allSettled([
  receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-a-0001`,quantityMicros:40n*M,valueKopecks:2_080_000n,sourceDocumentRef:'UPD 125'},actor),
  receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-a-0001`,quantityMicros:40n*M,valueKopecks:2_080_000n,sourceDocumentRef:'UPD 125'},actor),
 ])
 if(concA.some(x=>x.status==='rejected'))console.error('PRC09_REJECT',String((concA.find(x=>x.status==='rejected') as any)?.reason?.message))
 assert(concA.every(x=>x.status==='fulfilled'),'PRC09 concurrent identical key replay both fulfill');const a=(concA[0] as PromiseFulfilledResult<any>).value
 assert(a.itemStatus==='partial'&&a.remainingQuantityMicros==='60000000'&&a.receivedValueKopecks==='2080000','PRC01 first40 partial remaining60 actual2,080,000')
 const replay=await receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-a-0001`,quantityMicros:40n*M,valueKopecks:2_080_000n,sourceDocumentRef:'UPD 125'},actor);assert(replay.replayed===true,'PRC07 replay')
 let changed='';try{await receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-a-0001`,quantityMicros:40n*M,valueKopecks:2_080_001n,sourceDocumentRef:'UPD 125'},actor)}catch(e){changed=String((e as any)?.message||e)};assert(changed.includes('другими параметрами'),'PRC08 changed replay payload rejected')
 let over='';try{await receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-over-0001`,quantityMicros:70n*M,valueKopecks:1n},actor)}catch(e){over=String((e as any)?.message||e)};assert(over.includes('превышает'),'PRC04 over-receipt rejected')
 const conc=await Promise.allSettled([
  receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-b1-0001`,quantityMicros:35n*M,valueKopecks:1_890_000n},actor),
  receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-b2-0001`,quantityMicros:35n*M,valueKopecks:1_890_000n},actor),
 ])
 const won=conc.find(r=>r.status==='fulfilled'),lost=conc.find(r=>r.status==='rejected');if(lost)console.error('EXPECTED_CONCURRENT_OVER_REJECT',String((lost as any).reason?.message||lost.reason))
 assert(won&&lost,'PRC10 two concurrent35 against remaining60: exactly one succeeds one rejected');const b=(won as PromiseFulfilledResult<any>).value
 assert(b.itemStatus==='partial'&&b.remainingQuantityMicros==='25000000'&&b.receivedValueKopecks==='3970000','PRC02 winner second35 partial remaining25')
 let shrink='';try{await root.purchaseRequestItem.update({where:{id:itemId},data:{quantity:50}})}catch(e){shrink=String((e as any)?.message||e)};assert(shrink.includes('FIN_PURCHASE_OVER_RECEIPT'),'PRC16 reducing ordered quantity below received rejected');assert((await root.purchaseRequestItem.findUniqueOrThrow({where:{id:itemId}})).quantity===100,'PRC16 rollback keeps ordered100')
 const closed=await periodCloses.close({period:vladivostokBusinessPeriod(now).periodKey,note:'PRC14 closed period'},actor.id)
 let closedErr='';try{await receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-c-0001`,quantityMicros:25n*M,valueKopecks:1_230_000n},actor)}catch(e){closedErr=String((e as any)?.message||e)};assert(closedErr.length>0&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemId}})===2,'PRC14 closed period rejects final receipt')
 const midItem=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:itemId}});const midV=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:stockId}});assert(midItem.itemStatus==='partial'&&midItem.receivedQuantityMicros===75n*M&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemId}})===2&&await root.financialCommand.findUnique({where:{idempotencyKey:`purchase-receipt:${RUN}-receipt-c-0001`}})===null,'PRC13/14 closed ledger failure rolls back receipt/command/status')
 await periodCloses.reopen(closed.period.id,{reason:'PRC14 retry final receipt in open period'},actor.id)
 const c=await receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-c-0001`,quantityMicros:25n*M,valueKopecks:1_230_000n},actor);assert(c.itemStatus==='received'&&c.remainingQuantityMicros==='0'&&c.receivedValueKopecks==='5200000','PRC03 final25 received actual5,200,000')
 const item=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:itemId}});const v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:stockId},include:{ledgerRows:true}});const rs=await root.purchaseItemReceipt.findMany({where:{purchaseRequestItemId:itemId},orderBy:{createdAt:'asc'}})
 assert(item.itemStatus==='received'&&item.receivedQuantityMicros===100n*M&&item.receivedValueKopecks===5_200_000n&&item.receiptAccountingStatus==='ACTIVE','cumulative item100/5,200,000 ACTIVE received')
 assert(v.quantityMicros===100n*M&&v.valueKopecks===5_200_000n&&v.ledgerRows.length===4,'stock valuation100 units5,200,000 with opening+3 receipts')
 assert(rs.length===3&&rs.reduce((s,r)=>s+r.valueKopecks,0n)===5_200_000n,'three immutable receipt rows sum actual')
 let immutable='';try{await root.purchaseItemReceipt.update({where:{id:rs[0].id},data:{valueKopecks:1n}})}catch(e){immutable=String((e as any)?.message||e)};assert(immutable.includes('FIN_PURCHASE_ITEM_RECEIPT_IMMUTABLE'),'PRC17 receipt journal UPDATE rejected')
 let immutableDelete='';try{await root.purchaseItemReceipt.delete({where:{id:rs[0].id}})}catch(e){immutableDelete=String((e as any)?.message||e)};assert(immutableDelete.includes('FIN_PURCHASE_ITEM_RECEIPT_IMMUTABLE'),'FINAL08 receipt journal DELETE rejected')
 let immutableTruncate='';try{await root.$executeRawUnsafe('TRUNCATE TABLE "PurchaseItemReceipt"')}catch(e){immutableTruncate=String((e as any)?.message||e)};assert(immutableTruncate.includes('FIN_PURCHASE_ITEM_RECEIPT_IMMUTABLE'),'FINAL08 receipt journal TRUNCATE rejected')
 assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemId}})===3,'FINAL08 denied DELETE/TRUNCATE left all three journal rows intact')
 console.log('FINAL08_RECEIPT_JOURNAL_UPDATE_DELETE_TRUNCATE_REJECT_PASS')
 // PRC-20: LEGACY item with historical stock receipt cannot be reopened as ACTIVE partial.
 const legacyPart=`${RUN}-legacy-part`,legacyItem=`${RUN}-legacy-item`,legacyTr=`${RUN}-legacy-tr`
 await root.bOMItem.create({data:{id:legacyPart,bomId,rowNumber:2,name:`PRC legacy ${RUN}`,article:`LEG-${RUN}`,quantity:5,unit:'шт',price:20,isFromWarehouse:true,updatedAt:now}})
 await root.purchaseRequestItem.create({data:{id:legacyItem,requestId:reqId,bomItemId:legacyPart,quantity:5,price:20,itemStatus:'ordered',receiptAccountingStatus:'LEGACY'}})
 await root.warehouseTransaction.create({data:{id:legacyTr,warehouseItemId:stockId,purchaseRequestItemId:legacyItem,type:'in',quantity:1,notes:'historical legacy receipt'}})
 let legacyErr='';try{await receivePurchaseItemPartial(legacyItem,{requestKey:`${RUN}-legacy-0001`,quantityMicros:M,valueKopecks:20_000n},actor)}catch(e){legacyErr=String((e as any)?.message||e)};assert(legacyErr.includes('LEGACY-позиция'),'PRC20 legacy item with prior receipt rejected')
 // New stock card: auto OPENING0/0 then valued RECEIPT atomically.
 const newPart=`${RUN}-new-part`,newItem=`${RUN}-new-item`,newArt=`NEW-${RUN}`
 await root.bOMItem.create({data:{id:newPart,bomId,rowNumber:3,name:`PRC new material ${RUN}`,article:newArt,quantity:10,unit:'шт',price:5,isFromWarehouse:true,updatedAt:now}})
 await root.purchaseRequestItem.create({data:{id:newItem,requestId:reqId,bomItemId:newPart,quantity:10,price:5,itemStatus:'ordered'}})
 await receivePurchaseItemPartial(newItem,{requestKey:`${RUN}-newstock-0001`,quantityMicros:10n*M,valueKopecks:50_000n},actor)
 const newStock=await root.warehouseItem.findFirstOrThrow({where:{article:newArt}});const nv=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:newStock.id},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
 assert(newStock.quantity===10&&nv.status==='ACTIVE'&&nv.quantityMicros===10n*M&&nv.valueKopecks===50_000n&&nv.ledgerRows.length===2&&nv.ledgerRows[0].kind==='OPENING'&&nv.ledgerRows[0].quantityDeltaMicros===0n&&nv.ledgerRows[1].kind==='RECEIPT','new stock auto OPENING0/0 plus RECEIPT')
 // D2A-R08: an exact idempotent replay must also refuse a soft-deleted project; no receipt/ledger side effects.
 const receiptsBeforeDeletedReplay=await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemId}})
 // Fixture-only superuser bypass: historical/financially populated projects cannot normally be soft-deleted.
 // Simulate such a legacy deleted project so the receipt replay guard can be tested in isolation.
 await root.$transaction(async tx=>{await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");await tx.project.update({where:{id:projectId},data:{deletedAt:new Date()}})})
 let deletedReplay='';try{await receivePurchaseItemPartial(itemId,{requestKey:`${RUN}-receipt-a-0001`,quantityMicros:40n*M,valueKopecks:2_080_000n,sourceDocumentRef:'UPD 125'},actor)}catch(e){deletedReplay=String((e as any)?.message||e)}
 await root.$transaction(async tx=>{await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");await tx.project.update({where:{id:projectId},data:{deletedAt:null}})})
 assert(deletedReplay.toLowerCase().includes('не найден'),'D2A-R08 exact replay after project soft-delete must be denied')
 assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemId}})===receiptsBeforeDeletedReplay,'D2A-R08 deleted-project replay left receipt rows unchanged')
 console.log('D2A_R08_DELETED_PROJECT_REPLAY_DENIED_PASS')
 console.log(JSON.stringify({run:RUN,receipts:rs.map(r=>({q:r.quantityMicros.toString(),v:r.valueKopecks.toString(),source:r.sourceKind})),itemStatus:item.itemStatus,receivedQuantityMicros:item.receivedQuantityMicros.toString(),receivedValueKopecks:item.receivedValueKopecks.toString(),stockQuantityMicros:v.quantityMicros.toString(),stockValueKopecks:v.valueKopecks.toString(),replayed:replay.replayed}))
 console.log('FIN_B2_PARTIAL_DIRECT PASS')
}
main().catch(e=>{console.error('FIN_B2_PARTIAL_DIRECT FAIL',e?.stack||e);process.exitCode=1}).finally(async()=>{try{await root.$disconnect()}catch{}try{await disconnectPrisma()}catch{}})
