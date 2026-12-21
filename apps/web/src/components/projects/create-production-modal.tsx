"use client"

import { useState, useEffect, useRef } from "react"
import { Plus } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"
import { productionsApi, ApiClientError } from "@/lib/api/productions"
import { counterpartiesApi } from "@/lib/api/counterparties"
import type { CounterpartyData, ProductionData } from "@/lib/api/types"

interface CreateProductionModalProps {
  projectId: string
  onCreate?: (production: ProductionData) => void
}

const PRODUCTION_TYPE_OPTIONS = [
  { value: "PLATE", label: "Плитные материалы" },
  { value: "COUNTERTOP", label: "Столешницы" },
]

const MATERIAL_MODE_OPTIONS = [
  { value: "our_materials", label: "Из наших материалов" },
  { value: "partner_materials", label: "Из материала партнёра" },
]

const SKILL_TAG_LABELS: Record<string, string> = {
  plate: "ДСП/МДФ",
  stone: "Камень",
  glass: "Стекло",
  concrete: "Бетон",
  paint: "Покраска/плёнка",
  universal: "Универсал",
}

type CreationPayload = {
  title: string
  partnerId: string | null
  materialMode: string
  type: "PLATE" | "COUNTERTOP"
  plannedStartDate: string | undefined
  plannedEndDate: string | undefined
  notes: string | undefined
}
type CreationAttempt = { key: string; fingerprint: string; state: "submitting" | "uncertain"; payload: CreationPayload }
const attemptStorageKey = (projectId: string) => `crm:create-production-attempt:${projectId}`
const readCreationAttempt = (projectId: string): CreationAttempt | null => {
  try {
    const raw = window.sessionStorage.getItem(attemptStorageKey(projectId))
    if (!raw) return null
    const value = JSON.parse(raw) as CreationAttempt
    if (!value?.key || !value.fingerprint || !value.payload) return null
    return { ...value, state: "uncertain" }
  } catch { return null }
}
const saveCreationAttempt = (projectId: string, attempt: CreationAttempt | null) => {
  try {
    if (attempt) window.sessionStorage.setItem(attemptStorageKey(projectId), JSON.stringify(attempt))
    else window.sessionStorage.removeItem(attemptStorageKey(projectId))
  } catch { /* storage unavailable: keep in-memory attempt for this mounted form */ }
}

