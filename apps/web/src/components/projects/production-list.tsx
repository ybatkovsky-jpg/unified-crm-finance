"use client"

import { useState, useEffect } from "react"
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
import { ProductionCorrespondence } from "./production-correspondence"
import { formatDeadlineLabel, getDeadlineInfo } from "@/lib/utils"

interface ProductionListProps {
  projectId: string
  canEdit?: boolean
  onUpdate?: () => void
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
  our_materials: "Наши материалы",
  partner_materials: "Материал партнёра",
}

const STAGE_STATUS_COLORS: Record<string, string> = {
  pending: "bg-muted",
  in_progress: "bg-info",
  completed: "bg-success",
  blocked: "bg-destructive",
}

function getStageStatusColor(status: string): string {
  return STAGE_STATUS_COLORS[status] || STAGE_STATUS_COLORS.pending
}

export function ProductionList({ projectId, canEdit = true, onUpdate }: ProductionListProps) {
  const [productions, setProductions] = useState<ProductionData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null)

  const updateProduction = async (id: string, change: ProductionUpdateInput) => {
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
      setError("Не удалось загрузить производства")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchProductions()
  }, [projectId])

  const handleDelete = async () => {
    if (!deleteId) return

    setDeleting(true)
    try {
      await productionsApi.deleteProduction(deleteId)
      setProductions((prev) => prev.filter((p) => p.id !== deleteId))
      setDeleteId(null)
      onUpdate?.()
    } catch (err) {
      console.error("Failed to delete production:", err)
      setError("Не удалось удалить производство")
    } finally {
      setDeleting(false)
    }
  }

  const getTypeLabel = (production: ProductionData): string => {
    const type = production.type ?? undefined
    return type ? TYPE_LABELS[type] || type : "Производство"
  }

  if (loading) {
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
        const waitingForMaterials = production.materialMode !== "partner_materials" && !production.materialsReceivedAt
        const title = production.title ?? getTypeLabel(production)
        const canStart = production.status === "planning" || production.status === "paused"
        const deadline = production.status === "completed" ? null : getDeadlineInfo(production.plannedEndDate)
        return (
        <div
          key={production.id}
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
            {canEdit && (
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

          {/* Partner Info */}
          {production.Counterparty && (
            <div className="text-sm text-muted-foreground">
              Партнёр: <span className="font-medium text-foreground">{production.Counterparty.name}</span>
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

          {/* Dates */}
          {(production.plannedStartDate || production.plannedEndDate) && (
            <div className="text-xs text-muted-foreground">
              {production.plannedStartDate && (
                <span className="mr-3">
                  План: с {new Date(production.plannedStartDate).toLocaleDateString("ru-RU")}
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
            <p className="text-sm text-muted-foreground">Для запуска подтвердите доставку наших материалов партнёру.</p>
          )}
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {canStart && waitingForMaterials && (
                <Button variant="outline" size="sm" disabled={updatingId !== null}
                  onClick={() => updateProduction(production.id, { materialsReceived: true })}>
                  Материалы доставлены
                </Button>
              )}
              {canStart && (
                <Button size="sm" disabled={updatingId !== null || waitingForMaterials}
                  onClick={() => updateProduction(production.id, { status: "active" })}>
                  {production.status === "paused" ? "Возобновить" : "Запустить производство"}
                </Button>
              )}
              {production.status === "active" && (
                <Button size="sm" variant="outline" disabled={updatingId !== null}
                  onClick={() => updateProduction(production.id, { status: "completed" })}>
                  Отметить готовность
                </Button>
              )}
            </div>
          )}
          {actionError?.id === production.id && <p role="alert" className="text-sm text-destructive">{actionError.message}</p>}
          <ProductionCorrespondence id={production.id} address={production.Counterparty?.email} canEdit={canEdit}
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
