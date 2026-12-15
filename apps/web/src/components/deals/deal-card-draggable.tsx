"use client"
import { useDraggable } from "@dnd-kit/core"
import { GripVertical } from "lucide-react"
import { DealCard } from "./deal-card"
import type { DealData } from "@/lib/api/types"

export function DraggableDealCard({ deal }: { deal: DealData }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: deal.id,
    data: { dealId: deal.id, stageId: deal.stageId },
  })
  return (
    <div ref={setNodeRef} className="relative min-w-0">
      <div className="pr-10"><DealCard deal={deal} isDragging={isDragging} /></div>
      <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners}
        aria-label={`Переместить сделку ${deal.title}`}
        className="absolute right-0 top-0 grid h-11 w-9 touch-none cursor-grab place-items-center rounded-md border bg-card text-muted-foreground hover:text-primary active:cursor-grabbing">
        <GripVertical className="size-4" aria-hidden="true"/>
      </button>
    </div>
  )
}
