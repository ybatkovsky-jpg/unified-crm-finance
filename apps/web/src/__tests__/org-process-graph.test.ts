import {expect,it} from 'vitest'
import {validateGraph,previewGraph,type ProcessGraph} from '@/lib/org/process-graph'
const graph:ProcessGraph={nodes:[{id:'s',kind:'start',title:'Старт',x:0,y:0},{id:'d',kind:'decision',title:'Готово?',x:0,y:1},{id:'t',kind:'task',title:'Исправить',x:0,y:2,functionId:'mount',hours:24},{id:'e',kind:'end',title:'Конец',x:0,y:3}],edges:[{id:'1',source:'s',target:'d'},{id:'2',source:'d',target:'e',branch:'yes'},{id:'3',source:'d',target:'t',branch:'no'},{id:'4',source:'t',target:'e'}]}
it('validates connected graph',()=>expect(validateGraph(graph)).toEqual(graph))
it('pauses at decision',()=>expect(previewGraph(graph)).toMatchObject({complete:false,path:[graph.nodes[0],graph.nodes[1]]}))
it('previews yes',()=>expect(previewGraph(graph,{d:'yes'}).path.map(n=>n.id)).toEqual(['s','d','e']))
it('previews no',()=>expect(previewGraph(graph,{d:'no'}).path.map(n=>n.id)).toEqual(['s','d','t','e']))
it('rejects missing decision exit',()=>expect(()=>validateGraph({...graph,edges:graph.edges.filter(e=>e.id!=='3')})).toThrow())
it('rejects cycle',()=>expect(()=>validateGraph({...graph,edges:graph.edges.map(e=>e.id==='4'?{...e,target:'d'}:e)})).toThrow())
it('rejects unreachable block',()=>expect(()=>validateGraph({...graph,nodes:[...graph.nodes,{id:'extra',kind:'end',title:'Extra',x:0,y:0}]})).toThrow())
it('rejects missing function',()=>expect(()=>validateGraph({...graph,nodes:graph.nodes.map(n=>n.id==='t'?{...n,functionId:''}:n)})).toThrow())
it('rejects duplicate node',()=>expect(()=>validateGraph({...graph,nodes:[...graph.nodes,graph.nodes[0]]})).toThrow())
