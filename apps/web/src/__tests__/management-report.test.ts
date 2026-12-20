import {it,expect} from 'vitest'
import {taskReasons,reportSummary,type ReportTask} from '@/lib/org/management-report'
const now=new Date('2030-01-08T00:00:00Z')
const task:ReportTask={id:'a',title:'Task',status:'todo',createdAt:new Date(+now-86400000),dueDate:now,control:{phase:'pending',requiresAcceptance:true,acceptedAt:null}}
it('strict boundaries at exactly one day and due instant',()=>expect(taskReasons(task,now)).toEqual([]))
it('one millisecond past both boundaries',()=>expect(taskReasons({...task,createdAt:new Date(+task.createdAt-1),dueDate:new Date(+now-1)},now)).toEqual(['unaccepted','overdue']))
it.each(['done','cancelled','failed'])('excludes closed %s',status=>expect(taskReasons({...task,status,dueDate:new Date(0)},now)).toEqual([]))
it('review from each runtime',()=>{for(const t of [{...task,control:{...task.control!,phase:'review'}},{...task,graphWork:{status:'review'}},{...task,processStep:{status:'review'}}])expect(taskReasons(t,now)).toContain('review')})
it('counts exact drilldown and unique task across reasons and LMS',()=>{const rows=[{id:'a',title:'A',taskId:'a',reason:'overdue'},{id:'a',title:'A',taskId:'a',reason:'review'},{id:'l',title:'L',taskId:'a',reason:'learning'},{id:'p',title:'P',taskId:null,reason:'plans'}];const r=reportSummary([...rows,rows[0]]);expect(r.uniqueCount).toBe(1);expect(r.uniqueTasks).toHaveLength(1);for(const [k,v] of Object.entries(r.groups))expect(r.counts[k]).toBe(v.length);expect(r.counts.plans).toBe(1)})
