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
  actorId: string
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
const attemptStorageKey = (actorId: string, projectId: string) => ["crm", "production-create", "v1", encodeURIComponent(actorId), encodeURIComponent(projectId)].join(":")
const readCreationAttempt = (actorId: string, projectId: string): CreationAttempt | null => {
  const raw = window.sessionStorage.getItem(attemptStorageKey(actorId, projectId))
  if (!raw) return null
  const value = JSON.parse(raw) as CreationAttempt
  if (!value?.key || !value.fingerprint || !value.payload) throw new Error("Corrupted production creation attempt")
  return { ...value, state: "uncertain" }
}
const saveCreationAttempt = (actorId: string, projectId: string, attempt: CreationAttempt | null): boolean => {
  try {
    if (attempt) window.sessionStorage.setItem(attemptStorageKey(actorId, projectId), JSON.stringify(attempt))
    else window.sessionStorage.removeItem(attemptStorageKey(actorId, projectId))
    return true
  } catch { return false }
}

export function CreateProductionModal({ projectId, actorId, onCreate }: CreateProductionModalProps) {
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
  const [storageBlocked, setStorageBlocked] = useState(false)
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
    try {
      const saved = readCreationAttempt(actorId, projectId)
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
    } catch {
      setStorageBlocked(true)
      setError("Сохранённая попытка создания повреждена или недоступна. Создание заблокировано до явного отказа от неё.")
    }
  }, [actorId, projectId])

  const restoreOriginalAttempt = () => {
    const attempt = createAttempt.current
    if (!attempt) return
    const p = attempt.payload
    setTitle(p.title)
    setType(p.type)
    setPartnerId(p.partnerId ?? "")
    setMaterialMode(p.materialMode)
    setPlannedStartDate(p.plannedStartDate ?? "")
    setPlannedEndDate(p.plannedEndDate ?? "")
    setNotes(p.notes ?? "")
    setError("Исходный запрос восстановлен. Повторите отправку.")
  }

  const resetForm = () => {
    createAttempt.current = null
    saveCreationAttempt(actorId, projectId, null)
    setStorageBlocked(false)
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
    if (storageBlocked) {
      setError("Сохранённая попытка недоступна или повреждена. Создание заблокировано до явного отказа.")
      return
    }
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
      if (!saveCreationAttempt(actorId, projectId, createAttempt.current)) {
        setError("Не удалось сохранить ключ попытки в sessionStorage. Создание не отправлено.")
        return
      }
      const response = await productionsApi.createProduction(projectId, { ...payload, idempotencyKey: createAttempt.current.key })
      createAttempt.current = null
      saveCreationAttempt(actorId, projectId, null)

      setOpen(false)
      resetForm()
      try {
        onCreate?.(response.data)
      } catch (error) {
        console.error("Production created; UI refresh failed:", error)
      }
    } catch (err) {
      // Any failed HTTP response may arrive AFTER the server committed the order
      // (proxy 502, lost body, replay after rights revocation). Conservatively
      // keep the original key+payload until the user retries or explicitly abandons.
      if (createAttempt.current) {
        createAttempt.current = { ...createAttempt.current, state: "uncertain" }
        saveCreationAttempt(actorId, projectId, createAttempt.current)
      }
      const details = err instanceof ApiClientError ? err.message : "Ответ сервера не получен."
      setError(`${details} Результат создания наряда не подтверждён. Повторите исходную отправку с тем же ключом.`)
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
              <>
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={restoreOriginalAttempt}
              >
                Восстановить исходный запрос
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => {
                  if (!window.confirm("Предыдущий наряд мог быть создан. Перед новой отправкой проверьте список нарядов. Отказаться от восстановления попытки?")) return
                  createAttempt.current = null
                  resetForm()
                  setError(null)
                }}
              >
                Отказаться от повторения
              </Button>
              </>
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
