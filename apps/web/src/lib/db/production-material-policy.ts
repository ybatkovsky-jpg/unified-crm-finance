export function canConfirmPartnerMaterials(roles:readonly string[]){
 return roles.some(role=>['admin','director','supply'].includes(role))
}
export function partnerMaterialsReady(mode:string|null,confirmedAt:Date|null){
 return mode!=='partner_materials'||confirmedAt!==null
}
export function canChangeMaterialMode(dateConfirmed:Date|null,materialsConfirmed:Date|null,hasIssue:boolean){
 return !dateConfirmed&&!materialsConfirmed&&!hasIssue
}
export function canIssueProductionMaterials(p:{status:string;materialMode:string|null;materialsReceivedAt:Date|null}){
 return p.status==='active'&&p.materialMode!=='partner_materials'&&!!p.materialsReceivedAt
}
