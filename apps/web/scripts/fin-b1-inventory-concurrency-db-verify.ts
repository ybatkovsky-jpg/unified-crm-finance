/** FIN-B.1 INV-09/10: real concurrent valued receipts and over-issue through warehouse.applyTransaction. */
import { PrismaClient } from '@prisma/client'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { warehouse } from '@/lib/db/warehouse'
import { disconnectPrisma } from '@/lib/db/prisma'
const root=new PrismaClient();const RUN=process.env.INV_CONC_RUN_ID||`invconc-${Date.now()}`;const now=new Date();const M=1_000_000n
function assert(c:unknown,m:string):asserts c{if(!c)throw new Error(m)}
async function main(){
 const actorId=`${RUN}-admin`,itemId=`${RUN}-item`
 await root.user.create({data:{id:actorId,email:`${RUN}@invalid`,name:'INV concurrency',passwordHash:'not-login',updatedAt:now}})
 await root.warehouseItem.create({data:{id:itemId,name:`INV conc ${RUN}`,article:RUN,quantity:100,reservedQty:0,availableQty:100,updatedAt:now}})
 await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:itemId,actorId,entryKey:`${RUN}-opening-0001`,quantityMicros:100n*M,valueKopecks:5_000_000n}))
 const rec=await Promise.allSettled([
  warehouse.applyTransaction(itemId,{type:'in',quantity:50,notes:'concurrent receipt A'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-receipt-a-0001`,valueKopecks:4_000_000n,businessDate:now}}),
  warehouse.applyTransaction(itemId,{type:'in',quantity:30,notes:'concurrent receipt B'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-receipt-b-0001`,valueKopecks:3_000_000n,businessDate:now}}),
 ])
 assert(rec.every(r=>r.status==='fulfilled'),'both concurrent receipts succeed')
 let v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
 assert(v.quantityMicros===180n*M&&v.valueKopecks===12_000_000n,'concurrent receipts totals180/12,000,000')
 assert(v.ledgerRows.length===3&&v.ledgerRows[1].kind==='RECEIPT'&&v.ledgerRows[2].kind==='RECEIPT','opening plus two receipt rows')
 const concurrent=await Promise.allSettled([
  warehouse.applyTransaction(itemId,{type:'out',quantity:100,notes:'concurrent issue A'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-issue-a-0001`,businessDate:now}}),
  warehouse.applyTransaction(itemId,{type:'out',quantity:100,notes:'concurrent issue B'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-issue-b-0001`,businessDate:now}}),
 ])
 const ok=concurrent.filter(r=>r.status==='fulfilled').length,rejected=concurrent.length-ok
 if(rejected)console.error('EXPECTED_ONE_REJECT',concurrent.find(r=>r.status==='rejected')?.reason?.message)
 assert(ok===1&&rejected===1,'two concurrent issues100 against180: exactly one wins')
 v=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
 assert(v.quantityMicros===80n*M&&v.valueKopecks===5_333_333n,'after issue100 residual80 units/5,333,333 kopecks')
 assert(v.ledgerRows.length===4&&v.ledgerRows[3].kind==='ISSUE'&&v.ledgerRows[3].valueDeltaKopecks===-6_666_667n,'only one ISSUE row with rounded cost6,666,667')
 const item=await root.warehouseItem.findUniqueOrThrow({where:{id:itemId}});assert(item.quantity===80&&item.availableQty===80,'physical and valuation quantity agree')
 assert(await root.financialCommand.count({where:{actorId,status:'IN_PROGRESS'}})===0,'no IN_PROGRESS commands after rejected issue rollback')
 // reserve/release change availability only, never valuation/ledger.
 const beforeReserve=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}});const beforeLedger=await root.inventoryValuationLedger.count({where:{valuationId:beforeReserve.id}})
 await warehouse.applyTransaction(itemId,{type:'reserve',quantity:10,notes:'FIN-B1 reserve no valuation'},undefined,undefined,undefined,undefined,{actorId})
 await warehouse.applyTransaction(itemId,{type:'release',quantity:10},undefined,undefined,undefined,undefined,{actorId})
 const afterReserve=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId}});assert(afterReserve.quantityMicros===beforeReserve.quantityMicros&&afterReserve.valueKopecks===beforeReserve.valueKopecks&&await root.inventoryValuationLedger.count({where:{valuationId:beforeReserve.id}})===beforeLedger,'reserve/release leaves valuation and ledger unchanged')
 // INV-11 concurrent receipt and issue: serial order defines result, both valid outcomes must conserve ledger.
 const mixed=await Promise.allSettled([
  warehouse.applyTransaction(itemId,{type:'in',quantity:20,notes:'mixed receipt'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-mixed-receipt-0001`,valueKopecks:2_000_000n,businessDate:now}}),
  warehouse.applyTransaction(itemId,{type:'out',quantity:30,notes:'mixed issue'},undefined,undefined,undefined,undefined,{actorId,valuation:{entryKey:`${RUN}-mixed-issue-0001`,businessDate:now}}),
 ])
 assert(mixed.every(r=>r.status==='fulfilled'),'concurrent receipt and issue both fulfill')
 const vm=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
 assert(vm.quantityMicros===70n*M,'concurrent receipt20 and issue30 from80 leaves70')
 const validValues=[5_133_333n,5_333_333n];assert(validValues.includes(vm.valueKopecks),'mixed outcome follows actual serial order (receipt-first 5,133,333 or issue-first 5,333,333)')
 assert(vm.ledgerRows.reduce((s,r)=>s+r.quantityDeltaMicros,0n)===vm.quantityMicros&&vm.ledgerRows.reduce((s,r)=>s+r.valueDeltaKopecks,0n)===vm.valueKopecks,'mixed ledger sums equal final valuation')
 // INV-21: two concurrent identical warehouse idempotency keys value once and replay the same movement.
 const sameKey=`${RUN}-same-idem-0001`, sameEntry=`${RUN}-same-valuation-entry-0001`
 const rr=await Promise.allSettled([
  warehouse.applyTransaction(itemId,{type:'in',quantity:10,notes:'same key replay'},undefined,undefined,undefined,undefined,{actorId,idempotencyKey:sameKey,valuation:{entryKey:sameEntry,valueKopecks:1_000_000n,businessDate:now}}),
  warehouse.applyTransaction(itemId,{type:'in',quantity:10,notes:'same key replay'},undefined,undefined,undefined,undefined,{actorId,idempotencyKey:sameKey,valuation:{entryKey:sameEntry,valueKopecks:1_000_000n,businessDate:now}}),
 ])
 if(rr.some(r=>r.status==='rejected'))console.error('REPLAY_REJECT',rr.find(r=>r.status==='rejected')?.reason?.message)
 assert(rr.every(r=>r.status==='fulfilled'),'INV21 both concurrent same-key calls fulfill')
 const vr=await root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:itemId},include:{ledgerRows:true}})
 assert(vr.quantityMicros===80n*M&&vr.valueKopecks===vm.valueKopecks+1_000_000n&&vr.ledgerRows.length===vm.ledgerRows.length+1,'INV21 one physical/valuation receipt only')
 console.log(JSON.stringify({run:RUN,receiptsFulfilled:2,quantityMicros:v.quantityMicros.toString(),valueKopecks:v.valueKopecks.toString(),concurrentIssuesFulfilled:ok,rejected,reserveValuationUnchanged:true,mixedFinalQuantityMicros:vm.quantityMicros.toString(),mixedFinalValueKopecks:vm.valueKopecks.toString(),sameKeyConcurrentFulfilled:2,sameKeyFinalQuantity:vr.quantityMicros.toString(),sameKeyFinalValue:vr.valueKopecks.toString(),ledgerRows:vr.ledgerRows.length,inProgress:0}))
 console.log('FIN_B1_INV_CONCURRENCY PASS')
}
main().catch(e=>{console.error('FIN_B1_INV_CONCURRENCY FAIL',e?.stack||e);process.exitCode=1}).finally(async()=>{try{await root.$disconnect()}catch{}try{await disconnectPrisma()}catch{}})
