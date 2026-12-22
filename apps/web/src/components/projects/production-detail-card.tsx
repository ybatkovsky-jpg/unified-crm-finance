"use client"

import { useState } from "react"
import { useMe } from "@/components/layout/use-me"
import { productionActionScope } from "@/lib/auth/production-actions"
import { editable, incompleteFactoryStages } from "@/lib/db/production-policy"
import { ChevronDown, ChevronUp, Play, Check, Edit2, Save, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { productionsApi } from "@/lib/api/productions"
import type { ProductionData } from "@/lib/api/types"

interface ProductionDetailCardProps {
  production: ProductionData
  onUpdate?: (production: ProductionData) => void
}

const STATUS_LABELS: Record<string, string> = {
  planning: "Планирование",
  active: "В работе",
  completed: "Завершено",
  paused: "На паузе",
}

const STATUS_VARIANTS: Record<string, "default" | "secondary" | "outline"> = {
  planning: "outline",
  active: "default",
  completed: "secondary",
  paused: "outline",
}

const TYPE_LABELS: Record<string, string> = {
  PLATE: "Плитные материалы",
  COUNTERTOP: "Столешницы",
}

const MATERIAL_MODE_LABELS: Record<string, string> = {
  our_materials: "Из наших материалов",
  partner_materials: "Из материала партнёра",
}

const STAGE_STATUS_LABELS: Record<string, string> = {
  pending: "Ожидает",
  in_progress: "В работе",
  completed: "Завершён",
  blocked: "Заблокирован",
}

const STAGE_STATUS_COLORS: Record<string, string> = {
  pending: "text-muted-foreground",
  in_progress: "text-info",
  completed: "text-success",
  blocked: "text-destructive",
}

function formatDate(date: string | Date | null | undefined): string {
  if (!date) return "-"
  if (date instanceof Date) return date.toLocaleDateString("ru-RU")
  return new Date(date).toLocaleDateString("ru-RU")
}

export function ProductionDetailCard({ production, onUpdate }: ProductionDetailCardProps) {
  const {me,loading:meLoading}=useMe()
  const roles=meLoading?[]:me?.roleCodes??[]
  const leadership=productionActionScope(roles,"start")==="all"
  const mutable=editable(production.status)
  const canEdit=leadership&&mutable
  const [error,setError]=useState<string|null>(null)
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [loading, setLoading] = useState(false)
  const [actionLoading, setActionLoading] = useState<"start" | "complete" | null>(null)

  // Edit form state
  const [notes, setNotes] = useState(production.notes || "")
  const [plannedStartDate, setPlannedStartDate] = useState(
    production.plannedStartDate ? new Date(production.plannedStartDate).toISOString().split("T")[0] : ""
  )
  const [plannedEndDate, setPlannedEndDate] = useState(
    production.plannedEndDate ? new Date(production.plannedEndDate).toISOString().split("T")[0] : ""
  )

  const getTypeLabel = (): string => {
    const type = production.type ?? undefined
    return type ? TYPE_LABELS[type] || type : "Производство"
  }

  const handleStart = async () => {
    if(!leadership||!mutable)return
    setError(null)
    setActionLoading("start")
    try {
      const response = await productionsApi.updateProduction(production.id, {
        status: "active",
      })
      onUpdate?.(response.data)
    } catch (err) {
      setError(err instanceof Error?err.message:"Операция не выполнена.")
    } finally {
      setActionLoading(null)
    }
  }

  const handleComplete = async () => {
    if(!leadership||production.status!=="active")return
    setError(null)
    setActionLoading("complete")
    try {
      const response = await productionsApi.updateProduction(production.id, {
        status: "completed",
      })
      onUpdate?.(response.data)
    } catch (err) {
      setError(err instanceof Error?err.message:"Операция не выполнена.")
    } finally {
      setActionLoading(null)
    }
  }

  const handleStatusChange = async (value: string | null) => {
    if (!value || !leadership || !mutable) return
    setError(null)
    const newStatus = value
    setLoading(true)
    try {
      const response = await productionsApi.updateProduction(production.id, {
        status: newStatus,
      })
      onUpdate?.(response.data)
    } catch (err) {
      setError(err instanceof Error?err.message:"Операция не выполнена.")
    } finally {
      setLoading(false)
    }
  }

  const handleSaveEdit = async () => {
    if(!canEdit)return
    setError(null)
    setLoading(true)
    try {
      const response = await productionsApi.updateProduction(production.id, {
        notes: notes || undefined,
        plannedStartDate: plannedStartDate || undefined,
        plannedEndDate: plannedEndDate || undefined,
      })
      onUpdate?.(response.data)
      setEditing(false)
    } catch (err) {
      setError(err instanceof Error?err.message:"Операция не выполнена.")
    } finally {
      setLoading(false)
    }
  }

  const handleCancelEdit = () => {
    setNotes(production.notes || "")
    setPlannedStartDate(
      production.plannedStartDate ? new Date(production.plannedStartDate).toISOString().split("T")[0] : ""
    )
    setPlannedEndDate(
      production.plannedEndDate ? new Date(production.plannedEndDate).toISOString().split("T")[0] : ""
    )
    setEditing(false)
  }

  const canStart = leadership && (production.status === "planning" || production.status === "paused")
  const canComplete = leadership && production.status === "active"

  return (
    <div className="min-w-0 rounded-lg border bg-card overflow-hidden">
      {/* Header - Always Visible */}
      <div className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant="outline">{getTypeLabel()}</Badge>
            {production.materialMode && (
              <Badge variant="outline" className="text-xs">
                {MATERIAL_MODE_LABELS[production.materialMode] || production.materialMode}
              </Badge>
            )}
            <Badge variant={STATUS_VARIANTS[production.status] || "outline"}>
              {STATUS_LABELS[production.status] || production.status}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {/* Quick Actions */}
            {canStart && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleStart}
                disabled={actionLoading === "start"}
              >
                <Play className="size-3 mr-1" />
                {production.status==="paused"?"Возобновить":"Начать"}
              </Button>
            )}
            {canComplete && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleComplete}
                disabled={actionLoading !== null || incompleteFactoryStages(production.ProductionStage??[]).length>0}
              >
                <Check className="size-3 mr-1" />
                Завершить
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label="Подробности наряда"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            </Button>
          </div>
        </div>

        {/* Partner Info */}
        {(production as any).Counterparty && (
          <div className="text-sm">
            <span className="text-muted-foreground">Партнёр: </span>
            <span className="font-medium">{(production as any).Counterparty.name}</span>
            {(production as any).Counterparty.contactPerson && (
              <span className="text-muted-foreground ml-2">
                ({(production as any).Counterparty.contactPerson})
              </span>
            )}
          </div>
        )}

        {/* Progress Bar */}
        {production.progress > 0 && (
          <div className="space-y-1">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Прогресс</span>
              <span>{Math.round(production.progress)}%</span>
            </div>
            <Progress value={production.progress} className="h-2" />
          </div>
        )}

        {/* Stage Summary */}
        {production.ProductionStage && production.ProductionStage.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs text-muted-foreground">Этапы:</span>
            {production.ProductionStage.map((stage: any) => {
              const statusColors: Record<string, string> = {
                pending: "bg-muted",
                in_progress: "bg-info",
                completed: "bg-success",
                blocked: "bg-destructive",
              }
              const colorClass = statusColors[stage.status] || "bg-muted"
              return (
                <div
                  key={stage.id}
                  className={`w-2 h-2 rounded-full ${colorClass}`}
                  title={`${stage.name} (${stage.status})`}
                />
              )
            })}
            <span className="text-xs text-muted-foreground">
              {production.ProductionStage.filter((s: any) => s.status === "completed").length} /
              {production.ProductionStage.length}
            </span>
          </div>
        )}
      </div>

      {error&&<p role="alert" className="p-3 text-sm text-destructive">{error}</p>}
      {/* Expanded Content */}
      {expanded && (
        <div className="border-t bg-muted/30 p-4 space-y-4">
          {/* Edit/Save Actions */}
          <div className="flex justify-end">
            {editing && canEdit ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={handleCancelEdit}>
                  <X className="size-3 mr-1" />
                  Отмена
                </Button>
                <Button size="sm" onClick={handleSaveEdit} disabled={loading}>
                  <Save className="size-3 mr-1" />
                  {loading ? "Сохранение..." : "Сохранить"}
                </Button>
              </div>
            ) : canEdit ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Edit2 className="size-3 mr-1" />
                Изменить
              </Button>
            ) : null}
          </div>

          {/* Edit Form or Display */}
          {editing && canEdit ? (
            <div className="grid gap-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium">Плановая дата начала</label>
                  <Input
                    type="date"
                    value={plannedStartDate}
                    onChange={(e) => setPlannedStartDate(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Плановая дата окончания</label>
                  <Input
                    type="date"
                    value={plannedEndDate}
                    onChange={(e) => setPlannedEndDate(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Заметки</label>
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Дополнительная информация..."
                  rows={3}
                />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Dates */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-muted-foreground">План. начало:</span>{" "}
                  <span className="font-medium">{formatDate(production.plannedStartDate)}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">План. окончание:</span>{" "}
                  <span className="font-medium">{formatDate(production.plannedEndDate)}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">Факт. начало:</span>{" "}
                  <span className="font-medium">{formatDate(production.actualStartDate)}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">Факт. окончание:</span>{" "}
                  <span className="font-medium">{formatDate(production.actualEndDate)}</span>
                </div>
              </div>

              {/* Notes */}
              {production.notes && (
                <div>
                  <span className="text-sm text-muted-foreground">Заметки:</span>
                  <p className="text-sm mt-1">{production.notes}</p>
                </div>
              )}

              {/* Status Change Dropdown */}
              {canEdit&&<div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Изменить статус:</span>
                <Select
                  value={production.status}
                  onValueChange={handleStatusChange}
                  disabled={loading}
                  items={STATUS_LABELS}
                >
                  <SelectTrigger className="w-[180px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(STATUS_LABELS).filter(([value])=>value===production.status||(production.status==="planning"&&value==="active")||(production.status==="paused"&&value==="active")||(production.status==="active"&&value==="paused")).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>}
            </div>
          )}

          {/* Stages List */}
          {production.ProductionStage && production.ProductionStage.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-sm font-medium">Этапы производства</h4>
              <div className="space-y-2">
                {production.ProductionStage.map((stage: any) => (
                  <div
                    key={stage.id}
                    className="flex items-center justify-between p-2 bg-background rounded border"
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-muted-foreground text-xs">{stage.order}.</span>
                      <span className="text-sm font-medium">{stage.name}</span>
                      <Badge
                        variant="outline"
                        className={`text-xs ${STAGE_STATUS_COLORS[stage.status] || ""}`}
                      >
                        {STAGE_STATUS_LABELS[stage.status] || stage.status}
                      </Badge>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {stage.startDate || stage.endDate ? (
                        <>
                          {formatDate(stage.startDate)}
                          {stage.startDate && stage.endDate && " — "}
                          {formatDate(stage.endDate)}
                        </>
                      ) : (
                        "-"
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
