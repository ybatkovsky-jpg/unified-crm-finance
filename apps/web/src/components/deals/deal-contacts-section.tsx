"use client"

/**
 * DealContactsSection — блок на странице сделки.
 *
 * Две зоны:
 * 1. ЗАКАЗЧИК (один) — физлицо или организация.
 *    - Хранится в Deal.contactId (FK на Contact).
 *    - При выборе организации её сотрудники автоматически становятся
 *      контактными лицами сделки (через DealContact).
 *    - Реквизиты заказчика тянутся в договор.
 *
 * 2. КОНТАКТНЫЕ ЛИЦА (много) — любые люди, связанные со сделкой.
 *    - Произвольная роль (свободный текст: "дизайнер", "замерщик" и т.д.).
 *    - Хранится в DealContact { dealId, contactId, role }.
 */
import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import {
  Plus, X, User, Building2, RefreshCw, UserPlus, Trash2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { contactsApi } from "@/lib/api/contacts"
import { dealsApi } from "@/lib/api/deals"
import { AddContactDialog } from "@/components/deals/add-contact-dialog"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"

// ── Types ──

interface DealContactItem {
  id: string
  role: string
  Contact: {
    id: string
    type: string
    firstName: string | null
    lastName: string | null
    companyName: string | null
    inn: string | null
    phone: string | null
    email: string | null
    companyId: string | null
  }
}

function displayName(c: DealContactItem["Contact"]): string {
  if (c.type === "person") {
    const parts = [c.firstName, c.lastName].filter(Boolean)
    return parts.length > 0 ? parts.join(" ") : c.id
  }
  return c.companyName || c.id
}

// ── Component ──

export function DealContactsSection({
  dealId,
  contactId,
  onCustomerChange,
}: {
  dealId: string
  /** ID текущего заказчика (Deal.contactId). */
  contactId: string | null
  /** Колбэк при смене/удалении заказчика — чтобы страница перезагрузила сделку. */
  onCustomerChange?: () => void
}) {
  const [customer, setCustomer] = useState<DealContactItem["Contact"] | null>(null)
  const [contacts, setContacts] = useState<DealContactItem[]>([])
  const [loading, setLoading] = useState(true)

  // Customer picker
  const [showCustomerPicker, setShowCustomerPicker] = useState(false)

  // Contact picker
  const [showContactPicker, setShowContactPicker] = useState(false)
  const [newRole, setNewRole] = useState("")
  const [adding, setAdding] = useState(false)

  // Create dialog (новый заказчик / новое контактное лицо)
  const [createOpen, setCreateOpen] = useState(false)
  const [customerCreateOpen, setCustomerCreateOpen] = useState(false)

  // ── Fetch deal contacts (excluding customer) ──
  const fetchContacts = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/deals/${dealId}/contacts`)
      if (res.ok) {
        const json = await res.json()
        setContacts(json.data)
      }
    } catch (err) {
      console.error("Failed to fetch deal contacts:", err)
    } finally {
      setLoading(false)
    }
  }, [dealId])

  // ── Fetch customer info ──
  const fetchCustomer = useCallback(async () => {
    if (!contactId) {
      setCustomer(null)
      return
    }
    try {
      const res = await fetch(`/api/contacts/${contactId}`)
      if (!res.ok) {
        // 404 = контакт удалён/не найден — тихо показываем «нет клиента»
        setCustomer(null)
        return
      }
      const json = await res.json()
      const c = json.data
      setCustomer({
        id: c.id,
        type: c.type,
        firstName: c.firstName ?? null,
        lastName: c.lastName ?? null,
        companyName: c.companyName ?? null,
        inn: c.inn ?? null,
        phone: c.phone ?? null,
        email: c.email ?? null,
        companyId: c.companyId ?? null,
      })
    } catch {
      setCustomer(null)
    }
  }, [contactId])

  useEffect(() => {
    fetchCustomer()
  }, [fetchCustomer])

  useEffect(() => {
    fetchContacts()
  }, [fetchContacts])

  // ── Set customer ( Deal.contactId ) ──
  const handleSetCustomer = async (contactIdToSet: string) => {
    setAdding(true)
    try {
      await dealsApi.updateDeal(dealId, { contactId: contactIdToSet } as never)

      // Если выбрали организацию — подтянуть её сотрудников как контакты сделки.
      try {
        const res = await fetch(`/api/contacts/${contactIdToSet}`)
        const json = await res.json()
        if (res.ok && json.data?.type === "company") {
          await autoImportEmployees(contactIdToSet)
        }
      } catch {
        // не критично — сотрудники не подтянутся
      }

      await fetchCustomer()
      await fetchContacts()
      setShowCustomerPicker(false)
      onCustomerChange?.()
    } catch (err) {
      console.error("Failed to set customer:", err)
    } finally {
      setAdding(false)
    }
  }

  // ── Auto-import employees of a company as deal contacts ──
  const autoImportEmployees = async (companyId: string) => {
    try {
      // Серверный фильтр: все физлица, прикреплённые к выбранной организации.
      const res = await contactsApi.getContacts({ type: "person", companyId })
      const employees = res.data
      // Привязываем каждого сотрудника к сделке с дефолтной ролью
      await Promise.all(
        employees.map((emp) =>
          fetch(`/api/deals/${dealId}/contacts`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contactId: emp.id, role: "Сотрудник" }),
          }).catch(() => {}),
        ),
      )
    } catch (err) {
      console.error("Failed to auto-import employees:", err)
    }
  }

  // ── Clear customer ──
  const handleClearCustomer = async () => {
    setAdding(true)
    try {
      await dealsApi.updateDeal(dealId, { contactId: null } as never)
      await fetchCustomer()
      onCustomerChange?.()
    } catch (err) {
      console.error("Failed to clear customer:", err)
    } finally {
      setAdding(false)
    }
  }

  // ── Add contact person ──
  const handleAddContact = async (contactIdToAdd: string, role: string) => {
    setAdding(true)
    try {
      await fetch(`/api/deals/${dealId}/contacts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactId: contactIdToAdd, role: role.trim() || "Контакт" }),
      })
      await fetchContacts()
      setShowContactPicker(false)
      setNewRole("")
    } catch (err) {
      console.error("Failed to add contact:", err)
    } finally {
      setAdding(false)
    }
  }

  // ── Remove contact person ──
  const handleRemoveContact = async (contactIdToRemove: string, role: string) => {
    try {
      await fetch(
        `/api/deals/${dealId}/contacts?contactId=${contactIdToRemove}&role=${encodeURIComponent(role)}`,
        { method: "DELETE" },
      )
      await fetchContacts()
    } catch (err) {
      console.error("Failed to remove contact:", err)
    }
  }

  // ── Контактные лица сделки — только физлица (юрлицо контактным лицом быть не может) ──
  const personContacts = contacts.filter((item) => item.Contact.type === "person")

  return (
    <>
      {/* ═══ ЗАКАЗЧИК ═══ */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm">Заказчик</CardTitle>
            {loading && <RefreshCw className="size-3.5 animate-spin text-muted-foreground" />}
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {customer ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 p-2 border rounded-md bg-muted/30">
                {customer.type === "person" ? (
                  <User className="size-4 text-muted-foreground shrink-0" />
                ) : (
                  <Building2 className="size-4 text-muted-foreground shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                  <Link
                    href={`/crm/contacts/${customer.id}`}
                    className="text-sm font-medium hover:underline truncate block"
                  >
                    {displayName(customer)}
                  </Link>
                  {customer.inn && (
                    <span className="text-xs text-muted-foreground">ИНН: {customer.inn}</span>
                  )}
                  {customer.phone && (
                    <span className="text-xs text-muted-foreground"> · {customer.phone}</span>
                  )}
                </div>
                <Badge variant="default" className="text-[10px] shrink-0">
                  {customer.type === "person" ? "Физлицо" : "Юрлицо"}
                </Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0 text-destructive hover:text-destructive"
                  aria-label="Убрать заказчика"
                  onClick={handleClearCustomer}
                  disabled={adding}
                >
                  <X className="size-3" />
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Реквизиты заказчика подтягиваются в договор
              </p>
            </div>
          ) : showCustomerPicker ? (
            <div className="border rounded-md space-y-2 p-2">
              <EntitySearchSelect
                type="contact"
                value={null}
                onValueChange={(value) => {
                  if (value) handleSetCustomer(value)
                }}
                placeholder="Поиск физлица или организации..."
                disabled={adding}
                emptyState={
                  <button
                    type="button"
                    onClick={() => setCustomerCreateOpen(true)}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-primary hover:bg-accent"
                  >
                    <UserPlus className="size-3.5" />
                    Ничего не найдено — создать заказчика
                  </button>
                }
              />
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => setCustomerCreateOpen(true)}
                >
                  <UserPlus className="size-3.5" />
                  <span className="ml-1">Создать заказчика</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="flex-1"
                  onClick={() => setShowCustomerPicker(false)}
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
              className="w-full"
              onClick={() => {
                setShowCustomerPicker(true)
              }}
            >
              <Plus className="size-3.5" />
              <span className="ml-1">Выбрать заказчика</span>
            </Button>
          )}
        </CardContent>
      </Card>

      {/* ═══ КОНТАКТНЫЕ ЛИЦА ═══ */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm">Контактные лица</CardTitle>
            {personContacts.length > 0 && (
              <Badge variant="secondary" className="text-[10px]">{personContacts.length}</Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {personContacts.length === 0 && !showContactPicker && (
            <p className="text-sm text-muted-foreground text-center py-2">
              Нет контактных лиц
            </p>
          )}

          {personContacts.map((item) => (
            <div key={item.id} className="flex items-center gap-2 p-2 border rounded-md">
              <User className="size-4 text-muted-foreground shrink-0" />
              <div className="flex-1 min-w-0">
                <Link
                  href={`/crm/contacts/${item.Contact.id}`}
                  className="text-sm font-medium hover:underline truncate block"
                >
                  {displayName(item.Contact)}
                </Link>
                {item.Contact.phone && (
                  <span className="text-xs text-muted-foreground">{item.Contact.phone}</span>
                )}
              </div>
              <Badge variant="secondary" className="text-[10px] shrink-0">
                {item.role}
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                aria-label={`Убрать контакт ${displayName(item.Contact)}`}
                onClick={() => handleRemoveContact(item.Contact.id, item.role)}
              >
                <X className="size-3" />
              </Button>
            </div>
          ))}

          {showContactPicker ? (
            <div className="border rounded-md space-y-2 p-2">
              {/* Роль — свободный ввод */}
              <Input
                placeholder="Роль (дизайнер, замерщик, монтажник...)"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value)}
                className="h-8 text-xs"
              />
              <EntitySearchSelect
                type="contact"
                contactType="person"
                value={null}
                onValueChange={(value) => {
                  if (value) handleAddContact(value, newRole)
                }}
                placeholder="Поиск физлица..."
                disabled={adding}
                emptyState={
                  <button
                    type="button"
                    onClick={() => setCreateOpen(true)}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-primary hover:bg-accent"
                  >
                    <UserPlus className="size-3.5" />
                    Ничего не найдено — создать физлицо
                  </button>
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={() => setShowContactPicker(false)}
              >
                Отмена
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => {
                  setShowContactPicker(true)
                }}
              >
                <Plus className="size-3.5" />
                <span className="ml-1">Выбрать существующий</span>
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                className="w-full"
                onClick={() => setCreateOpen(true)}
              >
                <UserPlus className="size-3.5" />
                <span className="ml-1">Создать новый контакт</span>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Диалог создания нового контактного лица — только физлицо */}
      <AddContactDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        dealId={dealId}
        hasCustomer={!!customer}
        allowCompany={false}
        defaultRole="Контакт"
        onAdded={() => {
          fetchContacts()
          fetchCustomer()
          onCustomerChange?.()
        }}
      />

      {/* Диалог создания нового заказчика — физлицо или организация */}
      <AddContactDialog
        open={customerCreateOpen}
        onOpenChange={setCustomerCreateOpen}
        dealId={dealId}
        hasCustomer={!!customer}
        defaultRole="Заказчик"
        onAdded={() => {
          fetchContacts()
          fetchCustomer()
          setShowCustomerPicker(false)
          onCustomerChange?.()
        }}
      />
    </>
  )
}
