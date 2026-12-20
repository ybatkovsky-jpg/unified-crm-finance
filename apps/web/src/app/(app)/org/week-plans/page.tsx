'use client'
import {useEffect,useState} from 'react'
import Link from 'next/link'
type Task={id:string;title:string;type:string;dueDate:string|null;durationMinutes:number|null;problem:string|null}
type Item={id:string;taskId:string;functionId:string|null;originalDue:string|null;scheduledAt:string;plannedMinutes:number;actualMinutes:number|null;task:{title:string;type:string;status:string;dueDate:string|null}}
type Plan={id:string;ownerId:string;week:string;status:string;items:Item[];reviews:{id:string;functionId:string;reviewerId:string;status:string;comment:string|null}[];load:{planned:number;actual:number}}
type Data={actor:string;plans:Plan[];tasks:Task[]}
const statuses:Record<string,string>={draft:'Черновик',review:'На согласовании',approved:'Утверждён',returned:'Возвращён',pending:'Ожидает'}
const fmt=(s:string|null)=>s?new Date(s).toLocaleString('ru-RU',{timeZone:'UTC'})+' UTC':'Не задан'
export default function WeekPlans(){
 const [data,setData]=useState<Data>(),[week,setWeek]=useState(''),[id,setId]=useState(''),[selected,setSelected]=useState<string[]>([]),[when,setWhen]=useState(''),[minutes,setMinutes]=useState(60),[comment,setComment]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[facts,setFacts]=useState<Record<string,string>>({})
 async function load(){const r=await fetch('/api/org/week-plans',{cache:'no-store'});if(!r.ok)throw Error('Планы недоступны');setData(await r.json())}
 useEffect(()=>{void load().catch(e=>setError(e.message))},[])
 const plan=data?.plans.find(p=>p.id===id)??data?.plans[0]
 const own=plan?.ownerId===data?.actor
 const editable=own&&['draft','returned'].includes(plan?.status??'')
 async function post(body:object){const r=await fetch('/api/org/week-plans',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.message||d.error);return d}
 async function act(body:object){setBusy(true);setError('');try{const d=await post(body);setId(d.id);await load()}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setBusy(false)}}
 async function add(){if(!plan)return;setBusy(true);setError('');try{let start=+new Date(when+'Z');for(const taskId of selected){await post({action:'add',planId:plan.id,taskId,scheduledAt:new Date(start).toISOString(),plannedMinutes:minutes});start+=minutes*60000}setSelected([])}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{await load().catch(e=>setError(e.message));setBusy(false)}}
 const previous=new Set(data?.plans.filter(p=>p.ownerId===data.actor&&plan&&p.week<plan.week).flatMap(p=>p.items.map(i=>i.taskId)))
 const candidates=data?.tasks.filter(t=>!plan?.items.some(i=>i.taskId===t.id))??[]
 return <main className="space-y-4 p-4"><Link href="/org/processes">Бизнес-процессы</Link><h1>Недельное планирование</h1><p>Границы недели и расписание — UTC.</p>{error&&<p role="alert">{error}</p>}
 <label>Понедельник<input type="date" value={week} onChange={e=>setWeek(e.target.value)}/></label><button disabled={busy||!week} onClick={()=>void act({action:'create',week})}>Открыть неделю</button>
 <select aria-label="План" value={plan?.id??''} onChange={e=>{setId(e.target.value);setSelected([])}}>{data?.plans.map(p=><option key={p.id} value={p.id}>{p.week.slice(0,10)} · {statuses[p.status]} · {p.ownerId===data.actor?'Мой план':'Согласование'}</option>)}</select>
 {plan&&<><h2>{statuses[plan.status]}</h2><p>План: {plan.load.planned} мин · Факт: {plan.load.actual} мин</p>
 {editable&&<section className="space-y-2"><h2>Выбор задач и перенос</h2>{candidates.map(t=><label key={t.id} className="block"><input type="checkbox" checked={selected.includes(t.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,t.id]:old.filter(x=>x!==t.id))}/>{t.title} · {t.type} · {previous.has(t.id)?'Из предыдущего плана · ':''}{fmt(t.dueDate)} {t.problem&&<strong role="status">{t.problem}</strong>}</label>)}<label>Начало (UTC)<input type="datetime-local" value={when} onChange={e=>setWhen(e.target.value)}/></label><label>Минут на задачу<input type="number" min={1} value={minutes} onChange={e=>setMinutes(Number(e.target.value))}/></label><button disabled={busy||!selected.length||!when||minutes<1} onClick={()=>void add()}>Включить выбранные</button><button disabled={busy||!plan.items.length||plan.items.some(i=>data?.tasks.find(t=>t.id===i.taskId)?.problem||!i.functionId)} onClick={()=>void act({action:'submit',planId:plan.id})}>Отправить на согласование</button></section>}
 {plan.items.map(i=><section key={i.id} className="border rounded p-3"><strong>{i.task.title}</strong><p>{i.task.type} · Функция: {i.functionId??'Не определена'}</p><p>Исходный срок: {fmt(i.originalDue)} · Текущий срок: {fmt(i.task.dueDate)}</p><p>Расписание: {fmt(i.scheduledAt)} · План: {i.plannedMinutes} мин · Факт: {i.actualMinutes??'—'}</p>{data?.tasks.find(t=>t.id===i.taskId)?.problem&&<p role="alert">{data.tasks.find(t=>t.id===i.taskId)?.problem}</p>}{own&&plan.status==='approved'&&<><input aria-label="Фактические минуты" type="number" min={0} value={facts[i.id]??String(i.actualMinutes??0)} onChange={e=>setFacts({...facts,[i.id]:e.target.value})}/><button disabled={busy} onClick={()=>void act({action:'actual',planId:plan.id,itemId:i.id,actualMinutes:Number(facts[i.id]??i.actualMinutes??0)})}>Сохранить факт</button></>}</section>)}
 {plan.reviews.map(r=><section key={r.id} className="border rounded p-3"><p>Функция {r.functionId} · {statuses[r.status]} · {r.comment}</p>{plan.status==='review'&&r.status==='pending'&&r.reviewerId===data?.actor&&<><button disabled={busy} onClick={()=>void act({action:'approve',planId:plan.id,reviewId:r.id})}>Утвердить часть</button><input aria-label="Комментарий возврата" value={comment} onChange={e=>setComment(e.target.value)}/><button disabled={busy||!comment.trim()} onClick={()=>void act({action:'return',planId:plan.id,reviewId:r.id,comment})}>Вернуть</button></>}</section>)}</>}
 </main>
}
