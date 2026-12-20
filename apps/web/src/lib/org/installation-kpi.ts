export type InstallationKpiRow={status:string;actualEndDate:Date|null;deadlineHistory:{agreedDue:Date;recordedAt:Date}[]}
export function installationKpi(rows:InstallationKpiRow[],week:Date){
 const end=+week+7*86400000
 let total=0,onTime=0,missing=0
 for(const row of rows){
  if(row.status==='cancelled')continue
  // First recorded agreement is the immutable baseline; later agreements remain auditable.
  const baseline=[...row.deadlineHistory].sort((a,b)=>+a.recordedAt-+b.recordedAt)[0]
  if(!baseline){missing++;continue}
  const due=+baseline.agreedDue
  if(due<+week||due>=end)continue
  total++
  if(row.status==='completed'&&row.actualEndDate&&+row.actualEndDate<=due)onTime++
 }
 return {total,onTime,missing,percent:total?100*onTime/total:null}
}
export function validTargets(target:unknown,minimum:unknown):target is number{
 return typeof target==='number'&&typeof minimum==='number'&&Number.isInteger(target)&&Number.isInteger(minimum)&&minimum>=0&&target>=minimum&&target<=100
}
