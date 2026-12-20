'use client'
import {useEffect,useState} from 'react'
import {ReactFlow,Background,Controls} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type {ProcessGraph} from '@/lib/org/process-graph'
import type {RuntimeState} from '@/lib/org/process-graph-runtime'
import Link from 'next/link'
type Run={id:string;status:string;reason:string|null;startedBy:string;state:RuntimeState;version:{title:string;number:number;graph:ProcessGraph};work:{nodeId:string;status:string;assigneeId:string;reviewerId:string;taskId:string|null;dueDate:string}[]}
type Data={runs:Run[];versions:{id:string;title:string;number:number}[];actor:string;manage:boolean}
export default function RunsPage(){
 const [data,setData]=useState<Data>(),[id,setId]=useState(''),[version,setVersion]=useState(''),[key,setKey]=useState(''),[reason,setReason]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 async function load(){const r=await fetch('/api/org/graph-runs',{cache:'no-store'});if(!r.ok)throw Error('Не удалось загрузить запуски');setData(await r.json())}
 useEffect(()=>{void load().catch(e=>setError(e.message))},[])
 async function send(body:object){setBusy(true);setError('');try{const r=await fetch('/api/org/graph-runs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.message||d.error);setId(d.id);await load()}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setBusy(false)}}
 const run=data?.runs.find(r=>r.id===id)??data?.runs[0]
 const colors={pending:'#94a3b8',active:'#2563eb',done:'#15803d',skipped:'#64748b'}
 const act=(action:string,nodeId:string,choice?:'yes'|'no')=>void send({action,runId:run?.id,nodeId,choice,reason})
 return <main className="space-y-4 p-4"><Link href="/org/processes">Бизнес-процессы</Link><h1>Исполнение графов</h1>{data?.manage&&<Link href="/org/processes/triggers">Настроить автоматизацию</Link>}{error&&<p role="alert">{error}</p>}
 {data?.manage&&<section><select aria-label="Версия" value={version} onChange={e=>setVersion(e.target.value)}><option value="">Выберите версию</option>{data.versions.map(v=><option key={v.id} value={v.id}>{v.title} v{v.number}</option>)}</select><input aria-label="Ключ запуска" value={key} onChange={e=>setKey(e.target.value)}/><button onClick={()=>setKey(crypto.randomUUID())}>Новый ключ</button><button disabled={busy||!version||!key} onClick={()=>void send({action:'launch',versionId:version,eventKey:key})}>Запустить</button></section>}
 <select aria-label="Запуск" value={run?.id??''} onChange={e=>setId(e.target.value)}>{data?.runs.map(r=><option key={r.id} value={r.id}>{r.version.title} · {r.status} · {r.id.slice(0,8)}</option>)}</select><button onClick={()=>void load().catch(e=>setError(e.message))}>Обновить</button>
 {run&&<><p>{run.status} {run.reason}</p>{data?.manage&&['active','blocked'].includes(run.status)&&<section><label>Причина остановки<input value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||!reason.trim()} onClick={()=>act('stop','')}>Остановить запуск</button><p>Незавершённые поручения будут отменены. Возобновление невозможно.</p></section>}{run.status==='blocked'&&data?.manage&&<button disabled={busy} onClick={()=>act('retry','')}>Повторить назначение</button>}
 <div className="h-[480px] border rounded"><ReactFlow key={run.id} fitView nodesDraggable={false} nodesConnectable={false} nodes={run.version.graph.nodes.map(n=>({id:n.id,position:{x:n.x,y:n.y},data:{label:n.title+' · '+run.state.nodes[n.id]},style:{border:'3px solid '+(run.status==='stopped'&&run.state.nodes[n.id]==='active'?'#64748b':colors[run.state.nodes[n.id]]),opacity:run.state.nodes[n.id]==='skipped'?.5:1}}))} edges={run.version.graph.edges.map(e=>({...e,label:e.branch==='yes'?'Да':e.branch==='no'?'Нет':undefined,animated:run.state.edges[e.id]==='taken'}))}><Background/><Controls/></ReactFlow></div>
 {run.version.graph.nodes.filter(n=>run.status!=='stopped'&&run.state.nodes[n.id]==='active').map(n=>{const w=run.work.find(w=>w.nodeId===n.id);return <section key={n.id} className="border rounded p-3"><h2>{n.title}</h2>{n.kind==='decision'&&(data?.manage||data?.actor===run.startedBy)&&<><button disabled={busy} onClick={()=>act('decide',n.id,'yes')}>Да</button><button disabled={busy} onClick={()=>act('decide',n.id,'no')}>Нет</button></>}{w&&<><p>{w.status} · {new Date(w.dueDate).toLocaleString('ru-RU')}</p>{w.assigneeId===data?.actor&&['working','returned'].includes(w.status)&&<button disabled={busy} onClick={()=>act('submit',n.id)}>На согласование</button>}{w.reviewerId===data?.actor&&w.status==='review'&&<><button disabled={busy} onClick={()=>act('approve',n.id)}>Согласовать</button><input aria-label="Причина возврата" value={reason} onChange={e=>setReason(e.target.value)}/><button disabled={busy||!reason.trim()} onClick={()=>act('return',n.id)}>Вернуть</button></>}</>}</section>})}</>}
 </main>
}