export function CreateProductionModal({ projectId, onCreate }: CreateProductionModalProps) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [title, setTitle] = useState("")

  // Form fields
  const [type, setType] = useState<"PLATE" | "COUNTERTOP">("PLATE")
  const [partnerId, setPartnerId] = useState<string>("")
  const [materialMode, setMaterialMode] = useState<string>("our_materials")
  const [plannedStartDate, setPlannedStartDate] = useState("")
  const [plannedEndDate, setPlannedEndDate] = useState("")
  const [notes, setNotes] = useState("")
  const createAttempt = useRef<CreationAttempt | null>(null)
  const submitting = useRef(false)

  // Counterparties — fetched ONLY to resolve skill tags (badges) for the selected
  // partner; the select itself searches server-side via /api/search/entities.
  const [partners, setPartners] = useState<CounterpartyData[]>([])

  const fetchPartners = async () => {
    try {
      const response = await counterpartiesApi.getCounterparties({ type: "supplier" })
      setPartners(response.data)
    } catch (err) {
      console.error("Failed to fetch counterparties:", err)
    }
  }

  useEffect(() => {
    if (open) {
      fetchPartners()
    }
  }, [open])

  // A lost response survives closing/reopening the dialog (and client-side navigation)
  // within this browser tab. Never mint a new key for an unresolved attempt.
  useEffect(() => {
    const saved = readCreationAttempt(projectId)
    if (!saved) return
    createAttempt.current = saved
    setTitle(saved.payload.title)
    setType(saved.payload.type)
    setPartnerId(saved.payload.partnerId ?? "")
    setMaterialMode(saved.payload.materialMode)
    setPlannedStartDate(saved.payload.plannedStartDate ?? "")
    setPlannedEndDate(saved.payload.plannedEndDate ?? "")
    setNotes(saved.payload.notes ?? "")
    setError("Есть незавершённая отправка. Повторите исходный запрос или явно откажитесь от него.")
  }, [projectId])

  const resetForm = () => {
    createAttempt.current = null
    saveCreationAttempt(projectId, null)
    setTitle("")
    setType("PLATE")
    setPartnerId("")
    setMaterialMode("our_materials")
    setPlannedStartDate("")
    setPlannedEndDate("")
    setNotes("")
    setError(null)
  }

  const handleOpenChange = (isOpen: boolean) => {
    if (submitting.current) return
    setOpen(isOpen)
    if (!isOpen && createAttempt.current?.state !== "uncertain") {
      resetForm()
    }
  }

  const selectedPartner = partners.find(p => p.id === partnerId)
  const partnerSkillTags: string[] = selectedPartner?.types
    ? (Array.isArray(selectedPartner.types) ? selectedPartner.types as string[] : [])
    : []

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const payload: CreationPayload = {
      title: title.trim(),
      partnerId: partnerId || null,
      materialMode: materialMode || "our_materials",
      type: type,
      plannedStartDate: plannedStartDate || undefined,
      plannedEndDate: plannedEndDate || undefined,
      notes: notes || undefined,
    }
    const fingerprint = JSON.stringify({ projectId, ...payload })
    const previous = createAttempt.current
    if (previous?.state === "uncertain" && previous.fingerprint !== fingerprint) {
      setError("Результат предыдущей отправки неизвестен. Сначала повторите исходный запрос или откажитесь от него.")
      return
    }
    if (submitting.current) return
    submitting.current = true
    setError(null)
    setLoading(true)

    try {
      if (!createAttempt.current || createAttempt.current.fingerprint !== fingerprint) {
        createAttempt.current = { key: crypto.randomUUID(), fingerprint, state: "submitting", payload }
      }
      createAttempt.current.state = "submitting"
      saveCreationAttempt(projectId, createAttempt.current)
      const response = await productionsApi.createProduction(projectId, { ...payload, idempotencyKey: createAttempt.current.key })
      createAttempt.current = null
      saveCreationAttempt(projectId, null)

      setOpen(false)
      resetForm()
      try {
        onCreate?.(response.data)
      } catch (error) {
        console.error("Production created; UI refresh failed:", error)
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        // A definite HTTP rejection means no uncertain attempt remains.
        createAttempt.current = null
        saveCreationAttempt(projectId, null)
        setError(err.message)
      } else {
        if (createAttempt.current) {
          createAttempt.current = { ...createAttempt.current, state: "uncertain", payload }
          saveCreationAttempt(projectId, createAttempt.current)
        }
        console.error("Failed to create production:", err)
        setError("Результат отправки неизвестен. Повторите отправку: тот же запрос безопасен и не создаст дубль.")
      }
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const isFormValid = title.trim().length > 0 && type !== null

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <Plus className="size-4" />
        <span className="ml-1.5">Добавить наряд</span>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[500px]">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Производственный наряд</DialogTitle>
            <DialogDescription>
              Укажите, какую часть заказа изготовит партнёр, из чьих материалов и к какому сроку.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            {error && (
              <div role="alert" className="text-sm text-destructive bg-destructive/10 p-2 rounded">
                {error}
              </div>
            )}

            <div className="grid gap-2">
              <Label htmlFor="production-title">Название наряда</Label>
              <Input
                id="production-title"
                maxLength={120}
                placeholder="Например, корпус кухни"
                required
                disabled={loading}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>

            {/* Production Type */}
            <div className="grid gap-2">
              <Label htmlFor="type">Тип производства *</Label>
              <Select
                value={type || ""}
                onValueChange={(value) => setType(value as "PLATE" | "COUNTERTOP")}
                items={Object.fromEntries(PRODUCTION_TYPE_OPTIONS.map((o) => [o.value, o.label]))}
              >
                <SelectTrigger id="type" disabled={loading}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRODUCTION_TYPE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Partner Selection */}
            <div className="grid gap-2">
              <Label htmlFor="partner">Производство-партнёр</Label>
              <EntitySearchSelect
                id="partner"
                type="counterparty"
                counterpartyType="supplier"
                value={partnerId || null}
                onValueChange={(value) => setPartnerId(value ?? "")}
                placeholder="Выберите партнёра"
                disabled={loading}
              />
              {/* Show skill tags for selected partner */}
              {partnerSkillTags.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1">
                  {partnerSkillTags.map(tag => (
                    <Badge key={tag} variant="secondary" className="text-xs">
                      {SKILL_TAG_LABELS[tag] || tag}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {/* Material Mode */}
            <div className="grid gap-2">
              <Label htmlFor="materialMode">Режим материала</Label>
              <Select
                value={materialMode}
                onValueChange={(value) => value && setMaterialMode(value)}
                items={Object.fromEntries(MATERIAL_MODE_OPTIONS.map((o) => [o.value, o.label]))}
              >
                <SelectTrigger id="materialMode" disabled={loading}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MATERIAL_MODE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Planned Dates */}
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="plannedStartDate">Плановая дата начала</Label>
                <Input
                  id="plannedStartDate"
                  type="date"
                  disabled={loading}
                  value={plannedStartDate}
                  onChange={(e) => setPlannedStartDate(e.target.value)}
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="plannedEndDate">Плановая дата окончания</Label>
                <Input
                  id="plannedEndDate"
                  type="date"
                  disabled={loading}
                  value={plannedEndDate}
                  onChange={(e) => setPlannedEndDate(e.target.value)}
                />
              </div>
            </div>

            {/* Notes */}
            <div className="grid gap-2">
              <Label htmlFor="notes">Заметки</Label>
              <Textarea
                id="notes"
                disabled={loading}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Дополнительная информация о производстве..."
                rows={3}
              />
            </div>
          </div>

          <DialogFooter>
            {createAttempt.current?.state === "uncertain" && (
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => {
                  createAttempt.current = null
                  resetForm()
                  setError(null)
                }}
              >
                Отказаться от повторения
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={loading}
            >
              Отмена
            </Button>
            <Button type="submit" disabled={loading || !isFormValid}>
              {loading ? "Создание..." : "Создать"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
