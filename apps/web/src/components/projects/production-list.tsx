"use client"

import { useState, useEffect } from "react"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"
import type { ProductionStageData, ProductionStageUpdateInput } from "@/lib/api/types"
import { Trash2, Loader2, Package } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { productionsApi, ApiClientError } from "@/lib/api/productions"
import type { ProductionData, ProductionUpdateInput } from "@/lib/api/types"
import { productionActionScope, productionPatchRequiredActions, stagePatchRequiredActions } from "@/lib/auth/production-actions"
import { useMe } from "@/components/layout/use-me"
import { ProductionReadiness } from "./production-readiness"
import { ProductionCancel } from "./production-cancel"
import { ProductionCorrespondence } from "./production-correspondence"
import { formatDeadlineLabel, getDeadlineInfo } from "@/lib/utils"

import { editable, incompleteFactoryStages } from "@/lib/db/production-policy"

interface ProductionListProps {
  projectId: string
  projectManagerId?: string | null
  canEdit?: boolean
  canEditStages?: boolean
  onUpdate?: () => void
}

const STATUS_LABELS: Record<string, string> = {
  planning: "Планирование",
  active: "В работе",
  completed: "Завершено",
  paused: "На паузе",
  cancelled: "Отменён",
}

const STATUS_VARIANTS: Record<string, "default" | "secondary" | "outline"> = {
  planning: "outline",
  active: "default",
  completed: "secondary",
  paused: "outline",
  cancelled: "secondary",
}

const TYPE_LABELS: Record<string, string> = {
  PLATE: "Плитные материалы",
  COUNTERTOP: "Столешницы",
}

const MATERIAL_MODE_LABELS: Record<string, string> = {
  our_materials: "Наши материалы",
  partner_materials: "Материал партнёра",
}

const STAGE_STATUS_COLORS: Record<string, string> = {
  pending: "bg-muted",
  in_progress: "bg-info",
  active: "bg-info",
  completed: "bg-success",
  blocked: "bg-destructive",
}

function getStageStatusColor(status: string): string {
  return STAGE_STATUS_COLORS[status] || STAGE_STATUS_COLORS.pending
}

