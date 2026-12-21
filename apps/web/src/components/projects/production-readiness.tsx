"use client"
import {useEffect,useState} from "react"
import {Button} from "@/components/ui/button"
type Line={allocated:number;unallocated:number;bomItemId:string;name:string;unit:string;project:{required:number;writtenOff:number;reserved:number;deficit:number;excess:number;percent:number|null};production:{writtenOff:number;ownReserved:number;required:number|null;deficit:number|null;percent:number|null}}
type Data={bomId:string|null;lines:Line[]}
const qty=(n:number)=>new Intl.NumberFormat("ru-RU",{maximumFractionDigits:6}).format(n/1_000_000)
export function ProductionReadiness({id,revision,canAllocate=false}:{id:string;revision:string;canAllocate?:boolean}){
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
    <div><p className="font-medium">Собственное обеспечение наряда</p><p>Списано: {qty(l.production.writtenOff)} · Собственный резерв: {qty(l.production.ownReserved)}</p>{l.production.required===null?<p className="text-muted-foreground">Потребность наряда не распределена. Процент не рассчитывается.</p>:<p>Выделено: {qty(l.production.required)} · Дефицит: {qty(l.production.deficit??0)} · Покрытие: {l.production.percent?.toFixed(1)}%</p>}
    <p>Нераспределённая потребность проекта: {qty(l.unallocated)}</p>
    {canAllocate&&<AllocationEditor key={l.bomItemId+":"+l.production.required} id={id} line={l} onSaved={()=>setReload(n=>n+1)}/>}
</div>
   </div>)}
  </div>}
 </details>
}

function AllocationEditor({id,line,onSaved}:{id:string;line:Line;onSaved:()=>void}){
 const [value,setValue]=useState(line.production.required===null?'':String(line.production.required/1_000_000))
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 async function save(){
  setBusy(true);setError('')
  try{
   const r=await fetch('/api/productions/'+encodeURIComponent(id)+'/allocation',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({bomItemId:line.bomItemId,quantity:Number(value)})})
   if(!r.ok){const body=await r.json();throw Error(body.message||body.error||'Не удалось распределить потребность.')}
   onSaved()
  }catch(e){setError(e instanceof Error?e.message:'Не удалось сохранить распределение.')}finally{setBusy(false)}
 }
 return <div className="space-y-2"><label className="flex flex-wrap items-center gap-2">Выделенная потребность <input type="number" min="0.000001" step="0.000001" className="w-32 max-w-full rounded border bg-background p-2" value={value} onChange={e=>setValue(e.target.value)} disabled={busy}/></label>
 <Button size="sm" variant="outline" disabled={busy||!Number.isFinite(Number(value))||Number(value)<=0} onClick={()=>void save()}>Сохранить распределение</Button>
 {error&&<p role="alert" className="text-destructive">{error}</p>}</div>
}
