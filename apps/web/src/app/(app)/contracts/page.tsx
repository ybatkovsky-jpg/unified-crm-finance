"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { RefreshCwIcon, Trash2 } from "lucide-react"

import { contractsApi, ApiClientError } from "@/lib/api/contracts"
import type { ContractData } from "@/lib/api/types"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { useMe } from "@/components/layout/use-me"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"

type StatusFilter = "all" | "draft" | "active" | "expired" | "terminated"

function formatCurrency(amount: number, currency: string = "RUB"): string {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: currency,
  }).format(amount)
}

function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "\—"
  const d = typeof date === "string" ? new Date(date) : date
  return d.toLocaleDateString("ru-RU")
}

function getStatusVariant(status: string): "default" | "secondary" | "outline" | "destructive" {
  switch (status) {
    case "active":
      return "default"
    case "draft":
      return "outline"
    case "expired":
      return "destructive"
    case "terminated":
      return "destructive"
    default:
      return "outline"
  }
}

function getContactName(contract: ContractData): string {
  if (!contract.contact) return "\—"
  if (contract.contact.type === "company") {
    return contract.contact.companyName || "\—"
  }
  return [contract.contact.lastName, contract.contact.firstName]
    .filter(Boolean)
    .join(" ") || "\—"
}

export default function ContractsPage() {
  const [contracts, setContracts] = useState<ContractData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [contactFilter, setContactFilter] = useState<string>("")
  const { isAdmin } = useMe()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [deleting, setDeleting] = useState(false)

  const fetchContracts = useCallback(async (status: StatusFilter, contactId: string) => {
    setLoading(true)
    setError(null)
    try {
      const params: Record<string, string> = {}
      if (status !== "all") params.status = status
      if (contactId) params.contactId = contactId

      const response = await contractsApi.getContracts(
        Object.keys(params).length > 0 ? params : undefined
      )

      setContracts(response.data)
    } catch (err) {
      if (err instanceof ApiClientError) {
        console.error("[Contracts] API error:", err.message)
        setError(err.message)
      } else {
        console.error("[Contracts] Unexpected error:", err)
        setError("Не удалось загрузить договорs. Попробуйте снова.")
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchContracts(statusFilter, contactFilter)
  }, [statusFilter, contactFilter, fetchContracts])

  const handleRetry = () => {
    fetchContracts(statusFilter, contactFilter)
  }

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = () => {
    setSelected((prev) =>
      prev.size === contracts.length ? new Set() : new Set(contracts.map((c) => c.id))
    )
  }

  const handleDeleteContract = async (id: string) => {
    if (!confirm("Удалить договор?")) return
    setDeleting(true)
    try {
      await contractsApi.deleteContract(id)
      setSelected((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      await fetchContracts(statusFilter, contactFilter)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось удалить договор.")
    } finally {
      setDeleting(false)
    }
  }

  const handleBulkDelete = async () => {
    const ids = Array.from(selected)
    if (ids.length === 0) return
    if (!confirm(`Удалить выбранные договоры (${ids.length})?`)) return
    setDeleting(true)
    try {
      for (const id of ids) {
        await contractsApi.deleteContract(id)
      }
      setSelected(new Set())
      await fetchContracts(statusFilter, contactFilter)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось удалить все договоры.")
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="min-w-0"><p className="text-xs font-semibold tracking-[.18em] text-primary">ДОГОВОРЫ</p><h1 className="signature-heading mt-2 break-words text-3xl sm:text-4xl">Контракты</h1></div>

      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-sm text-muted-foreground">Статус</label>
              <Select
                value={statusFilter}
                onValueChange={(value) => {
                  if (value) setStatusFilter(value as StatusFilter)
                }}
                items={{ all: "Все статусы", draft: "Черновик", active: "Действует", expired: "Истёк", terminated: "Расторгнут" }}
              >
                <SelectTrigger className="w-40">
                  <SelectValue placeholder="Все статусы" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">Все статусы</SelectItem>
                    <SelectItem value="draft">Черновик</SelectItem>
                    <SelectItem value="active">Действует</SelectItem>
                    <SelectItem value="expired">Истёк</SelectItem>
                    <SelectItem value="terminated">Расторгнут</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-sm text-muted-foreground">Контрагент</label>
              <EntitySearchSelect
                type="contact"
                value={contactFilter || null}
                onValueChange={(value) => setContactFilter(value ?? "")}
                placeholder="Все контрагенты"
                className="w-full sm:w-64"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {loading && (
        <div className="flex items-center justify-center py-12">
          <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground">Загрузка договоров...</span>
        </div>
      )}

      {error && (
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-col items-center gap-3 py-8">
              <p className="text-destructive">{error}</p>
              <Button variant="outline" onClick={handleRetry}>
                <RefreshCwIcon className="size-4" />
                <span className="ml-1.5">Повторить</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {!loading && !error && contracts.length === 0 && (
        <Card>
          <CardContent className="pt-6">
            <p className="text-center text-muted-foreground py-8">
              Нет договоров found
            </p>
          </CardContent>
        </Card>
      )}

      {!loading && !error && contracts.length > 0 && (
        <div className="min-w-0 rounded-lg border bg-card overflow-hidden">
          {isAdmin && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b bg-muted/40">
              <span className="text-sm text-muted-foreground">
                {selected.size > 0 ? `Выбрано: ${selected.size}` : "Выберите договоры"}
              </span>
              <Button
                variant="destructive"
                size="sm"
                disabled={selected.size === 0 || deleting}
                onClick={handleBulkDelete}
              >
                <Trash2 className="size-4" />
                <span className="ml-1.5">{deleting ? "Удаление..." : "Удалить выбранные"}</span>
              </Button>
            </div>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                {isAdmin && (
                  <TableHead className="w-10">
                    <input
                      type="checkbox"
                      checked={contracts.length > 0 && selected.size === contracts.length}
                      onChange={toggleSelectAll}
                    />
                  </TableHead>
                )}
                <TableHead>Номер</TableHead>
                <TableHead>Название</TableHead>
                <TableHead>Контрагент</TableHead>
                <TableHead>Сумма</TableHead>
                <TableHead>Дата начала</TableHead>
                <TableHead>Дата окончания</TableHead>
                <TableHead>Статус</TableHead>
                {isAdmin && <TableHead className="w-10"></TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {contracts.map((contract) => (
                <TableRow key={contract.id}>
                  {isAdmin && (
                    <TableCell>
                      <input
                        type="checkbox"
                        checked={selected.has(contract.id)}
                        onChange={() => toggleSelect(contract.id)}
                      />
                    </TableCell>
                  )}
                  <TableCell className="font-mono text-xs">
                    <Link
                      href={`/contracts/${contract.id}`}
                      className="text-primary hover:underline"
                    >
                      {contract.number}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`/contracts/${contract.id}`}
                      className="text-primary hover:underline font-medium"
                    >
                      {contract.title}
                    </Link>
                  </TableCell>
                  <TableCell>{getContactName(contract)}</TableCell>
                  <TableCell>{formatCurrency(Number(contract.amount), contract.currency)}</TableCell>
                  <TableCell>{formatDate(contract.startDate)}</TableCell>
                  <TableCell>{formatDate(contract.endDate)}</TableCell>
                  <TableCell>
                    <Badge variant={getStatusVariant(contract.status)}>
                      {({ draft: "Черновик", active: "Активный", signed: "Подписан", expired: "Истёк", cancelled: "Отменён", terminated: "Расторгнут" } as Record<string,string>)[contract.status] ?? "Не определён"}
                    </Badge>
                  </TableCell>
                  {isAdmin && (
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleDeleteContract(contract.id)}
                        disabled={deleting}
                        title="Удалить договор"
                      >
                        <Trash2 className="size-4 text-destructive" />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