export function ProductionList({ projectId, projectManagerId, canEdit = true, canEditStages = false, onUpdate }: ProductionListProps) {
  const {me,isAdmin,isDirector,loading:meLoading}=useMe()
  const roles=meLoading?[]:me?.roleCodes??[]
  const leadership=!meLoading&&(isAdmin||isDirector)
  const materials=productionActionScope(roles,"materials")==="all"
  const dateScope=productionActionScope(roles,"dates")
  const dates=dateScope==="all"||(dateScope==="own"&&!!me?.id&&projectManagerId===me.id)
  const view=productionActionScope(roles,"view")!=="none"
  const [productions, setProductions] = useState<ProductionData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null)
  const updateStage = async (productionId:string, stageId:string, change:ProductionStageUpdateInput) => {
    const stage=productions.find(p=>p.id===productionId)?.ProductionStage?.find(s=>s.id===stageId)
    const actions=stagePatchRequiredActions({...change})
    if(!stage||!actions?.every(action=>leadership||(action==="stageExecute"&&roles.includes("technologist")&&stage.assigneeId===me?.id))){setActionError({id:productionId,message:"Недостаточно полномочий для изменения этапа."});return}
    setUpdatingId(productionId)
    setActionError(null)
    try {
      await productionsApi.updateStage(stageId,change)
      const {data}=await productionsApi.getProduction(productionId)
      setProductions(items=>items.map(item=>item.id===productionId?data:item))
    } catch (error) {
      setActionError({id:productionId,message:error instanceof ApiClientError?error.message:"Не удалось обновить этап."})
    } finally {setUpdatingId(null)}
  }

  const updateProduction = async (id: string, change: ProductionUpdateInput) => {
    const actions=productionPatchRequiredActions({...change})
    if(!actions?.every(action=>productionActionScope(roles,action)==="all"||(action==="dates"&&dates&&productions.some(p=>p.id===id)))){setActionError({id,message:"Недостаточно полномочий."});return}
    setUpdatingId(id)
    setActionError(null)
    try {
      const { data } = await productionsApi.updateProduction(id, change)
      setProductions((items) => items.map((item) => item.id === id ? data : item))
    } catch (error) {
      setActionError({ id, message: error instanceof ApiClientError ? error.message : "Не удалось обновить наряд." })
    } finally {
      setUpdatingId(null)
    }
  }

  const fetchProductions = async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await productionsApi.getProductions(projectId)
      setProductions(response.data)
    } catch (err) {
      console.error("Failed to fetch productions:", err)
      setProductions([])
      setError(err instanceof ApiClientError?err.message:"Не удалось загрузить производства")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if(view)void fetchProductions()
    else {setProductions([]);setLoading(false)}
  }, [projectId,view])

  const handleDelete = async () => {
    if (!deleteId || !leadership) return

    setDeleting(true)
    try {
      await productionsApi.deleteProduction(deleteId)
      setProductions((prev) => prev.filter((p) => p.id !== deleteId))
      setDeleteId(null)
      onUpdate?.()
    } catch (err) {
      console.error("Failed to delete production:", err)
      setActionError({id:deleteId,message:err instanceof ApiClientError?err.message:"Не удалось удалить производство"})
      setDeleteId(null)
    } finally {
      setDeleting(false)
    }
  }

  const getTypeLabel = (production: ProductionData): string => {
    const type = production.type ?? undefined
    return type ? TYPE_LABELS[type] || type : "Производство"
  }

  if (!meLoading && !view) return null
  if (loading || meLoading) {
    return (
      <div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-5 animate-spin" />
        Загружаем наряды…
      </div>
    )
  }

  if (error) {
    return (
      <div className="text-center py-8">
        <p role="alert" className="text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={fetchProductions}>
          Попробовать снова
        </Button>
      </div>
    )
  }

  if (productions.length === 0) {
    return (
      <div className="text-center py-8">
        <Package className="size-8 mx-auto text-muted-foreground mb-2" />
        <p className="text-muted-foreground">Нет производственных нарядов</p>
        <p className="text-sm text-muted-foreground">
          {canEdit ? "Добавьте наряд на часть заказа, которую изготовит партнёр." : "Наряды для этого заказа ещё не созданы."}
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {productions.map((production) => {
        const partnerMode = production.materialMode === "partner_materials"
        const waitingForMaterials = partnerMode ? !production.partnerMaterialsConfirmedAt : !production.materialsReceivedAt
        const canConfirmPartner = !meLoading && !!me?.roleCodes?.some(role=>["admin","director","supply"].includes(role))
        const title = production.title ?? getTypeLabel(production)
        const mutable = editable(production.status)
        const unfinished = incompleteFactoryStages(production.ProductionStage ?? []).length
        const canStart = production.status === "planning" || production.status === "paused"
        const deadline = !mutable ? null : getDeadlineInfo(production.plannedEndDate)
        return (
        <div
          key={production.id}
          data-production-id={production.id}
          className="min-w-0 rounded-lg border bg-card p-3 sm:p-4 space-y-3 hover:border-primary/40 transition-colors motion-reduce:transition-none"
        >
          {/* Header: Type, Status, Actions */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-semibold break-words">{title}</h3>
              {production.materialMode && (
                <Badge variant="outline" className="text-xs">
                  {MATERIAL_MODE_LABELS[production.materialMode] || production.materialMode}
                </Badge>
              )}
              <Badge variant={STATUS_VARIANTS[production.status] || "outline"}>
                {STATUS_LABELS[production.status] || production.status}
              </Badge>
              {deadline && deadline.level !== "upcoming" && (
                <Badge variant={deadline.level === "overdue" ? "destructive" : "outline"}>
                  {deadline.level === "overdue" ? formatDeadlineLabel(deadline) : `Срок: ${formatDeadlineLabel(deadline)}`}
                </Badge>
              )}
            </div>
            {leadership && production.status==="planning" && production.progress===0 && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Удалить наряд «${title}»`}
              className="size-8 text-destructive hover:text-destructive"
              onClick={() => setDeleteId(production.id)}
            >
              <Trash2 className="size-4" />
            </Button>
            )}
          </div>

          {leadership && mutable && me?.id && (
            <ProductionCancel key={production.id+":"+me.id} id={production.id} title={title} actorId={me.id}
              disabled={updatingId!==null} onCancelled={()=>{
                setProductions(items=>items.map(item=>item.id===production.id?{...item,status:"cancelled"}:item))
                onUpdate?.()
              }}/>
          )}
          {production.status==="cancelled"&&<p className="text-sm text-muted-foreground">Наряд отменён. История работ и складские движения сохранены.</p>}
          {/* Partner Info */}
          {production.Counterparty && (
            <div className="min-w-0 break-words text-sm text-muted-foreground">
              Партнёр: <span className="font-medium text-foreground">{production.Counterparty.name}</span>
            </div>
          )}

          <ProductionReadiness id={production.id} revision={JSON.stringify(production)} canAllocate={materials && canConfirmPartner && production.status==="planning" && production.materialMode==="our_materials"} />
          {partnerMode && <p className="min-w-0 break-words text-sm">{production.partnerMaterialsConfirmedAt ? "Наличие материалов партнёра подтверждено: "+new Date(production.partnerMaterialsConfirmedAt).toLocaleString("ru-RU") : "Наличие материалов партнёра не подтверждено"}</p>}
          {materials && mutable && partnerMode && !production.partnerMaterialsConfirmedAt && canConfirmPartner && production.partnerId && <Button size="sm" variant="outline" className="h-auto min-h-8 min-w-0 max-w-full whitespace-normal break-words py-2 text-center" disabled={updatingId!==null} onClick={()=>updateProduction(production.id,{partnerMaterialsConfirmed:true})}>Подтвердить наличие материалов партнёра</Button>}
          {materials && mutable && production.status==="planning" && !production.partnerConfirmedAt && !production.partnerMaterialsConfirmedAt && <label className="flex flex-wrap items-center gap-2 text-sm">Режим материалов
            <select className="max-w-full rounded border bg-background p-2" value={production.materialMode??"our_materials"} disabled={updatingId!==null} onChange={e=>updateProduction(production.id,{materialMode:e.target.value})}><option value="our_materials">Наши материалы</option><option value="partner_materials">Материалы партнёра</option></select></label>}
          {/* Progress Bar */}
          {production.progress > 0 && (
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Прогресс изготовления</span>
                <span>{Math.round(production.progress)}%</span>
              </div>
              <Progress value={production.progress} className="h-2" />
            </div>
          )}

          {/* Stage Indicators */}
          {production.ProductionStage && production.ProductionStage.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs text-muted-foreground">Этапы:</span>
              {production.ProductionStage.map((stage: any) => (
                <div
                  key={stage.id}
                  className={`w-2 h-2 rounded-full ${getStageStatusColor(stage.status)}`}
                  title={`${stage.name} (${stage.status})`}
                />
              ))}
              <span className="text-xs text-muted-foreground">
                {production.ProductionStage.filter((s: any) => s.status === "completed").length} /
                {production.ProductionStage.length}
              </span>
            </div>
          )}

          {production.ProductionStage && production.ProductionStage.length > 0 && (
            <details className="rounded-md border p-3">
              <summary className="cursor-pointer text-sm font-medium">Этапы наряда</summary>
              {production.status==="completed"&&<p data-production-external-stages className="mt-2 text-xs text-muted-foreground">Готовность изготовления не означает закрытие заказа. Доставка и монтаж проверяются по фактическим записям заказа; одноимённые строки шаблона не подтверждают выполнение работ автоматически.</p>}
              <div className="mt-3 space-y-3">
                {production.ProductionStage.map(stage=>(
                  <ProductionStageRow key={stage.id} stage={stage}
                    canAssign={leadership&&mutable&&stage.status!=="completed"}
                    canExecute={mutable&&stage.status!=="completed"&&(leadership||(roles.includes("technologist")&&stage.assigneeId===me?.id))}
                    disabled={updatingId!==null}
                    onChange={change=>updateStage(production.id,stage.id,change)} />
                ))}
              </div>
            </details>
          )}
          {leadership && production.status==="active" && (
            <ProductionProgress key={production.id+":"+production.progress} progress={production.progress}
              disabled={updatingId!==null} onSave={progress=>updateProduction(production.id,{progress})}/>
          )}

          {dates&&mutable&&<ProductionDates key={production.id+":"+production.plannedStartDate+":"+production.plannedEndDate} production={production} disabled={updatingId!==null} onSave={change=>updateProduction(production.id,change)}/>}
          {/* Dates */}
          {(production.plannedStartDate || production.plannedEndDate) && (
            <div className="text-xs text-muted-foreground">
              {production.plannedStartDate && (
                <span className="mr-3">
                  План: с {new Date(production.plannedStartDate).toLocaleDateString("ru-RU", { timeZone: "UTC" })}
                </span>
              )}
              {production.plannedEndDate && (
                <span>
                  {production.partnerConfirmedAt ? "Подтверждённый срок: " : "Плановый срок: "}
                  {new Date(production.plannedEndDate).toLocaleDateString("ru-RU", { timeZone: "UTC" })}
                </span>
              )}
            </div>
          )}

          {/* Notes */}
          {production.notes && (
            <p className="text-sm text-muted-foreground line-clamp-2">{production.notes}</p>
          )}
          {canStart && waitingForMaterials && (
            <p className="text-sm text-muted-foreground">{partnerMode ? "Для запуска подтвердите наличие материалов партнёра." : "Для запуска подтвердите доставку наших материалов партнёру."}</p>
          )}
          {(leadership || materials) && mutable && (
            <div className="flex flex-wrap gap-2">
              {materials && canStart && waitingForMaterials && !partnerMode && (
                <Button variant="outline" size="sm" disabled={updatingId !== null}
                  onClick={() => updateProduction(production.id, { materialsReceived: true })}>
                  Материалы доставлены
                </Button>
              )}
              {leadership && canStart && (
                <Button size="sm" disabled={updatingId !== null || waitingForMaterials}
                  onClick={() => updateProduction(production.id, { status: "active" })}>
                  {production.status === "paused" ? "Возобновить" : "Запустить производство"}
                </Button>
              )}
              {leadership && production.status === "active" && (
                <Button variant="outline" size="sm" disabled={updatingId!==null} onClick={()=>updateProduction(production.id,{status:"paused"})}>Приостановить</Button>
              )}
              {leadership && production.status === "active" && (
                <Button size="sm" variant="outline" disabled={updatingId !== null || unfinished > 0}
                  onClick={() => updateProduction(production.id, { status: "completed" })}>
                  {unfinished ? "Осталось этапов изготовления: "+unfinished : "Отметить готовность"}
                </Button>
              )}
            </div>
          )}
          {actionError?.id === production.id && <p role="alert" className="text-sm text-destructive">{actionError.message}</p>}
          <ProductionCorrespondence id={production.id} address={production.Counterparty?.email} canEdit={materials && mutable}
            onDateConfirmed={(date) => setProductions((items) => items.map((item) => item.id === production.id
              ? { ...item, plannedEndDate: new Date(date), partnerConfirmedAt: new Date() }
              : item))}
          />
        </div>
        )
      })}

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteId !== null} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить производство?</AlertDialogTitle>
            <AlertDialogDescription>
              Это действие нельзя отменить. Все этапы производства также будут удалены.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Отмена</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? "Удаление..." : "Удалить"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

const STAGE_LABELS:Record<string,string>={pending:"Ожидает",active:"В работе",completed:"Завершён",blocked:"Заблокирован"}
function ProductionStageRow({stage,canAssign,canExecute,disabled,onChange}:{stage:ProductionStageData;canAssign:boolean;canExecute:boolean;disabled:boolean;onChange:(change:ProductionStageUpdateInput)=>Promise<void>}){
  const [assignee,setAssignee]=useState<string|null>(stage.assigneeId??null)
  useEffect(()=>setAssignee(stage.assigneeId??null),[stage.assigneeId])
  return <div data-production-stage-id={stage.id} className="space-y-2 border-b pb-2 last:border-b-0">
    <div className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">{stage.name}</span><Badge variant="outline">{STAGE_LABELS[stage.status]??stage.status}</Badge></div>
    {(canAssign||canExecute)&&<div className="flex flex-wrap items-center gap-2">
      {canAssign&&<>
      <EntitySearchSelect type="user" value={assignee} onValueChange={setAssignee} disabled={disabled}
        placeholder="Выберите исполнителя" className="min-w-[180px] flex-1" />
      <Button size="sm" variant="outline" disabled={disabled||assignee===(stage.assigneeId??null)}
        onClick={()=>void onChange({assigneeId:assignee})}>Сохранить исполнителя</Button></>}
      {canExecute&&(stage.status==="pending"||stage.status==="blocked")&&<Button size="sm" variant="outline" disabled={disabled} onClick={()=>void onChange({status:"active"})}>Начать этап</Button>}
      {canExecute&&stage.status==="active"&&<Button size="sm" disabled={disabled} onClick={()=>void onChange({status:"completed"})}>Завершить этап</Button>}
    </div>}
  </div>
}
function ProductionProgress({progress,disabled,onSave}:{progress:number;disabled:boolean;onSave:(progress:number)=>Promise<void>}){
 const [value,setValue]=useState(String(progress))
 const n=Number(value)
 return <div className="flex flex-wrap items-center gap-2"><label className="text-sm">Прогресс наряда, % <input type="number" min={0} max={100} step="any" value={value}
   onChange={e=>setValue(e.target.value)} disabled={disabled} className="ml-1 h-9 w-20 rounded-lg border border-input bg-card px-2"/></label>
   <Button size="sm" variant="outline" disabled={disabled||value.trim()===""||!Number.isFinite(n)||n<0||n>=100||n===progress} onClick={()=>void onSave(n)}>Сохранить прогресс</Button></div>
}

function ProductionDates({production,disabled,onSave}:{production:ProductionData;disabled:boolean;onSave:(change:ProductionUpdateInput)=>Promise<void>}){
 const date=(v:Date|string|null|undefined)=>v?new Date(v).toISOString().slice(0,10):""
 const [start,setStart]=useState(date(production.plannedStartDate))
 const [end,setEnd]=useState(date(production.plannedEndDate))
 return <div className="flex flex-wrap items-end gap-2">
 <label className="text-sm">Плановое начало <input type="date" className="block rounded border bg-background p-2" value={start} disabled={disabled} onChange={e=>setStart(e.target.value)}/></label>
 <label className="text-sm">Плановое окончание <input type="date" className="block rounded border bg-background p-2" value={end} disabled={disabled} onChange={e=>setEnd(e.target.value)}/></label>
 <Button size="sm" variant="outline" disabled={disabled||!start||!end||end<start||(start===date(production.plannedStartDate)&&end===date(production.plannedEndDate))} onClick={()=>void onSave({plannedStartDate:start,plannedEndDate:end})}>Сохранить плановые даты</Button>
 </div>
}
