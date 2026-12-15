"use client"

import type { LucideIcon } from "lucide-react"
import { Inbox } from "lucide-react"
import { cn } from "@/lib/utils"

interface EmptyStateProps {
  icon?: LucideIcon
  title: string
  description?: string
  action?: React.ReactNode
  className?: string
}

/**
 * Единое пустое состояние для списков и разделов.
 */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "signature-empty flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-4 py-10 text-center sm:px-6 sm:py-12",
        className
      )}
    >
      <div className="grid size-14 place-items-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
        <Icon className="size-6" />
      </div>
      <p className="text-base font-semibold">{title}</p>
      {description && (
        <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
