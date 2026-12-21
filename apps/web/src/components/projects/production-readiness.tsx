"use client"
import {useEffect,useState} from "react"
import {Button} from "@/components/ui/button"
type Line={bomItemId:string;name:string;unit:string;project:{required:number;writtenOff:number;reserved:number;deficit:number;excess:number;percent:number|null};production:{writtenOff:number;ownReserved:number;percent:null}}
type Data={bomId:string|null;lines:Line[]}
const qty=(n:number)=>new Intl.NumberFormat("ru-RU",{maximumFractionDigits:6}).format(n/1_000_000)
export function ProductionReadiness({id,revision}:{id:string;revision:string}){
 const [open,setOpen]=useState(false)
 const [data,setData]=useState<Data|null>(null)
 const [error,setError]=useState(false)
 const [reload,setReload]=useState(0)
 useEffect(()=>{
  if(!open)return
  const controller=new AbortController()
  setData(null);setError(false)
  fetch('/api/productions/'+encodeURIComponent(id)+'/readiness',{cache:'no-store',signal:controller.signal})
   .then(async r=>{if(!r.ok)throw Error('readiness');return r.json()})
   .then(r=>{if(!controller.signal.aborted)setData(r.data)})
   .catch(()=>{if(!controller.signal.aborted)setError(true)})
  return ()=>controller.abort()
 },[id,revision,open,reload])
 return <details className="rounded-md border p-3" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary className="cursor-pointer text-sm font-medium">Обеспеченность материалами</summary>
  {open&&<div className="mt-3 space-y-3 text-sm">
   <Button size="sm" variant="outline" onClick={()=>setReload(n=>n+1)}>Обновить обеспеченность</Button>
   {error?<p role="alert">Не удалось загрузить обеспеченность.</p>:!data?<p role="status">Загрузка обеспеченности…</p>:!data.lines.length?<p>Нет строк спецификации проекта.</p>:data.lines.map(l=><div key={l.bomItemId} className="rounded border p-2 space-y-2 break-words">
    <p className="font-medium">{l.name} ({l.unit})</p>
    <div><p className="font-medium">Обеспеченность проекта</p><p>Потребность: {qty(l.project.required)} · Списано: {qty(l.project.writtenOff)} · Резерв: {qty(l.project.reserved)}</p><p>Дефицит: {qty(l.project.deficit)} · Избыток: {qty(l.project.excess)} · Покрытие: {l.project.percent===null?'не определено':l.project.percent.toFixed(1)+'%'}</p></div>
    <div><p className="font-medium">Собственное обеспечение наряда</p><p>Списано: {qty(l.production.writtenOff)} · Собственный резерв: {qty(l.production.ownReserved)}</p><p className="text-muted-foreground">Потребность наряда не распределена. Процент не рассчитывается.</p></div>
   </div>)}
  </div>}
 </details>
}
