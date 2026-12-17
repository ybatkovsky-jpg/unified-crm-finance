import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'

// Poll from Node; never compile a page-side polling predicate.
export async function pollState(label,read,accept,{timeout=15000,interval=50}={}){
 const end=performance.now()+timeout
 let last
 while(performance.now()<end){
  try{
   last=await read(Math.max(1,Math.min(1000,Math.ceil(end-performance.now()))))
   if(accept(last))return last
  }catch(error){
   if(error?.name!=='TimeoutError')throw error
   last={timeout:error.message.slice(0,250)}
  }
  const remaining=end-performance.now()
  if(remaining>0)await delay(Math.min(interval,remaining))
 }
 assert.fail(label+' did not reach expected state in '+timeout+'ms; last='+JSON.stringify(last))
}

export async function waitForSelectValue(locator,value,{enabled=false}={}){
 await locator.waitFor({state:'visible'})
 return pollState('select value '+value,async timeout=>{
  const count=await locator.count()
  assert.ok(count<=1,'select locator matched multiple elements')
  if(!count)return {count}
  const actual=await locator.inputValue({timeout})
  return {count,value:actual,enabled:!enabled||await locator.isEnabled({timeout})}
 },state=>state.count===1&&state.value===value&&state.enabled)
}
