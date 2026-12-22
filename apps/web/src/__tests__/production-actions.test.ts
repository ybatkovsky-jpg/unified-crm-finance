import type {SessionUser} from '@/lib/auth/session'
import {describe,it,expect} from 'vitest'
import {productionActionScope,permitsProductionAction,productionPatchRequiredActions,stagePatchRequiredActions,type ProductionAction} from '@/lib/auth/production-actions'

const actions:ProductionAction[]=['view','create','dates','metadata','materials','start','complete','cancel','delete','allocation','reserve','issue','stageStructure','stageAssign','stageExecute','mail']
const matrix:Record<string,Partial<Record<ProductionAction,string>>>={
 admin:Object.fromEntries(actions.map(a=>[a,'all'])),
 director:Object.fromEntries(actions.map(a=>[a,'all'])),
 supply:{view:'all',create:'all',materials:'all',allocation:'all',reserve:'all',issue:'all',mail:'all'},
 storekeeper:{reserve:'all',issue:'all'},
 manager_designer:{view:'own',create:'own',dates:'own'},
 technologist:{view:'all',stageExecute:'assigned'},
 installer:{view:'own'},
 accountant:{},
}
describe('E2 production action policy',()=>{
 for(const [role,expected] of Object.entries(matrix)){
  for(const action of actions)it(role+' / '+action,()=>expect(productionActionScope([role],action)).toBe(expected[action]??'none'))
 }
 it('does not widen manager ownership with accountant role',()=>{
  const actor:Pick<SessionUser,'id'|'roleCodes'>={id:'me',roleCodes:['manager_designer','accountant']}
  expect(permitsProductionAction(actor,'dates',{managerId:'other'})).toBe(false)
  expect(permitsProductionAction(actor,'dates',{managerId:'me'})).toBe(true)
  expect(permitsProductionAction(actor,'mail',{managerId:'me'})).toBe(false)
 })
 it('restricts technologist to assigned stage',()=>{
  const actor:Pick<SessionUser,'id'|'roleCodes'>={id:'me',roleCodes:['technologist']}
  expect(permitsProductionAction(actor,'stageExecute',{assigneeId:'me'})).toBe(true)
  expect(permitsProductionAction(actor,'stageExecute',{assigneeId:'other'})).toBe(false)
  expect(permitsProductionAction(actor,'stageExecute',{assigneeId:null})).toBe(false)
 })
 it('classifies all fields of mixed production patch',()=>{
  expect(productionPatchRequiredActions({plannedEndDate:'2099-01-01',materialsReceived:true,notes:'x'})).toEqual(['dates','materials','metadata'])
 })
 it('classifies mixed stage execution and assignment',()=>{
  expect(stagePatchRequiredActions({status:'completed',assigneeId:'other'})).toEqual(['stageExecute','stageAssign'])
 })
 for(const key of ['actorId','projectId','actualStartDate','deletedAt','constructor','__proto__']){
  it('rejects unknown production field '+key,()=>expect(productionPatchRequiredActions({notes:'x',[key]:'spoof'})).toBeNull())
 }
 for(const key of ['actorId','productionId','projectId','deletedAt']){
  it('rejects unknown stage field '+key,()=>expect(stagePatchRequiredActions({notes:'x',[key]:'spoof'})).toBeNull())
 }
 it('rejects cancellation via generic patch',()=>expect(productionPatchRequiredActions({status:'cancelled'})).toBeNull())
})
