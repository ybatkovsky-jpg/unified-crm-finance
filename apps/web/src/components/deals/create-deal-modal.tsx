"use client"

import { useState, useEffect, useLayoutEffect, useId, type KeyboardEvent } from "react"
import { Plus, X, User, Building2, MapPin, Trash2 } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { ContextHelp } from "@/components/learning/context-help"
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
import { dealsApi, ApiClientError } from "@/lib/api/deals"
import { getLeadSources } from "@/lib/api/lead-source"
import type { DealCreateInput, ContactData, LeadSourceData } from "@/lib/api/types"
import { ContactFormModal } from "@/components/contacts/contact-form-modal"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"

function getContactDisplayName(contact: ContactData): string {
  if (contact.type === "person") {
    const parts = [contact.firstName, contact.lastName].filter(Boolean)
    return parts.length > 0 ? parts.join(" ") : contact.id
  }
  return contact.companyName || contact.id
}

type ContactRole = "customer" | "designer" | "installer" | "other"

const ROLE_LABELS: Record<ContactRole, string> = {
  customer: "Заказчик",
  designer: "Дизайнер",
  installer: "Монтажник",
  other: "Другое",
}

interface SelectedContact {
  id: string
  name: string
  type?: "person" | "company"
  role: ContactRole
}

interface CreateDealModalProps {
  pipelineId: string
  firstStageId: string
  canAssignManager: boolean
  onCreate?: (deal: any) => void
}

