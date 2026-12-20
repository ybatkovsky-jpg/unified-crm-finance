'use client'
import {useEffect,useState} from 'react'
import {ReactFlow,Background,Controls,applyNodeChanges,applyEdgeChanges, type Node,type Edge,type Connection} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type {ProcessGraph,GraphNode} from '@/lib/org/process-graph'
import Link from 'next/link'
type Draft={id:string;title:string;graph:ProcessGraph;versions:{id:string;number:number;graph:ProcessGraph}[]}
const labels={start:'Старт',task:'Поручение',decision:'Решение',end:'Завершение',fork:'Параллельный старт',join:'Объединение'}
export default function GraphPage(){
 const [graph,setGraph]=useState<ProcessGraph>({nodes:[{id:'start',kind:'start',title:'Старт',x:30,y:30},{id:'end',kind:'end',title:'Завершение',x:30,y:250}],edges:[]})
 const [drafts,setDrafts]=useState<Draft[]>([])
 const [functions,setFunctions]=useState<{id:string;name:string}[]>([])
 const [id,setId]=useState(''),[title,setTitle]=useState('Новый процесс'),[selected,setSelected]=useState(''),[branch,setBranch]=useState<'yes'|'no'>('yes'),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [choices,setChoices]=useState<Record<string,'yes'|'no'>>({})
 const [preview,setPreview]=useState<{path:GraphNode[];complete:boolean}>()
 const [version,setVersion]=useState('')
 async function load(){const r=await fetch('/api/org/process-graphs');if(!r.ok)throw Error('Доступ недоступен');const d=await r.json();setDrafts(d.drafts);setFunctions(d.functions)}
 useEffect(()=>{void load().catch(e=>setError(e.message))},[])
 const nodes:Node[]=graph.nodes.map(n=>({id:n.id,position:{x:n.x,y:n.y},data:{label:labels[n.kind]+': '+n.title},selected:n.id===selected}))
 const edges:Edge[]=graph.edges.map(e=>({...e,label:e.branch==='yes'?'Да':e.branch==='no'?'Нет':undefined}))
 const node=graph.nodes.find(n=>n.id===selected)
 function edit(p:Partial<GraphNode>){setGraph(g=>({...g,nodes:g.nodes.map(n=>n.id===selected?{...n,...p}:n)}));setPreview(undefined)}
 function connect(c:Connection){if(!c.source||!c.target)return;setGraph(g=>({...g,edges:[...g.edges,{id:crypto.randomUUID(),source:c.source,target:c.target,...(g.nodes.find(n=>n.id===c.source)?.kind==='decision'?{branch}:{})}]}));setPreview(undefined)}
 async function send(action:string,answers=choices){setBusy(true);setError('');try{
 const r=await fetch('/api/org/process-graphs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,id:id||undefined,title,graph,choices:answers})});const d=await r.json();if(!r.ok)throw Error(d.message||d.error);if(action==='preview')setPreview(d);else{if(action==='save')setId(d.id);await load()}
 }catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setBusy(false)}}
 const draft=drafts.find(d=>d.id===id)
 return <main className="space-y-3 p-4"><Link href="/org/processes">Ручные процессы</Link><h1>Визуальный конструктор процессов</h1><p>Опубликованные графы доступны для предпросмотра; рабочие запуски пока используют последовательные шаблоны.</p>
 {error&&<p role="alert">{error}</p>}
 <select aria-label="Черновик" value={id} onChange={e=>{const d=drafts.find(d=>d.id===e.target.value);setId(e.target.value);setVersion('');setPreview(undefined);setSelected('');if(d){setTitle(d.title);setGraph(d.graph)}else{setTitle('Новый процесс');setGraph({nodes:[],edges:[]})}}}><option value="">Новый черновик</option>{drafts.map(d=><option key={d.id} value={d.id}>{d.title}</option>)}</select>
 <input aria-label="Название" value={title} onChange={e=>setTitle(e.target.value)}/>
 <select aria-label="Версия для просмотра" value={version} onChange={e=>{setVersion(e.target.value);const v=draft?.versions.find(v=>v.id===e.target.value);if(v)setGraph(v.graph);else if(draft)setGraph(draft.graph);setPreview(undefined)}}><option value="">Черновик</option>{draft?.versions.map(v=><option key={v.id} value={v.id}>Версия {v.number}</option>)}</select>
 <div className="flex flex-wrap gap-2">{(Object.keys(labels) as GraphNode['kind'][]).map(kind=><button key={kind} disabled={!!version} onClick={()=>setGraph(g=>({...g,nodes:[...g.nodes,{id:crypto.randomUUID(),kind,title:labels[kind],x:100,y:g.nodes.length*80,...(kind==='task'?{hours:24,functionId:''}:{})}]}))}>+ {labels[kind]}</button>)}
 <label>Выход решения <select value={branch} onChange={e=>setBranch(e.target.value as 'yes'|'no')}><option value="yes">Да</option><option value="no">Нет</option></select></label></div>
 <div className="h-[480px] rounded border"><ReactFlow nodes={nodes} edges={edges} fitView nodesDraggable={!version} nodesConnectable={!version} onNodeClick={(_,n)=>setSelected(n.id)} onConnect={version?undefined:connect} onNodesChange={changes=>{if(version)return;const next=applyNodeChanges(changes,nodes);setGraph(g=>({...g,nodes:g.nodes.filter(n=>next.some(v=>v.id===n.id)).map(n=>{const v=next.find(v=>v.id===n.id)!;return {...n,x:v.position.x,y:v.position.y}}),edges:g.edges.filter(e=>next.some(n=>n.id===e.source)&&next.some(n=>n.id===e.target))}))}} onEdgesChange={changes=>{if(version)return;const next=applyEdgeChanges(changes,edges);setGraph(g=>({...g,edges:g.edges.filter(e=>next.some(v=>v.id===e.id))}))}}><Background/><Controls/></ReactFlow></div>
 {node&&!version&&<div><input aria-label="Название блока" value={node.title} onChange={e=>edit({title:e.target.value})}/>{node.kind==='task'&&<><select aria-label="Функция" value={node.functionId} onChange={e=>edit({functionId:e.target.value})}><option value="">Выберите функцию</option>{functions.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select><input aria-label="Срок в часах" type="number" value={node.hours} onChange={e=>edit({hours:Number(e.target.value)})}/></>}</div>}
 <div className="flex gap-3"><button disabled={busy||!!version} onClick={()=>void send('save')}>Сохранить черновик</button><button disabled={busy||!id||!!version} onClick={()=>void send('publish')}>Опубликовать сохранённый черновик</button><button disabled={busy} onClick={()=>{setChoices({});void send('preview',{})}}>Тестовый предпросмотр</button></div>
 {preview&&<section><h2>Предпросмотр без заданий</h2>{preview.path.map(n=><p key={n.id}>{n.title}</p>)}{preview.complete?<p>Завершено</p>:(['yes','no'] as const).map(choice=><button key={choice} onClick={()=>{const next={...choices,[preview.path.at(-1)!.id]:choice};setChoices(next);void send('preview',next)}}>{choice==='yes'?'Да':'Нет'}</button>)}</section>}</main>
}
