"use client"
import {useEffect,useState} from "react"

export function safeInstructionHref(value?: string|null): string|null {
  if (!value || /[\\\u0000-\u0020\u007f]/.test(value)) return null
  if (value.startsWith("/") && !value.startsWith("//")) return value
  try { const url=new URL(value); return /^https?:$/.test(url.protocol) && /^https?:\/\//i.test(value) ? url.href : null } catch {return null}
}

export function TaskChecklist({task,readOnly=false}:{readOnly?:boolean;task:{id:string;status:string;durationMinutes?:number|null;instructionId?:string|null;checklist?:string[];checkedItems?:number[]}}){
 const [checked,setChecked]=useState(task.checkedItems??[])
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState("")
 useEffect(()=>{setChecked(task.checkedItems??[])},[task.id,task.checkedItems])
 const href=safeInstructionHref(task.instructionId)
 async function toggle(i:number){
  setBusy(true);setError("")
  const next=checked.includes(i)?checked.filter(x=>x!==i):[...checked,i].sort((a,b)=>a-b)
  try {
   const r=await fetch('/api/tasks/'+encodeURIComponent(task.id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({checkedItems:next})})
   if(!r.ok)throw new Error()
   const result=await r.json();setChecked(result.data.checkedItems??next)
  }catch{setError("Не удалось сохранить пункт. Проверьте права доступа.")}finally{setBusy(false)}
 }
 return <div className="space-y-1 text-xs">
  {task.durationMinutes!=null&&<p>Длительность: {task.durationMinutes} мин.</p>}
  {task.instructionId&&(href?<a className="underline" href={href} target="_blank" rel="noopener noreferrer">Инструкция</a>:<p className="break-all">Инструкция: {task.instructionId}</p>)}
  {task.checklist?.map((item,i)=><label key={i} className="flex items-start gap-2"><input type="checkbox" checked={checked.includes(i)} disabled={readOnly||busy||!['todo','in_progress'].includes(task.status)} onChange={()=>void toggle(i)}/><span>{item}</span></label>)}
  {error&&<p role="alert" className="text-destructive">{error}</p>}
 </div>
}
