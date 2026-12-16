"use client"
export const dynamic = "force-dynamic"

import { useState, useEffect, useCallback } from "react"
import { useParams } from "next/navigation"
import Link from "next/link"
import { ArrowLeftIcon, RefreshCwIcon, CheckCircle2Icon, UnlinkIcon, BanknoteIcon } from "lucide-react"

import { invoicesApi, ApiClientError } from "@/lib/api/invoices"
import { bomApi } from "@/lib/api/bom"
import { ApprovalCreateDialog } from "@/components/procurement/approval-create-dialog"
import { useMe } from "@/components/layout/use-me"
import type {
  InvoiceData,
  InvoiceItemData,
  InvoiceStatus,
  BOMItemData,
} from "@/lib/api/types"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
 
const STATUS_LABELS: Record<InvoiceStatus, string> = {
  received: "Получен",
  verified: "Сверен",
  discrepancy: "Расхождение",
  approved: "Одобрен",
}

export default function InvoiceReconcilePage() {
  const { id } = useParams<{ id: string }>()
  const { me, isAdmin, isDirector } = useMe()
  const canRecord = isAdmin || isDirector || !!me?.roleCodes?.includes("accountant")

  const [invoice, setInvoice] = useState<InvoiceData | null>(null)
  const [items, setItems] = useState<InvoiceItemData[]>([])
  const [orderItems, setOrderItems] = useState<BOMItemData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reopenReason, setReopenReason] = useState("")
  const [reopening, setReopening] = useState(false)
  const [approvalOpen,setApprovalOpen]=useState(false)

  const fetchAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await invoicesApi.getInvoice(id)
      setInvoice(res.data)
      setItems(res.data.items ?? [])
      // Order = the project's BOM items
      try {
        const bomRes = await bomApi.getBOM(res.data.projectId)
        setOrderItems(bomRes.data.items ?? [])
      } catch {
        setOrderItems([])
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить счёт.")
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    fetchAll()
  }, [fetchAll])

  const refreshInvoice = async () => {
    const res = await invoicesApi.getInvoice(id)
    setInvoice(res.data)
    setItems(res.data.items ?? [])
  }

  const handleMatch = async (itemId: string, bomItemId: string) => {
    setBusy(true)
    setError(null)
    try {
      if (bomItemId === "__none__") {
        await invoicesApi.unmatchItem(itemId)
      } else {
        await invoicesApi.matchItem(itemId, bomItemId)
      }
      await refreshInvoice()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Сопоставление не удалось.")
    } finally {
      setBusy(false)
    }
  }

  const handleRecompute = async () => {
    setBusy(true)
    setError(null)
    try {
      await invoicesApi.recomputeStatus(id)
      await refreshInvoice()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось пересчитать статус.")
    } finally {
      setBusy(false)
    }
  }

  const handleApprove = async () => {
    setBusy(true)
    setError(null)
    try {
      await invoicesApi.approveInvoice(id)
      await refreshInvoice()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось одобрить.")
    } finally {
      setBusy(false)
    }
  }

  const handleReopen = async () => {
    if (!reopenReason.trim()) return
    setBusy(true)
    setError(null)
    try {
      await invoicesApi.reopenInvoice(id, reopenReason.trim())
      setReopening(false)
      setReopenReason("")
      await refreshInvoice()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось отозвать согласование.")
    } finally { setBusy(false) }
  }

  const handlePay = async () => {
    if (!invoice) return
    if (invoice.paidAt) {
      setError("Счёт уже оплачен.")
      return
    }
    if(invoice.paymentReadiness?.state!=="ready"){
      setError(invoice.paymentReadiness?.message||"Сначала проверьте согласование оплаты.")
      return
    }
    setBusy(true)
    setError(null)
    try {
      await invoicesApi.payInvoice(id, {
        description: `Оплата счёта ${invoice.invoiceNumber || invoice.number}`,
      })
      await refreshInvoice()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось оплатить.")
      // Re-read readiness after a concurrent change; backend remains authoritative.
      await refreshInvoice().catch(()=>undefined)
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6 flex items-center py-12">
        <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">Загрузка...</span>
      </div>
    )
  }

  if (error && !invoice) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-4">
        <BackLink />
        <p className="text-destructive">{error}</p>
        <Button variant="outline" onClick={fetchAll}>
          <RefreshCwIcon className="size-4" /> Повторить
        </Button>
      </div>
    )
  }

  if (!invoice) return null

  const status = invoice.status as InvoiceStatus
  const matchedCount = items.filter((i) => i.isMatch).length
  const canApprove = (isAdmin || isDirector) && (status === "verified" || status === "discrepancy")
  const matchedOrderIds = new Set(items.map((i) => i.bomItemId).filter(Boolean))

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <BackLink />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="signature-heading flex flex-wrap items-center gap-2 break-words text-2xl">
            {invoice.invoiceNumber || invoice.number}
            <Badge>{STATUS_LABELS[status] ?? status}</Badge>
          </h1>
          <p className="text-muted-foreground mt-1">
            Поставщик: {invoice.supplier?.name ?? invoice.supplierId}
            {invoice.project ? ` · Проект: ${invoice.project.name}` : ""}
          </p>
          {invoice.purchaseRequestId&&<Link href={"/procurement/purchase-requests/"+invoice.purchaseRequestId} className="text-sm text-primary hover:underline">Связанная заявка</Link>}
          <p className="font-medium">Итого: <span data-invoice-total>{Number(invoice.totalAmount).toLocaleString("ru-RU")}</span> ₽</p>
        </div>
        <div className="flex max-w-full flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={handleRecompute} disabled={busy || status === "approved" || !!invoice.paidAt}>
            <RefreshCwIcon className="size-4" /> Пересчитать статус
          </Button>
          <Button size="sm" onClick={handleApprove} disabled={busy || !canApprove}>
            <CheckCircle2Icon className="size-4" /> Одобрить
          </Button>
          <Button
            size="sm"
            variant="default"
            onClick={handlePay}
            disabled={busy || !canRecord || status !== "approved" || !!invoice.paidAt || invoice.paymentReadiness?.state!=="ready"}
          >
            <BanknoteIcon className="size-4" /> Оплатить
          </Button>
          {(isAdmin || isDirector) && status === "approved" && !invoice.paidAt && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setReopening(!reopening)}>Отозвать согласование</Button>
          )}
        </div>
      </div>

      {status==="approved"&&<div data-payment-readiness={invoice.paymentReadiness?.state??"unknown"} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">
        <p role="status">{invoice.paymentReadiness?.message??"Не удалось подтвердить готовность к оплате."}</p>
        <div className="flex flex-wrap items-center gap-2">
          {invoice.paymentReadiness?.state==="missing"&&<Button size="sm" variant="outline" onClick={()=>setApprovalOpen(true)} disabled={busy}>Запросить согласование оплаты</Button>}
          {!invoice.paidAt&&<Link href="/procurement/approvals" className="text-primary underline underline-offset-4">Согласования оплат</Link>}
          {!invoice.paidAt&&<Button variant="ghost" size="sm" onClick={fetchAll} disabled={busy}>Проверить согласование</Button>}
        </div>
      </div>}
      <ApprovalCreateDialog open={approvalOpen} onOpenChange={setApprovalOpen} fixedInvoice={invoice} onSuccess={()=>{void refreshInvoice().catch(()=>setError("Обновите состояние согласования."))}}/>
      {reopening && (
        <div className="flex flex-wrap gap-2 items-center">
          <Input className="max-w-md" aria-label="Причина отзыва" placeholder="Причина отзыва согласования" value={reopenReason} maxLength={1000} onChange={e => setReopenReason(e.target.value)} />
          <Button size="sm" disabled={busy || !reopenReason.trim()} onClick={handleReopen}>Подтвердить отзыв</Button>
          <Button size="sm" variant="outline" onClick={() => setReopening(false)} disabled={busy}>Отмена</Button>
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* Reconciliation / diff (PROC-24/26) */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Сверка позиций ({matchedCount}/{items.length} сопоставлено)
          </CardTitle>
        </CardHeader>
        <CardContent>
          {items.length === 0 ? (
            <p className="text-muted-foreground text-sm">Нет позиций в счёте</p>
          ) : (
            <div className="min-w-0 max-w-full overflow-x-auto rounded-md border">
              <Table aria-label="Позиции счёта">
                <TableHeader>
                  <TableRow>
                    <TableHead>Позиция счёта</TableHead>
                    <TableHead>Кол-во</TableHead>
                    <TableHead>Цена</TableHead>
                    <TableHead>Сумма</TableHead>
                    <TableHead>Сопоставлено с (заказ)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((it) => (
                    <TableRow key={it.id} data-invoice-item-id={it.id}>
                      <TableCell className="font-medium">{it.name}</TableCell>
                      <TableCell>{it.quantity}</TableCell>
                      <TableCell>{Number(it.price ?? 0).toLocaleString("ru-RU")}</TableCell>
                      <TableCell>{(Math.round(it.quantity*Number(it.price??0)*100)/100).toLocaleString("ru-RU")}</TableCell>
                      <TableCell>
                        {status === "approved" ? (
                          <span className="text-sm">
                            {it.bomItem?.name ?? "—"}
                            {it.isMatch && (
                              <CheckCircle2Icon className="inline size-4 ml-1 text-green-600" />
                            )}
                          </span>
                        ) : (
                          // Native select avoids a portaled, trigger-aligned popup
                          // overlapping its own hit target in the scrollable table.
                          // Keep the controlled value server-authoritative and
                          // prevent another match while the request is in flight.
                          <select
                            aria-label={"Сопоставление позиции "+it.name}
                            className="h-9 w-full min-w-[180px] rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                            value={it.bomItemId ?? "__none__"}
                            disabled={busy || !!invoice.paidAt}
                            onChange={event => {
                              const next=event.target.value
                              if(next !== (it.bomItemId ?? "__none__"))void handleMatch(it.id,next)
                            }}
                          >
                            <option value="__none__">— Не сопоставлено —</option>
                            {orderItems.map((oi) => (
                              <option key={oi.id} value={oi.id}>
                                {oi.name}
                                {matchedOrderIds.has(oi.id) && oi.id !== it.bomItemId
                                  ? " (уже сопоставлено)"
                                  : ""}
                              </option>
                            ))}
                          </select>
                        )}
                        {it.mismatchReason && (
                          <span className="block text-xs text-amber-600 mt-1">
                            <UnlinkIcon className="inline size-3" /> {it.mismatchReason}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Order (BOM) items — the other side of the diff */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Заказанные позиции (спецификация проекта)</CardTitle>
        </CardHeader>
        <CardContent>
          {orderItems.length === 0 ? (
            <p className="text-muted-foreground text-sm">Спецификация проекта не найдена или пуста</p>
          ) : (
            <div className="min-w-0 max-w-full overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Позиция</TableHead>
                    <TableHead>Кол-во</TableHead>
                    <TableHead>Сопоставлено</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orderItems.map((oi) => (
                    <TableRow key={oi.id}>
                      <TableCell className="font-medium">{oi.name}</TableCell>
                      <TableCell>{oi.quantity} {oi.unit}</TableCell>
                      <TableCell>
                        {matchedOrderIds.has(oi.id) ? (
                          <Badge variant="secondary">да</Badge>
                        ) : (
                          <Badge variant="outline">нет в счёте</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function BackLink() {
  return (
    <Link
      href="/procurement/invoices"
      className="inline-flex items-center text-sm text-muted-foreground hover:text-primary"
    >
      <ArrowLeftIcon className="size-4 mr-1" /> К списку счетов
    </Link>
  )
}
