"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { RefreshCwIcon } from "lucide-react"

import { counterpartiesApi, ApiClientError } from "@/lib/api/counterparties"
import type { CounterpartyData } from "@/lib/api/types"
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
import { Input } from "@/components/ui/input"
import { CounterpartyForm } from "@/components/procurement/counterparty-form"

type TypeFilter = "all" | "supplier"

export default function CounterpartyListPage() {
  const [counterparties, setCounterparties] = useState<CounterpartyData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all")
  const [searchQuery, setSearchQuery] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [createOpen, setCreateOpen] = useState(false)

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery)
    }, 300)
    return () => clearTimeout(timer)
  }, [searchQuery])

  const fetchCounterparties = useCallback(async (type: TypeFilter, search: string) => {
    setLoading(true)
    setError(null)
    try {
      const params: { type?: string; search?: string } = {}
      if (type !== "all") params.type = type
      if (search) params.search = search

      const response = await counterpartiesApi.getCounterparties(
        Object.keys(params).length > 0 ? params : undefined
      )
      setCounterparties(response.data)
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        setError("Не удалось загрузить контрагентов. Пожалуйста, попробуйте снова.")
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchCounterparties(typeFilter, debouncedSearch)
  }, [typeFilter, debouncedSearch, fetchCounterparties])

  const handleRetry = () => {
    fetchCounterparties(typeFilter, debouncedSearch)
  }

  const renderRating = (rating: number | null | undefined) => {
    if (rating == null) return "\—"
    return "\★ ".repeat(rating).trim()
  }

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className="text-xs font-semibold tracking-[.18em] text-primary">SIGNATURE · PROCUREMENT</p><h1 className="signature-heading mt-2 break-words text-3xl sm:text-4xl">Контрагенты</h1></div>
        <Button onClick={() => setCreateOpen(true)}>Создать</Button>
      </div>

      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-sm text-muted-foreground">Тип</label>
              <Select
                value={typeFilter}
                onValueChange={(value) => {
                  if (value) setTypeFilter(value as TypeFilter)
                }}
                items={{ all: "Все типы", supplier: "Поставщик" }}
              >
                <SelectTrigger className="w-40">
                  <SelectValue placeholder="Все типы" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">Все типы</SelectItem>
                    <SelectItem value="supplier">Поставщик</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <label className="text-sm text-muted-foreground">Поиск</label>
              <Input
                placeholder="Поиск по названию или ИНН..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="max-w-xs"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {loading && (
        <div className="flex items-center justify-center py-12">
          <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground">Загрузка контрагентов...</span>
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

      {!loading && !error && counterparties.length === 0 && (
        <Card>
          <CardContent className="pt-6">
            <p className="text-center text-muted-foreground py-8">
              Контрагенты не найдены
            </p>
          </CardContent>
        </Card>
      )}

      {!loading && !error && counterparties.length > 0 && (
        <div className="min-w-0 rounded-lg border bg-card overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Название</TableHead>
                <TableHead>ИНН</TableHead>
                <TableHead>Телефон</TableHead>
                <TableHead>Эл. почта</TableHead>
                <TableHead>Рейтинг</TableHead>
                <TableHead>Тип</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {counterparties.map((cp) => (
                <TableRow key={cp.id}>
                  <TableCell>
                    <Link
                      href={`/procurement/counterparties/${cp.id}`}
                      className="text-primary hover:underline font-medium"
                    >
                      {cp.name}
                    </Link>
                  </TableCell>
                  <TableCell>{cp.inn || "\—"}</TableCell>
                  <TableCell>{cp.phone || "\—"}</TableCell>
                  <TableCell>{cp.email || "\—"}</TableCell>
                  <TableCell>{renderRating(cp.rating)}</TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        cp.type === "supplier" ? "secondary" : "default"
                      }
                    >
                      {cp.type === "supplier" ? "Supplier" : "Customer"}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <CounterpartyForm
        open={createOpen}
        onOpenChange={setCreateOpen}
        onSuccess={() => {
          setCreateOpen(false)
          fetchCounterparties(typeFilter, debouncedSearch)
        }}
      />
    </div>
  )
}
