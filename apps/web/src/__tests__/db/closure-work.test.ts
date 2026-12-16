import {describe,it,expect} from 'vitest';
import {summarizeOrderWork} from '@/lib/db/closure-work';
describe('order work readiness',()=>{
 const readyProduction={status:'completed',ProductionStage:[{code:'DOSTAVKA',status:'pending',completedAt:null},{code:'MONTAZH',status:'pending',completedAt:null}]};
 const order={Production:[readyProduction],Delivery:[{status:'delivered'}],Installation:[{status:'completed'}]};
 it('uses actual terminal work records without fabricating legacy template completions',()=>{
  const before=JSON.stringify(order);
  expect(summarizeOrderWork(order)).toEqual({production:0,delivery:0,installation:0,ready:true});
  expect(JSON.stringify(order)).toBe(before);
 });
 it.each(['pending','shipped','in_transit'])('blocks actual unfinished delivery %s even with manufacturing ready',status=>{
  expect(summarizeOrderWork({...order,Delivery:[{status:'delivered'},{status}]})).toEqual({production:0,delivery:1,installation:0,ready:false});
 });
 it.each(['planned','advance_paid','started'])('blocks actual unfinished installation %s',status=>{
  expect(summarizeOrderWork({...order,Installation:[{status}]}).ready).toBe(false);
 });
 it.each(['planning','active','paused'])('blocks non-ready production %s',status=>{
  expect(summarizeOrderWork({...order,Production:[{status}]}).ready).toBe(false);
 });
 it('retains existing no-work and cancelled-work semantics',()=>{
  expect(summarizeOrderWork({Production:[],Delivery:[],Installation:[]}).ready).toBe(true);
  expect(summarizeOrderWork({Production:[],Delivery:[{status:'cancelled'}],Installation:[{status:'cancelled'}]}).ready).toBe(true);
 });
});
