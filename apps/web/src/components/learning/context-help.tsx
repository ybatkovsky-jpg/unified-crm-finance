"use client"

import { useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { learningRequest, MaterialContent } from "./learning-center"
import type { LearningMaterial } from "@/lib/learning/program"

export function ContextHelp({ contextPath }: { contextPath?: string } = {}) {
  const currentPath = usePathname()
  const pathname = contextPath ?? currentPath
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [materials, setMaterials] = useState<LearningMaterial[]>([])

  async function show() {
    setOpen(true); setLoading(true); setError(""); setMaterials([])
    try {
      const data = await learningRequest()
      setMaterials(data.catalog.flatMap((program: { materials: LearningMaterial[] }) => program.materials)
        .filter((material: LearningMaterial) => pathname === material.path || pathname.startsWith(material.path + "/") || (pathname.startsWith("/offers/") && material.id === "sales-offer")))
    } catch { setError("Не удалось загрузить инструкции.") }
    finally { setLoading(false) }
  }

  return <Dialog open={open} onOpenChange={setOpen}>
    <Button variant="ghost" size="icon" aria-label="Справка по текущему разделу" onClick={show}>?</Button>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader><DialogTitle>Справка по разделу</DialogTitle><DialogDescription>Инструкции, доступные вашей роли.</DialogDescription></DialogHeader>
      {loading && <p role="status">Загрузка…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !materials.length && <p>Для этого раздела пока нет опубликованных инструкций.</p>}
      {materials.map(material => <div className="border-b pb-4" key={material.id}><MaterialContent material={material} /></div>)}
      <Link href="/learning" className="text-primary underline">Перейти к обучению</Link>
    </DialogContent>
  </Dialog>
}
