"use client"

import { ChevronRight, Loader2 } from "lucide-react"
import type { DealStageData } from "@/lib/api/types"
import { cn } from "@/lib/utils"

interface DealStageFunnelProps {
  stages: DealStageData[]
  currentStageId: string
  onSelect: (stageId: string) => void
  disabled?: boolean
}

/**
 * Линия воронки в карточке сделки. Текущая стадия отмечена цветом,
 * на любую другую стадию можно перейти кликом.
 */
export function DealStageFunnel({ stages, currentStageId, onSelect, disabled = false }: DealStageFunnelProps) {
  if (stages.length === 0) return null

  const ordered = [...stages].sort((a, b) => a.order - b.order)
  const current = ordered.find((stage) => stage.id === currentStageId)
  const currentOrder = current?.order ?? Number.NEGATIVE_INFINITY

  return (
    <nav aria-label="Воронка сделки" className="space-y-1.5">
      <ol className="flex flex-wrap items-center gap-1 sm:flex-nowrap sm:gap-0.5 sm:overflow-x-auto sm:pb-1">
        {ordered.map((stage, index) => {
          const active = stage.id === currentStageId
          const passed = stage.order < currentOrder
          return (
            <li key={stage.id} className="flex min-w-0 items-center gap-0.5 sm:min-w-[104px] sm:flex-1">
              <button
                type="button"
                onClick={() => onSelect(stage.id)}
                disabled={disabled || active}
                aria-current={active ? "step" : undefined}
                title={active ? `Текущий этап: ${stage.name}` : `Перейти на этап «${stage.name}»`}
                style={active ? { backgroundColor: stage.color || "#475569" } : undefined}
                className={cn(
                  "flex w-full items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors sm:py-2 sm:text-sm",
                  active
                    ? "border-transparent font-medium text-white shadow-sm"
                    : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                  passed && !active && "bg-muted/50 text-foreground/80",
                  disabled && !active && "cursor-not-allowed opacity-60",
                  !active && "cursor-pointer"
                )}
              >
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: active ? "rgba(255,255,255,0.85)" : stage.color || "#94a3b8" }}
                />
                <span className="truncate">{stage.name}</span>
              </button>
              {index < ordered.length - 1 && (
                <ChevronRight aria-hidden className="hidden size-3.5 shrink-0 text-muted-foreground/50 sm:block" />
              )}
            </li>
          )
        })}
      </ol>
      {disabled && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <Loader2 className="size-3 animate-spin" /> Смена этапа…
        </p>
      )}
    </nav>
  )
}
