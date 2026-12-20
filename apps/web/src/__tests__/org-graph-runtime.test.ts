import {expect,it} from 'vitest'
import {validateGraph,type ProcessGraph} from '@/lib/org/process-graph'
import {initialize,completeNode,isComplete} from '@/lib/org/process-graph-runtime'
const nodes:ProcessGraph['nodes']=(['start','fork','task','task','join','decision','end','end'] as const).map((kind,i)=>({id:String(i),kind,title:String(i),x:0,y:i,...(kind==='task'?{functionId:'f',hours:1}:{})}))
const graph=validateGraph({nodes,edges:[[0,1],[1,2],[1,3],[2,4],[3,4],[4,5],[5,6],[5,7]].map(([source,target],i)=>({id:String(i),source:String(source),target:String(target),...(i===6?{branch:'yes'}:i===7?{branch:'no'}:{})}))})
it('waits for both parallel tasks',()=>{let s=initialize(graph);expect(s.nodes['2']).toBe('active');expect(s.nodes['3']).toBe('active');s=completeNode(graph,s,'2');expect(s.nodes['4']).toBe('pending');s=completeNode(graph,s,'3');expect(s.nodes['5']).toBe('active');expect(isComplete(s)).toBe(false)})
for(const choice of ['yes','no'] as const)it('completes '+choice,()=>{let s=initialize(graph);s=completeNode(graph,s,'3');s=completeNode(graph,s,'2');s=completeNode(graph,s,'5',choice);expect(isComplete(s)).toBe(true);expect(s.nodes[choice==='yes'?'7':'6']).toBe('skipped')})
it('rejects premature completion and duplicate approval',()=>{let s=initialize(graph);expect(()=>completeNode(graph,s,'5','yes')).toThrow();s=completeNode(graph,s,'2');expect(()=>completeNode(graph,s,'2')).toThrow()})
