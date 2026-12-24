"use client"

import { useState, useEffect, useRef } from "react"
import { useMe } from "@/components/layout/use-me"
import { productionActionScope } from "@/lib/auth/production-actions"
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

import { notifyCreated } from "./notify-production-created"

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
  if (raw === null) return null
  const value = JSON.parse(raw) as CreationAttempt
  const p = value?.payload
  if (!p || typeof value.key !== "string" || !/^[a-zA-Z0-9_-]{16,128}$/.test(value.key)
    || !["submitting", "uncertain"].includes(value.state)
    || typeof p.title !== "string" || !p.title.trim() || p.title.length > 120
    || !(p.partnerId === null || typeof p.partnerId === "string")
    || !["PLATE", "COUNTERTOP"].includes(p.type)
    || !["our_materials", "partner_materials"].includes(p.materialMode)
    || [p.notes, p.plannedStartDate, p.plannedEndDate].some(v => v !== undefined && typeof v !== "string")
    || Object.keys(p).some(k => !["title","partnerId","materialMode","type","plannedStartDate","plannedEndDate","notes"].includes(k))
    || JSON.stringify({ projectId, ...p }) !== value.fingerprint) throw new Error("Invalid attempt")
  return { ...value, state: "uncertain" }
}
export function CreateProductionModal(props: CreateProductionModalProps) {
  const {me,loading}=useMe()
  if(loading||!me?.id||me.id!==props.actorId||productionActionScope(me.roleCodes??[],"create")==="none")return null
  return <ScopedProductionModal key={attemptStorageKey(props.actorId, props.projectId)} {...props} />
}

function ScopedProductionModal({ projectId, actorId, onCreate }: CreateProductionModalProps) {
  const {me,loading:meLoading}=useMe()
  const roles=meLoading||me?.id!==actorId?[]:me?.roleCodes??[]
  const canCreate=productionActionScope(roles,"create")!=="none"
  const canMaterials=productionActionScope(roles,"materials")==="all"
  const canDates=productionActionScope(roles,"dates")!=="none"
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
  const slot = attemptStorageKey(actorId, projectId)
  const legacy = "crm:create-production-attempt:" + projectId
  const snapshot = useRef<string | null | undefined>(undefined)
  const legacySnapshot = useRef<string | null | undefined>(undefined)
  const persist = (next: CreationAttempt | null, discard = false) => {
    try {
      const storage = window.sessionStorage
      if (snapshot.current === undefined || storage.getItem(slot) !== snapshot.current ||
          storage.getItem(legacy) !== legacySnapshot.current) return false
      if (legacySnapshot.current !== null) {
        if (!discard) return false
        storage.removeItem(legacy)
        legacySnapshot.current = null
      }
      const raw = next ? JSON.stringify(next) : null
      if (raw === null) storage.removeItem(slot)
      else storage.setItem(slot, raw)
      if (storage.getItem(slot) !== raw) return false
      snapshot.current = raw
      return true
    } catch { return false }
  }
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
    if (open && canMaterials) {
      fetchPartners()
    }
  }, [open, canMaterials])

  // A lost response survives closing/reopening the dialog (and client-side navigation)
  // within this browser tab. Never mint a new key for an unresolved attempt.
  useEffect(() => {
    try {
      snapshot.current = window.sessionStorage.getItem(slot)
      legacySnapshot.current = window.sessionStorage.getItem(legacy)
      if (legacySnapshot.current !== null) throw new Error("Unscoped legacy attempt")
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
  }, [actorId, projectId, slot, legacy])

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
    if (!isOpen && !storageBlocked && !createAttempt.current) {
      resetForm()
    }
  }

  const selectedPartner = partners.find(p => p.id === partnerId)
  const partnerSkillTags: string[] = selectedPartner?.types
    ? (Array.isArray(selectedPartner.types) ? selectedPartner.types as string[] : [])
    : []

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting.current) return
    if(!canCreate){setError("Нет права создавать наряд.");return}
    if((!canMaterials&&(partnerId||materialMode!=="our_materials"))||(!canDates&&(plannedStartDate||plannedEndDate))){setError("Сохранённая попытка содержит недоступные текущей роли поля. Отправка запрещена.");return}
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
    submitting.current = true
    setError(null)
    setLoading(true)

    try {
      if (!createAttempt.current || createAttempt.current.fingerprint !== fingerprint) {
        createAttempt.current = { key: crypto.randomUUID(), fingerprint, state: "submitting", payload }
      }
      createAttempt.current.state = "submitting"
      if (!persist(createAttempt.current)) {
        createAttempt.current = previous ? { ...previous, state: "uncertain" } : null
        setStorageBlocked(true)
        setError("Не удалось сохранить ключ попытки в sessionStorage. Создание не отправлено.")
        return
      }
      const response = await productionsApi.createProduction(projectId, { ...payload, idempotencyKey: createAttempt.current.key }, actorId)
      if (typeof response?.data?.id !== "string" || !response.data.id.trim() || response.data.projectId !== projectId) throw new Error("Invalid receipt")
      const cleared = persist(null)
      setOpen(false)
      resetForm()
      if (!cleared) {
        setStorageBlocked(true)
        setError("Наряд создан, но ключ не удалён. Проверьте список и обновите страницу.")
      }
      await notifyCreated(response.data, onCreate)
    } catch (err) {
      // Any failed HTTP response may arrive AFTER the server committed the order
      // (proxy 502, lost body, replay after rights revocation). Conservatively
      // keep the original key+payload until the user retries or explicitly abandons.
      if (createAttempt.current) {
        createAttempt.current = { ...createAttempt.current, state: "uncertain" }
        // The pre-dispatch record is already durable. Never overwrite a newer attempt.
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
    <Dialog open={open && canCreate} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <Plus className="size-4" />
        <span className="ml-1.5">Добавить наряд</span>
      </DialogTrigger>
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-[500px]">
        <form className="min-w-0 [overflow-wrap:anywhere]" onSubmit={handleSubmit}>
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

            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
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
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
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

            {canMaterials&&<>
            {/* Partner Selection */}
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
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
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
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

            </>}
            {canDates&&<>
            {/* Planned Dates */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
                <Label htmlFor="plannedStartDate">Плановая дата начала</Label>
                <Input
                  id="plannedStartDate"
                  type="date"
                  disabled={loading}
                  value={plannedStartDate}
                  onChange={(e) => setPlannedStartDate(e.target.value)}
                />
              </div>

              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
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

            </>}
            {/* Notes */}
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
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

          <DialogFooter className="sm:flex-wrap [&_button]:h-auto [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-2">
            {(storageBlocked || createAttempt.current?.state === "uncertain") && (
              <>
              {!storageBlocked && <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={restoreOriginalAttempt}
              >
                Восстановить исходный запрос
              </Button>}
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => {
                  if (!window.confirm("Предыдущий наряд мог быть создан. Перед новой отправкой проверьте список нарядов. Отказаться от восстановления попытки?")) return
                  if (submitting.current || !persist(null, true)) {
                    setError("Не удалось очистить сохранённую попытку. Обновите страницу.")
                    return
                  }
                  setStorageBlocked(false)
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
            <Button type="submit" disabled={loading || !canCreate || storageBlocked || !isFormValid}>
              {loading ? "Создание..." : "Создать"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
