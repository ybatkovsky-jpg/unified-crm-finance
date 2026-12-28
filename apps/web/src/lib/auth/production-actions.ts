import type {SessionUser} from './session'

export type ProductionAction = 'view'|'create'|'dates'|'metadata'|'materials'|'start'|'complete'|'cancel'|'delete'|'allocation'|'reserve'|'issue'|'stageStructure'|'stageAssign'|'stageExecute'|'mail'
export type ProductionScope = 'all'|'own'|'assigned'|'none'
export function productionActionScope(roles: readonly string[], action: ProductionAction): ProductionScope {
 if(roles.includes('admin')||roles.includes('director'))return 'all'
 if(action==='view'&&(roles.includes('technologist')||roles.includes('supply')))return 'all'
 if(roles.includes('supply')&&(['create','materials','allocation','reserve','issue','mail'] as ProductionAction[]).includes(action))return 'all'
 if(roles.includes('storekeeper')&&(action==='reserve'||action==='issue'))return 'all'
 if(roles.includes('manager_designer')&&(['view','create','dates'] as ProductionAction[]).includes(action))return 'own'
 if(roles.includes('installer')&&action==='view')return 'own'
 if(roles.includes('technologist')&&action==='stageExecute')return 'assigned'
 return 'none'
}
export function permitsProductionAction(actor: Pick<SessionUser,'id'|'roleCodes'>, action: ProductionAction, target:{managerId?:string|null;assigneeId?:string|null}):boolean {
 const scope=productionActionScope(actor.roleCodes,action)
 return scope==='all'||(scope==='own'&&target.managerId===actor.id)||(scope==='assigned'&&target.assigneeId===actor.id)
}
export const productionPatchActions: Readonly<Record<string,ProductionAction>>={
 plannedStartDate:'dates',plannedEndDate:'dates',notes:'metadata',type:'metadata',attributes:'metadata',
 partnerId:'materials',materialMode:'materials',materialsReceived:'materials',partnerMaterialsConfirmed:'materials',progress:'start'
}
export function productionPatchRequiredActions(body:Record<string,unknown>):ProductionAction[]|null {
 const actions=new Set<ProductionAction>()
 for(const key of Object.keys(body)){
  if(key==='status'){
   if(body.status==='completed')actions.add('complete')
   else if(['planning','active','paused'].includes(body.status as string))actions.add('start')
   else return null
  }else if(Object.prototype.hasOwnProperty.call(productionPatchActions,key))actions.add(productionPatchActions[key])
  else return null
 }
 return [...actions]
}
export function stagePatchRequiredActions(body:Record<string,unknown>):ProductionAction[]|null {
 const actions=new Set<ProductionAction>()
 for(const key of Object.keys(body)){
  if(['code','name','order'].includes(key))actions.add('stageStructure')
  else if(key==='assigneeId')actions.add('stageAssign')
  else if(['status','notes','delayReason','customReason','expectedCompletionDate'].includes(key))actions.add('stageExecute')
  else if(['startDate','endDate','completedAt'].includes(key))actions.add('stageStructure')
  else return null
 }
 return [...actions]
}
