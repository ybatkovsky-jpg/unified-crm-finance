export type ReportTask={id:string;title:string;status:string;createdAt:Date;dueDate:Date|null;control:{phase:string;requiresAcceptance:boolean;acceptedAt:Date|null}|null;graphWork?:{status:string}|null;processStep?:{status:string}|null}
export type ReportRow={id:string;title:string;taskId:string|null;reason:string}
export function taskReasons(t:ReportTask,now:Date){
 if(!['todo','in_progress'].includes(t.status))return []
 const reasons:string[]=[]
 if(t.control?.requiresAcceptance&&t.control.phase==='pending'&&!t.control.acceptedAt&&+now-+t.createdAt>86400000)reasons.push('unaccepted')
 if(t.dueDate&&+t.dueDate<+now)reasons.push('overdue')
 if(t.control?.phase==='review'||t.graphWork?.status==='review'||t.processStep?.status==='review')reasons.push('review')
 return reasons
}
export function reportSummary(rows:ReportRow[]){
 const groups:Record<string,ReportRow[]>={unaccepted:[],overdue:[],review:[],plans:[],learning:[]}
 for(const row of rows){const group=groups[row.reason];if(group&&!group.some(r=>r.id===row.id))group.push(row)}
 const uniqueTasks=[...new Map(Object.values(groups).flat().filter(r=>r.taskId).map(r=>[r.taskId,r])).values()]
 return {groups,uniqueTasks,counts:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.length])),uniqueCount:uniqueTasks.length}
}
