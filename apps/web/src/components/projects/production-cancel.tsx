"use client"
import {useRef,useState} from "react"
import {Button} from "@/components/ui/button"
import {AlertDialog,AlertDialogContent,AlertDialogHeader,AlertDialogTitle,AlertDialogDescription,AlertDialogFooter,AlertDialogCancel} from "@/components/ui/alert-dialog"

export function ProductionCancel({id,title,actorId,disabled,onCancelled}:{id:string;title:string;actorId:string;disabled:boolean;onCancelled:()=>void}){
 const [open,setOpen]=useState(false)
 const [reason,setReason]=useState("")
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState("")
 const attempt=useRef<{reason:string;key:string}|null>(null)
 const pending=useRef(false)
 function resetDraft(){
  setReason("")
  setError("")
 }
 function changeOpen(value:boolean){
  if(pending.current)return
  if(!value)resetDraft()
  setOpen(value)
 }
 async function submit(){
  if(pending.current||!reason.trim())return
  pending.current=true
  setBusy(true);setError("")
  try{
   const normalized=reason.trim()
   if(!attempt.current||attempt.current.reason!==normalized)attempt.current={reason:normalized,key:crypto.randomUUID()}
   const response=await fetch("/api/productions/"+encodeURIComponent(id)+"/cancel",{
    method:"POST",headers:{"Content-Type":"application/json","X-Production-Actor":actorId},
    body:JSON.stringify({reason:normalized,idempotencyKey:attempt.current.key})
   })
   const data=await response.json()
   if(!response.ok)throw new Error(typeof data.message==="string"?data.message:"Не удалось отменить наряд.")
   if(data.productionId!==id||data.status!=="cancelled")throw new Error("Не удалось подтвердить результат. Повторите запрос.")
   attempt.current=null
   resetDraft();setOpen(false);onCancelled()
  }catch(e){setError(e instanceof Error?e.message:"Не удалось отменить наряд.")}
  finally{pending.current=false;setBusy(false)}
 }
 return <AlertDialog open={open} onOpenChange={changeOpen}>
  <Button variant="outline" size="sm" disabled={disabled} onClick={()=>changeOpen(true)}>Отменить наряд</Button>
  <AlertDialogContent>
   <AlertDialogHeader>
    <AlertDialogTitle>Отменить наряд «{title}»?</AlertDialogTitle>
    <AlertDialogDescription>Отмена необратима. Выполненные работы, складские движения и общие резервы сохраняются.</AlertDialogDescription>
   </AlertDialogHeader>
   <label className="space-y-2 text-sm">Причина отмены
    <textarea className="block w-full rounded-md border bg-background p-2" rows={4} maxLength={1000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/>
   </label>
   {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
   <AlertDialogFooter>
    <AlertDialogCancel disabled={busy}>Назад</AlertDialogCancel>
    <Button variant="destructive" disabled={busy||!reason.trim()} onClick={()=>void submit()}>{busy?"Отменяем…":"Подтвердить отмену"}</Button>
   </AlertDialogFooter>
  </AlertDialogContent>
 </AlertDialog>
}
