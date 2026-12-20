import {initialize,completeNode,isComplete} from './process-graph-runtime'
export type GraphNode = { id:string; kind:'start'|'task'|'decision'|'end'|'fork'|'join'; title:string; x:number; y:number; functionId?:string; hours?:number }
export type GraphEdge = { id:string; source:string; target:string; branch?:'yes'|'no' }
export type ProcessGraph = { nodes:GraphNode[]; edges:GraphEdge[] }
export function validateGraph(raw:unknown): ProcessGraph {
  const g=raw as ProcessGraph
  if(!g || !Array.isArray(g.nodes)||!Array.isArray(g.edges)||g.nodes.length<2||g.nodes.length>100||g.edges.length>200) throw Error('Некорректный граф')
  const ids=new Set<string>(), edgeIds=new Set<string>()
  for(const n of g.nodes){
    if(!n||typeof n.id!=='string'||!n.id||ids.has(n.id)||!['start','task','decision','end','fork','join'].includes(n.kind)||typeof n.title!=='string'||!n.title.trim()||n.title.length>200||!Number.isFinite(n.x)||!Number.isFinite(n.y))throw Error('Некорректный блок')
    if(n.kind==='task'&& (typeof n.functionId!=='string'||!n.functionId.trim()||!Number.isInteger(n.hours)||n.hours!<1||n.hours!>720))throw Error('Укажите функцию и срок поручения')
    ids.add(n.id)
  }
  for(const e of g.edges){
    if(!e||typeof e.id!=='string'||!e.id||edgeIds.has(e.id)||!ids.has(e.source)||!ids.has(e.target)||e.source===e.target)throw Error('Некорректная связь')
    edgeIds.add(e.id)
  }
  const starts=g.nodes.filter(n=>n.kind==='start')
  if(starts.length!==1||!g.nodes.some(n=>n.kind==='end'))throw Error('Нужны один старт и завершение')
  for(const n of g.nodes){
    const out=g.edges.filter(e=>e.source===n.id)
    if(n.kind==='start'&&g.edges.some(e=>e.target===n.id))throw Error('Старт не имеет входов')
    if(n.kind==='decision'){
      if(out.length!==2||!out.some(e=>e.branch==='yes')||!out.some(e=>e.branch==='no'))throw Error('Решение требует выходы Да и Нет')
    }else if(n.kind==='fork'){
      if(out.length<2||out.some(e=>e.branch!==undefined))throw Error('Разветвление требует минимум два выхода')
    }else if(out.length!==(n.kind==='end'?0:1)||out.some(e=>e.branch!==undefined))throw Error('Некорректное число выходов')
  }
  const visited=new Set<string>(),active=new Set<string>()
  function visit(id:string){
    if(active.has(id))throw Error('Циклы не поддерживаются')
    if(visited.has(id))return
    active.add(id)
    for(const e of g.edges.filter(e=>e.source===id))visit(e.target)
    active.delete(id);visited.add(id)
  }
  visit(starts[0].id)
  if(visited.size!==ids.size)throw Error('Есть недостижимые блоки')
  return {nodes:g.nodes.map(n=>({id:n.id,kind:n.kind,title:n.title.trim(),x:n.x,y:n.y,...(n.kind==='task'?{functionId:n.functionId,hours:n.hours}:{})})),edges:g.edges.map(e=>({id:e.id,source:e.source,target:e.target,...(e.branch?{branch:e.branch}:{})}))}
}
export function previewGraph(raw:unknown,choices:Record<string,'yes'|'no'>={}){
  const g=validateGraph(raw)
  if(g.nodes.some(n=>n.kind==='fork'||n.kind==='join')){
    let state=initialize(g)
    while(true){
      const next=g.nodes.find(n=>state.nodes[n.id]==='active'&&(n.kind==='task'||(n.kind==='decision'&&choices[n.id])))
      if(!next)break
      state=completeNode(g,state,next.id,next.kind==='decision'?choices[next.id]:undefined)
    }
    const path=g.nodes.filter(n=>state.nodes[n.id]==='done')
    const decision=g.nodes.find(n=>state.nodes[n.id]==='active'&&n.kind==='decision')
    if(decision)path.push(decision)
    return {path,complete:isComplete(state),state}
  }
  let current=g.nodes.find(n=>n.kind==='start')!
  const path:GraphNode[]=[]
  while(true){
    path.push(current)
    if(current.kind==='end')return {path,complete:true}
    const choice=choices[current.id]
    if(current.kind==='decision'&&!choice)return {path,complete:false}
    const edge=g.edges.find(e=>e.source===current.id&&(current.kind!=='decision'||e.branch===choice))
    if(!edge)throw Error('Некорректный вариант решения')
    current=g.nodes.find(n=>n.id===edge.target)!
  }
}
