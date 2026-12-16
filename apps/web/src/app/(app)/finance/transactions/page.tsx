"use client"

import { formatTransactionDescription } from "@/lib/format"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { RefreshCwIcon, PencilIcon, Trash2Icon, ChevronRightIcon } from "lucide-react"

import { transactionsApi, ApiClientError } from "@/lib/api/transactions"
import type { TransactionData, TransactionListParams } from "@/lib/api/types"
import { TransactionForm } from "@/components/finance/transaction-form"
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

type TypeFilter = "all" | "income" | "expense"
type StatusFilter = "all" | "confirmed" | "pending"

function formatDate(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date
  return d.toLocaleDateString("ru-RU")
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
  }).format(amount)
}

export default function TransactionListPage() {
  const {me,isAdmin,isDirector}=useMe()
  const canWrite=isAdmin||isDirector||!!me?.roleCodes?.includes('accountant')
  const [transactions, setTransactions] = useState<TransactionData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [createOpen, setCreateOpen] = useState(false)
  const [editingTx, setEditingTx] = useState<TransactionData | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const fetchTransactions = useCallback(async (type: TypeFilter, status: StatusFilter) => {
    setLoading(true)
    setError(null)
    try {
      const params: TransactionListParams = {}
      if (type !== "all") params.type = type
      if (status !== "all") params.status = status

      const response = await transactionsApi.getTransactions(
        Object.keys(params).length > 0 ? params : undefined
      )
      setTransactions(response.data)
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        setError("Не удалось загрузить транзакции.")
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchTransactions(typeFilter, statusFilter)
  }, [typeFilter, statusFilter, fetchTransactions])

  const handleDelete = async (tx: TransactionData) => {
    const correctionReason=window.prompt('Укажите причину удаления транзакции:')?.trim()
    if(!correctionReason)return
    setDeletingId(tx.id)
    try {
      await transactionsApi.deleteTransaction(tx.id,correctionReason)
      fetchTransactions(typeFilter, statusFilter)
    } catch (err) {
      if (err instanceof ApiClientError) setError(err.message)
      else setError("Не удалось удалить транзакцию.")
    } finally {
      setDeletingId(null)
    }
  }

  const renderTypeBadge = (type: string) => (
    <Badge variant={type === "income" ? "default" : "secondary"}>
      {type === "income" ? "Доход" : "Расход"}
    </Badge>
  )

  const renderStatusBadge = (status: string) => (
    <Badge variant={status === "confirmed" ? "default" : "outline"}>
      {status === "confirmed" ? "Подтверждён" : "Ожидает"}
    </Badge>
  )

  const incomeTotal = transactions
    .filter((t) => t.type === "income")
    .reduce((s, t) => s + Number(t.amount), 0)
  const expenseTotal = transactions
    .filter((t) => t.type === "expense")
    .reduce((s, t) => s + Number(t.amount), 0)

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className="text-xs font-semibold tracking-[.18em] text-primary">ФИНАНСЫ</p><h1 className="signature-heading mt-2 break-words text-3xl sm:text-4xl">Транзакции</h1></div>
        {canWrite && <Button onClick={() => setCreateOpen(true)}>Создать</Button>}
      </div>

      {/* Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <Card>
          <CardContent className="pt-6 text-center">
            <div className="signature-number break-words text-2xl font-semibold text-success">{formatCurrency(incomeTotal)}</div>
            <div className="text-sm text-muted-foreground">Доходы</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <div className="signature-number break-words text-2xl font-semibold text-destructive">{formatCurrency(expenseTotal)}</div>
            <div className="text-sm text-muted-foreground">Расходы</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <div className={`signature-number break-words text-2xl font-semibold ${incomeTotal - expenseTotal >= 0 ? "text-success" : "text-destructive"}`}>
              {formatCurrency(incomeTotal - expenseTotal)}
            </div>
            <div className="text-sm text-muted-foreground">Баланс</div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="transaction-filter-type" className="text-sm text-muted-foreground">Тип</label>
              <Select value={typeFilter} onValueChange={(v) => { if (v) setTypeFilter(v as TypeFilter) }} items={{ all: "Все типы", income: "Доход", expense: "Расход" }}>
                <SelectTrigger id="transaction-filter-type" aria-label="Тип транзакции" className="w-40">
                  <SelectValue placeholder="Все типы" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">Все типы</SelectItem>
                    <SelectItem value="income">Доход</SelectItem>
                    <SelectItem value="expense">Расход</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="transaction-filter-status" className="text-sm text-muted-foreground">Статус</label>
              <Select value={statusFilter} onValueChange={(v) => { if (v) setStatusFilter(v as StatusFilter) }} items={{ all: "Все статусы", confirmed: "Подтверждён", pending: "Ожидает" }}>
                <SelectTrigger id="transaction-filter-status" aria-label="Статус транзакции" className="w-40">
                  <SelectValue placeholder="Все статусы" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">Все статусы</SelectItem>
                    <SelectItem value="confirmed">Подтверждён</SelectItem>
                    <SelectItem value="pending">Ожидает</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Content */}
      {loading && (
        <div className="flex items-center justify-center py-12">
          <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground">Загрузка транзакций...</span>
        </div>
      )}

      {error && (
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-col items-center gap-3 py-8">
              <p className="text-destructive">{error}</p>
              <Button variant="outline" onClick={() => fetchTransactions(typeFilter, statusFilter)}>
                <RefreshCwIcon className="size-4" />
                <span className="ml-1.5">Повторить</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {!loading && !error && transactions.length === 0 && (
        <Card>
          <CardContent className="pt-6">
            <p className="text-center text-muted-foreground py-8">Транзакции не найдены</p>
          </CardContent>
        </Card>
      )}

      {!loading && !error && transactions.length > 0 && (
        <div className="min-w-0 rounded-lg border bg-card overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Дата</TableHead>
                <TableHead>Описание</TableHead>
                <TableHead>Категория</TableHead>
                <TableHead>Тип</TableHead>
                <TableHead className="text-right">Сумма</TableHead>
                <TableHead>Статус</TableHead>
                <TableHead className="w-[100px]">Действия</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {transactions.map((tx) => (
                <TableRow key={tx.id}>
                  <TableCell>
                    <Link
                      href={`/finance/transactions/${tx.id}`}
                      className="text-primary hover:underline"
                    >
                      {formatDate(tx.date)}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-[200px] truncate text-muted-foreground">
                    {formatTransactionDescription(tx.description) || "—"}
                  </TableCell>
                  <TableCell>{tx.Category?.name ?? tx.categoryId}</TableCell>
                  <TableCell>{renderTypeBadge(tx.type)}</TableCell>
                  <TableCell className="signature-number text-right font-medium">
                    {formatCurrency(Number(tx.amount))}
                  </TableCell>
                  <TableCell>{renderStatusBadge(tx.status)}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      {canWrite && (isAdmin||tx.createdBy===me?.id) && tx.source==='manual' && !tx.invoiceId && !tx.paymentType && !tx.externalId && (
                      <>
                      <Button variant="ghost" size="icon" className="size-8" onClick={() => setEditingTx(tx)} title="Изменить">
                        <PencilIcon className="size-4" />
                      </Button>
                      <Button
                        variant="ghost" size="icon" className="size-8 text-destructive hover:text-destructive"
                        onClick={() => handleDelete(tx)} disabled={deletingId === tx.id} title="Удалить"
                      >
                        <Trash2Icon className="size-4" />
                      </Button>
                      </>
                      )}
                      <Link href={`/finance/transactions/${tx.id}`}>
                        <Button variant="ghost" size="icon" className="size-8" title="Просмотр">
                          <ChevronRightIcon className="size-4" />
                        </Button>
                      </Link>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <TransactionForm open={createOpen} onOpenChange={setCreateOpen} onSuccess={() => { setCreateOpen(false); fetchTransactions(typeFilter, statusFilter) }} />
      <TransactionForm open={!!editingTx} onOpenChange={(open) => { if (!open) setEditingTx(null) }} onSuccess={() => { setEditingTx(null); fetchTransactions(typeFilter, statusFilter) }} transaction={editingTx} />
    </div>
  )
}
