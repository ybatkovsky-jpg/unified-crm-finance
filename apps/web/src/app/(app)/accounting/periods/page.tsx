"use client"
import {useEffect,useState} from 'react'
import Link from 'next/link'
import {Button} from '@/components/ui/button'
import {Card,CardHeader,CardTitle,CardContent} from '@/components/ui/card'
import {Badge} from '@/components/ui/badge'
import {Input} from '@/components/ui/input'

type Period={id:string;period:string;isClosed:boolean;isReopened:boolean;closedAt:string;reopenedAt:string|null;note:string|null;reason:string|null}
const parents=(period:string)=>period.length===7&&period[5]!=='Q'?[period.slice(0,4),period.slice(0,4)+'-Q'+Math.ceil(Number(period.slice(5))/3)]:period.length===7?[period.slice(0,4)]:[]
export default function PeriodsPage(){
 const [rows,setRows]=useState<Period[]>([]),[allowed,setAllowed]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false)
 const [period,setPeriod]=useState(''),[note,setNote]=useState(''),[reason,setReason]=useState(''),[selected,setSelected]=useState<string|null>(null),[error,setError]=useState('')
 const load=async()=>{const r=await fetch('/api/accounting/periods');if(!r.ok){setAllowed(false);throw Error(r.status===403?'Недостаточно прав':'Не удалось загрузить периоды')}const j=await r.json();setRows(j.data);setAllowed(j.canManage===true)}
 useEffect(()=>{load().catch(e=>setError(e.message)).finally(()=>setLoading(false))},[])
 const mutate=async(path:string,body:unknown)=>{
  setBusy(true);setError('')
  try{const r=await fetch('/api/accounting/periods/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw Error(j.message??'Операция не выполнена');await load();setSelected(null);setReason('');setNote('')}
  catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setBusy(false)}
 }
 return <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-4">
  <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="signature-heading text-2xl">Закрытие финансовых периодов</h1><Link href="/accounting"><Button variant="outline">К учёту</Button></Link></div>
  <p className="text-sm text-muted-foreground">Месяц, квартал и год закрываются независимо. Любой закрытый содержащий период запрещает изменение фактов. Даты — UTC. Планы и исходные банковские выписки не блокируются.</p>
  {error&&<p role="alert" className="text-destructive text-sm">{error}</p>}
  {loading?<p>Загрузка…</p>:allowed&&<>
   <Card><CardHeader><CardTitle>Закрыть период</CardTitle></CardHeader><CardContent>
    <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();void mutate('close',{period,note})}}>
     <label className="space-y-1 text-sm">Период (ГГГГ-ММ, ГГГГ-Qn, ГГГГ)<Input aria-label="Период" value={period} onChange={e=>setPeriod(e.target.value)} placeholder="2026-01" required/></label>
     <label className="space-y-1 text-sm">Примечание<Input aria-label="Примечание" value={note} onChange={e=>setNote(e.target.value)} maxLength={2000}/></label>
     <Button type="submit" disabled={busy||!period.trim()}>Закрыть период</Button>
    </form>
   </CardContent></Card>
   <Card><CardHeader><CardTitle>Текущие состояния периодов</CardTitle></CardHeader><CardContent className="space-y-3">
    {!rows.length&&<p className="text-muted-foreground text-sm">Нет закрытых периодов</p>}
    {rows.map(row=><div key={row.id} className="border rounded-lg p-3 space-y-2" data-testid={'period-'+row.period}>
     <div className="flex flex-wrap gap-2 items-center justify-between"><div className="flex flex-wrap gap-2 items-center"><span className="font-medium">{row.period}</span><Badge variant={row.isClosed?'destructive':'outline'}>{row.isClosed?'Закрыт':'Переоткрыт'}</Badge></div>
     {row.isClosed&&<Button variant="outline" size="sm" onClick={()=>{setSelected(row.id);setReason('')}} disabled={busy}>Переоткрыть</Button>}</div>
     <p className="text-xs text-muted-foreground">Закрытие: {new Date(row.closedAt).toLocaleString('ru-RU')}{row.reopenedAt&&' · Переоткрытие: '+new Date(row.reopenedAt).toLocaleString('ru-RU')}</p>
     {!row.isClosed&&rows.some(parent=>parent.isClosed&&parents(row.period).includes(parent.period))&&<p className="text-sm text-destructive">Вложенный период всё ещё заблокирован закрытым родительским периодом.</p>}
     {row.note&&<p className="text-sm break-words">{row.note}</p>}{row.reason&&<p className="text-sm break-words">Причина: {row.reason}</p>}
     {selected===row.id&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void mutate(row.id+'/reopen',{reason})}}><label className="text-sm">Причина переоткрытия<Input aria-label="Причина переоткрытия" required maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label><Button disabled={busy||!reason.trim()} type="submit">Подтвердить переоткрытие</Button><Button type="button" variant="outline" onClick={()=>setSelected(null)}>Отмена</Button></form>}
    </div>)}
   </CardContent></Card>
  </>}
 </div>
}
