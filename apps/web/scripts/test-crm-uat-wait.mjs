import test from 'node:test'
import assert from 'node:assert/strict'
import {pollState,waitForSelectValue} from './crm-uat-wait.mjs'

test('poll observes changing state from Node',async()=>{
 let calls=0
 const actual=await pollState('state',async()=>++calls,x=>x===3,{timeout:1000,interval:1})
 assert.equal(actual,3)
})
test('poll fails closed on timeout with last observed state',async()=>{
 await assert.rejects(pollState('never',async()=>({value:'wrong'}),x=>x.value==='correct',{timeout:20,interval:1}),/never.*last=.*wrong/)
})
test('non-transient errors fail without retry',async()=>{
 let calls=0
 await assert.rejects(pollState('error',async()=>{calls++;throw Error('strict-mode')},()=>true),/strict-mode/)
 assert.equal(calls,1)
})
test('select waits for exact value and enabled state, re-reading after render',async()=>{
 let calls=0
 const locator={waitFor:async()=>{},count:async()=>1,inputValue:async()=>++calls<2?'old':'target',isEnabled:async()=>calls>=3}
 const state=await waitForSelectValue(locator,'target',{enabled:true})
 assert.deepEqual(state,{count:1,value:'target',enabled:true})
 assert.equal(calls,3)
})
test('ambiguous selector fails instead of silently matching another control',async()=>{
 await assert.rejects(waitForSelectValue({waitFor:async()=>{},count:async()=>2},'target'),/multiple elements/)
})
