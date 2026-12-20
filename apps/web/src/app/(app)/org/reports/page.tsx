'use client'
import {useEffect,useState} from 'react'
import Link from 'next/link'
type Row={id:string;title:string;taskId:string|null;reason:string}
type Data={asOf:string;groups:Record<string,Row[]>;uniqueTasks:Row[];counts:Record<string,number>;uniqueCount:number}
const labels:Record<string,string>={unaccepted:'Не приняты более суток',overdue:'Просрочены',review:'Ожидают проверки',plans:'Планы без решения',learning:'Просроченное обязательное обучение',unique:'Уникальные задачи'}
export default function Reports(){
 const [data,setData]=useState<Data>(),[selected,setSelected]=useState('unaccepted'),[error,setError]=useState('')
 async function load(){try{setError('');const r=await fetch('/api/org/management-report',{cache:'no-store'});const d=await r.json();if(!r.ok)throw Error(d.message||d.error);setData(d)}catch(e){setError(e instanceof Error?e.message:'Ошибка')}}
 useEffect(()=>{void load()},[])
 const rows=selected==='unique'?data?.uniqueTasks:data?.groups[selected]
 return <main className="space-y-4 p-4"><Link href="/org/processes">Бизнес-процессы</Link><h1>Управленческие отчёты</h1><button onClick={()=>void load()}>Обновить</button>{error&&<p role="alert">{error}</p>}{data&&<><p>Срез: {new Date(data.asOf).toLocaleString('ru-RU')}</p><div className="grid gap-3 sm:grid-cols-2">{Object.entries(labels).map(([key,label])=><button className="rounded border p-3 text-left" key={key} aria-pressed={selected===key} onClick={()=>setSelected(key)}>{label}: {key==='unique'?data.uniqueCount:data.counts[key]}</button>)}</div><h2>{labels[selected]} — {rows?.length??0}</h2>{!rows?.length&&<p>Нет записей</p>}{rows?.map(r=><div key={r.id} className="rounded border p-3"><p>{r.title}</p><p>{selected==='unique'?Object.entries(data.groups).filter(([,v])=>v.some(x=>x.taskId===r.taskId)).map(([k])=>labels[k]).join(' · '):labels[r.reason]}</p></div>)}</>}</main>
}