export function CreateDealModal({
  pipelineId,
  firstStageId,
  canAssignManager,
  onCreate,
}: CreateDealModalProps) {
  const triggerId = useId()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [title, setTitle] = useState("")
  const [amount, setAmount] = useState("")
  const [currency, setCurrency] = useState("RUB")
  const [expectedCloseDate, setExpectedCloseDate] = useState("")
  const [description, setDescription] = useState("")
  const [objectAddress, setObjectAddress] = useState("")
  const [leadSources, setLeadSources] = useState<LeadSourceData[]>([])
  const [sourceId, setSourceId] = useState("")
  const [managerId, setManagerId] = useState("")

  // Multi-contact selection with roles
  const [selectedContacts, setSelectedContacts] = useState<SelectedContact[]>([])
  const [showContactPicker, setShowContactPicker] = useState(false)
  const [pickerRole, setPickerRole] = useState<ContactRole>("customer")
  const [createContactOpen, setCreateContactOpen] = useState(false)

  useEffect(() => {
    if (open) {
      getLeadSources()
        .then((res) => setLeadSources(res.data))
        .catch((err) => console.error("Failed to fetch lead sources:", err))
    }
  }, [open])

  // The dialog portal is outside the shell; native inert excludes the background
  // from both sequential and programmatic focus while the deal modal is open.
  useLayoutEffect(() => {
    if (!open) return
    const shell = document.querySelector<HTMLElement>("[data-app-shell]")
    if (!shell) return
    const wasInert = shell.inert
    shell.inert = true
    return () => {
      shell.inert = wasInert
      requestAnimationFrame(() => {
        const trigger = document.getElementById(triggerId)
        if (trigger?.isConnected && !trigger.closest("[inert]") &&
            (document.activeElement === document.body || !document.activeElement?.isConnected || document.activeElement?.closest('[data-slot="dialog-content"]'))) trigger.focus()
      })
    }
  }, [open, triggerId])

  function containTab(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab" || event.defaultPrevented) return
    const root = event.currentTarget
    if (!root.contains(event.target as Node)) return // nested portaled popup owns its keyboard
    const items = [...root.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex],[contenteditable="true"]')]
      .filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest('[inert],[hidden],[aria-hidden="true"]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible")
    const first = items[0], last = items[items.length - 1]
    const active = document.activeElement
    if (!first || !last) { event.preventDefault(); return }
    if (active === root || (event.shiftKey && active === first) || (!event.shiftKey && active === last)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    }
  }

  const handleAddContact = (
    contact: { id: string; name: string; type?: "person" | "company" },
    role: ContactRole
  ) => {
    const exists = selectedContacts.some(
      (sc) => sc.id === contact.id && sc.role === role
    )
    if (!exists) {
      setSelectedContacts([...selectedContacts, { ...contact, role }])
    }
    setShowContactPicker(false)
  }

  const handleRemoveContact = (index: number) => {
    setSelectedContacts(selectedContacts.filter((_, i) => i !== index))
  }

  const handleOpenChange = (isOpen: boolean) => {
    setOpen(isOpen)
    if (!isOpen) {
      setSelectedContacts([])
      setShowContactPicker(false)
      setSourceId("")
      setManagerId("")
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setLoading(true)

    try {
      const primaryContactId = selectedContacts.find((sc) => sc.role === "customer")?.id
        ?? selectedContacts[0]?.id

      const data: DealCreateInput = {
        title,
        pipelineId,
        stageId: firstStageId,
        contactId: primaryContactId || undefined,
        sourceId: sourceId || undefined,
        amount: amount ? parseFloat(amount) : 0,
        currency,
        expectedCloseDate: expectedCloseDate || undefined,
        description: description || undefined,
        objectAddress: objectAddress || undefined,
        managerId: managerId || undefined,
      } as DealCreateInput

      const response = await dealsApi.createDeal(data)

      // Add all contacts to the deal via the deal-contacts API
      if (selectedContacts.length > 0 && response.data?.id) {
        const dealId = response.data.id
        await Promise.all(
          selectedContacts.map((sc) =>
            fetch(`/api/deals/${dealId}/contacts`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ contactId: sc.id, role: sc.role }),
            }).catch((err) => console.error("Failed to add deal contact:", err))
          )
        )
      }

      onCreate?.(response.data)
      setOpen(false)

      setTitle("")
      setAmount("")
      setCurrency("RUB")
      setExpectedCloseDate("")
      setDescription("")
      setObjectAddress("")
      setSelectedContacts([])
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        setError("Не удалось создать сделку. Попробуйте снова.")
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <Dialog modal open={open} onOpenChange={handleOpenChange}>
        <DialogTrigger id={triggerId} render={<Button />}>
          <Plus className="size-4" />
          <span className="ml-1.5">Создать сделку</span>
        </DialogTrigger>
        <DialogContent onKeyDownCapture={containTab} className="sm:max-w-[520px] max-h-[90vh] overflow-y-auto">
          <form onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle>Новая сделка</DialogTitle>
              <div className="self-start"><ContextHelp contextPath="/deals" /></div>
              <DialogDescription>
                Создайте новую сделку в воронке продаж.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-4">
              {error && (
                <div className="text-sm text-destructive bg-destructive/10 p-2 rounded">
                  {error}
                </div>
              )}

              <div className="grid gap-2">
                <Label htmlFor="title">Название *</Label>
                <Input
                  id="title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Например: Кухня для ООО Ромашка"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="grid gap-2">
                  <Label htmlFor="amount">Сумма</Label>
                  <Input
                    id="amount"
                    type="number"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0"
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="currency">Валюта</Label>
                  <Select
                    value={currency}
                    onValueChange={(value) => setCurrency(value ?? "RUB")}
                    items={{ RUB: "Рубли", USD: "Доллары США", EUR: "Евро" }}
                  >
                    <SelectTrigger id="currency" aria-label="Валюта">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="RUB">Рубли</SelectItem>
                      <SelectItem value="USD">Доллары США</SelectItem>
                      <SelectItem value="EUR">Евро</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-2">
                <Label htmlFor="expectedCloseDate">Ожидаемая дата закрытия</Label>
                <Input
                  id="expectedCloseDate"
                  type="date"
                  value={expectedCloseDate}
                  onChange={(e) => setExpectedCloseDate(e.target.value)}
                />
              </div>

              {canAssignManager && (
                <div className="grid gap-2">
                  <Label htmlFor="managerId">Ответственный менеджер</Label>
                  <EntitySearchSelect
                    type="user"
                    id="managerId"
                    value={managerId || null}
                    onValueChange={(value) => setManagerId(value ?? "")}
                    placeholder="Оставить за собой"
                  />
                </div>
              )}

              <div className="grid gap-2">
                <Label htmlFor="objectAddress">
                  <span className="flex items-center gap-1.5">
                    <MapPin className="size-3.5" />
                    Адрес объекта
                  </span>
                </Label>
                <Input
                  id="objectAddress"
                  value={objectAddress}
                  onChange={(e) => setObjectAddress(e.target.value)}
                  placeholder="г. Москва, ул. Ленина, д. 1, кв. 1"
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="description">Описание</Label>
                <Textarea
                  id="description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Дополнительная информация о сделке..."
                  rows={2}
                />
              </div>

              {/* Multi-contact section */}
              <div className="grid gap-2">
                <Label>Контактные лица</Label>
                {selectedContacts.length > 0 && (
                  <div className="space-y-1.5">
                    {selectedContacts.map((sc, i) => (
                      <div key={`${sc.id}-${sc.role}`} className="flex items-center gap-2 p-2 border rounded-md">
                        {sc.type === "company" ? (
                          <Building2 className="size-4 text-muted-foreground shrink-0" />
                        ) : (
                          <User className="size-4 text-muted-foreground shrink-0" />
                        )}
                        <span className="text-sm flex-1 truncate">
                          {sc.name}
                        </span>
                        <Badge variant="secondary" className="text-[10px] shrink-0">
                          {ROLE_LABELS[sc.role]}
                        </Badge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6 shrink-0"
                          aria-label={`Убрать контакт ${sc.name}`}
                          onClick={() => handleRemoveContact(i)}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {showContactPicker ? (
                  <div className="border rounded-md space-y-2 p-2">
                    <Select
                      value={pickerRole}
                      onValueChange={(v) => setPickerRole((v as ContactRole) ?? "customer")}
                      items={ROLE_LABELS}
                    >
                      <SelectTrigger aria-label="Роль контакта" className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(ROLE_LABELS) as ContactRole[]).map((r) => (
                          <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <EntitySearchSelect
                      type="contact"
                      value={null}
                      onValueChange={(value, option) => {
                        if (value && option) {
                          handleAddContact({ id: value, name: option.label }, pickerRole)
                        }
                      }}
                      placeholder="Поиск контакта..."
                    />
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        onClick={() => setCreateContactOpen(true)}
                      >
                        <Plus className="size-3" />
                        <span className="ml-1">Создать контакт</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="flex-1"
                        onClick={() => setShowContactPicker(false)}
                      >
                        Отмена
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowContactPicker(true)}
                  >
                    <Plus className="size-3.5" />
                    <span className="ml-1">Добавить контакт</span>
                  </Button>
                )}
              </div>

              <div className="grid gap-2">
                <Label htmlFor="source">Источник</Label>
                <Select
                  value={sourceId}
                  onValueChange={(value) => setSourceId(value ?? "")}
                  items={Object.fromEntries(leadSources.map((ls) => [ls.id, ls.name]))}
                >
                  <SelectTrigger id="source" aria-label="Источник">
                    <SelectValue placeholder="Выберите источник..." />
                  </SelectTrigger>
                  <SelectContent>
                    {leadSources.map((ls) => (
                      <SelectItem key={ls.id} value={ls.id}>
                        {ls.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
                disabled={loading}
              >
                Отмена
              </Button>
              <Button type="submit" disabled={loading || !title.trim()}>
                {loading ? "Создание..." : "Создать"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Inline contact creation */}
      <ContactFormModal
        open={createContactOpen}
        onOpenChange={setCreateContactOpen}
        onSuccess={(created) => {
          if (created) {
            handleAddContact(
              {
                id: created.id,
                name: getContactDisplayName(created),
                type:
                  created.type === "person" || created.type === "company"
                    ? created.type
                    : undefined,
              },
              pickerRole
            )
          }
        }}
      />
    </>
  )
}
