"use client"
export const dynamic = "force-dynamic"

import { useState, useEffect, useCallback, use } from "react"
import Link from "next/link"
import { RefreshCwIcon, ArrowLeftIcon, StarIcon, Building2Icon, BanknoteIcon, FileTextIcon } from "lucide-react"

import { counterpartiesApi, ApiClientError } from "@/lib/api/counterparties"
import { purchaseRequestsApi } from "@/lib/api/purchase-requests"
import { invoicesApi } from "@/lib/api/invoices"
import { deliveriesApi } from "@/lib/api/deliveries"
import type { CounterpartyData } from "@/lib/api/types"
import { CounterpartyHistory } from "@/components/procurement/counterparty-history"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

export default function CounterpartyDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: counterpartyId } = use(params)
  const [counterparty, setCounterparty] = useState<CounterpartyData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState("details")
  const [purchaseRequests, setPurchaseRequests] = useState<any[]>([])
  const [invoices, setInvoices] = useState<any[]>([])
  const [deliveries, setDeliveries] = useState<any[]>([])
  const [loadingTab, setLoadingTab] = useState(false)

  const fetchCounterparty = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await counterpartiesApi.getCounterparty(counterpartyId)
      setCounterparty(response.data)
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.statusCode === 404) {
          setError("Counterparty not found")
        } else {
          setError(err.message)
        }
      } else {
        setError("Не удалось загрузить контрагента. Пожалуйста, попробуйте снова.")
      }
      console.error("Counterparty fetch error:", err)
    } finally {
      setLoading(false)
    }
  }, [counterpartyId])

  useEffect(() => {
    fetchCounterparty()
  }, [fetchCounterparty])

  useEffect(() => {
    if (activeTab === "purchase-requests" && purchaseRequests.length === 0) {
      setLoadingTab(true)
      purchaseRequestsApi.getPurchaseRequests({ supplierId: counterpartyId } as any)
        .then((res: any) => setPurchaseRequests(res.data ?? []))
        .catch(() => {})
        .finally(() => setLoadingTab(false))
    }
    if (activeTab === "invoices" && invoices.length === 0) {
      setLoadingTab(true)
      invoicesApi.getInvoices({ supplierId: counterpartyId } as any)
        .then((res: any) => setInvoices(res.data ?? []))
        .catch(() => {})
        .finally(() => setLoadingTab(false))
    }
    if (activeTab === "deliveries" && deliveries.length === 0) {
      setLoadingTab(true)
      deliveriesApi.getDeliveries({ supplierId: counterpartyId } as any)
        .then((res: any) => setDeliveries(res.data ?? []))
        .catch(() => {})
        .finally(() => setLoadingTab(false))
    }
  }, [activeTab, counterpartyId])

  const handleRetry = () => {
    fetchCounterparty()
  }

  if (loading) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
        <div className="flex items-center justify-center py-12">
          <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground">Загрузка контрагента...</span>
        </div>
      </div>
    )
  }

  if (error || !counterparty) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-col items-center gap-3 py-8">
              <p className="text-destructive">{error || "Контрагент не найден"}</p>
              <div className="flex gap-3">
                <Button variant="outline" onClick={handleRetry}>
                  <RefreshCwIcon className="size-4" />
                  <span className="ml-1.5">Повторить</span>
                </Button>
                <Link href="/procurement/counterparties">
                  <Button variant="outline">
                    <ArrowLeftIcon className="size-4" />
                    <span className="ml-1.5">Назад к контрагентам</span>
                  </Button>
                </Link>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  const hasBankDetails = counterparty.bankName || counterparty.bankAccount || counterparty.korAccount || counterparty.bik

  const detailsTabContent = (
    <div className="space-y-6">
      {/* Header card */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Building2Icon className="size-5 text-muted-foreground" />
                <CardTitle className="signature-heading break-words text-2xl">{counterparty.name}</CardTitle>
              </div>
              <div className="flex items-center gap-2">
                <Badge
                  variant={counterparty.type === "supplier" ? "secondary" : "default"}
                >
                  {counterparty.type === "supplier" ? "Поставщик" : "Заказчик"}
                </Badge>
                {counterparty.rating != null && (
                  <div className="flex items-center gap-1 text-sm">
                    <StarIcon className="size-4 fill-yellow-400 text-yellow-400" />
                    <span>{counterparty.rating}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-2">
            {counterparty.inn && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                <span className="text-muted-foreground">ИНН:</span>
                <span>{counterparty.inn}</span>
              </div>
            )}
            {counterparty.kpp && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                <span className="text-muted-foreground">КПП:</span>
                <span>{counterparty.kpp}</span>
              </div>
            )}
            {counterparty.email && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                <span className="text-muted-foreground">Эл. почта:</span>
                <span>{counterparty.email}</span>
              </div>
            )}
            {counterparty.phone && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                <span className="text-muted-foreground">Телефон:</span>
                <span>{counterparty.phone}</span>
              </div>
            )}
            {counterparty.contactPerson && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                <span className="text-muted-foreground">Контактное лицо:</span>
                <span>{counterparty.contactPerson}</span>
              </div>
            )}
            {counterparty.address && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                <span className="text-muted-foreground">Адрес:</span>
                <span>{counterparty.address}</span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Bank details card */}
      {hasBankDetails && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <BanknoteIcon className="size-5 text-muted-foreground" />
              <CardTitle>Банковские реквизиты</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 md:grid-cols-2">
              {counterparty.bankName && (
                <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                  <span className="text-muted-foreground">Наименование банка:</span>
                  <span>{counterparty.bankName}</span>
                </div>
              )}
              {counterparty.bankAccount && (
                <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                  <span className="text-muted-foreground">Счёт:</span>
                  <span>{counterparty.bankAccount}</span>
                </div>
              )}
              {counterparty.korAccount && (
                <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                  <span className="text-muted-foreground">Корр. счёт:</span>
                  <span>{counterparty.korAccount}</span>
                </div>
              )}
              {counterparty.bik && (
                <div className="flex min-w-0 flex-wrap items-center gap-2 break-words text-sm">
                  <span className="text-muted-foreground">БИК:</span>
                  <span>{counterparty.bik}</span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Notes section */}
      {counterparty.notes && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <FileTextIcon className="size-5 text-muted-foreground" />
              <CardTitle>Примечания</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">{counterparty.notes}</p>
          </CardContent>
        </Card>
      )}
    </div>
  )

  const purchaseRequestColumns = [
    { key: "id", header: "ID" },
    { key: "title", header: "Название" },
    { key: "status", header: "Статус" },
    { key: "amount", header: "Сумма" },
    { key: "createdAt", header: "Создано" },
  ]

  const invoiceColumns = [
    { key: "id", header: "ID" },
    { key: "number", header: "Номер" },
    { key: "status", header: "Статус" },
    { key: "amount", header: "Сумма" },
    { key: "dueDate", header: "Срок" },
  ]

  const deliveryColumns = [
    { key: "id", header: "ID" },
    { key: "deliveryType", header: "Тип" },
    { key: "status", header: "Статус" },
    { key: "carrier", header: "Перевозчик" },
    { key: "trackingNumber", header: "Трек" },
    { key: "cost", header: "Стоимость" },
  ]

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      {/* Back navigation */}
      <Link href="/procurement/counterparties" className="inline-flex items-center text-sm text-muted-foreground hover:text-primary">
        <ArrowLeftIcon className="size-4 mr-1" />
        Назад к контрагентам
      </Link>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">Детали</TabsTrigger>
          <TabsTrigger value="purchase-requests">Заявки на закупку</TabsTrigger>
          <TabsTrigger value="invoices">Счета</TabsTrigger>
          <TabsTrigger value="deliveries">Поставки</TabsTrigger>
        </TabsList>

        <TabsContent value="details">
          {detailsTabContent}
        </TabsContent>

        <TabsContent value="purchase-requests">
          <Card>
            <CardHeader>
              <CardTitle>Заявки на закупку</CardTitle>
            </CardHeader>
            <CardContent>
              <CounterpartyHistory
                data={purchaseRequests}
                columns={purchaseRequestColumns}
                emptyMessage={loadingTab ? "Загрузка..." : "Заявок на закупку пока нет"}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="invoices">
          <Card>
            <CardHeader>
              <CardTitle>Счета</CardTitle>
            </CardHeader>
            <CardContent>
              <CounterpartyHistory
                data={invoices}
                columns={invoiceColumns}
                emptyMessage={loadingTab ? "Загрузка..." : "Счетов пока нет"}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="deliveries">
          <Card>
            <CardHeader>
              <CardTitle>Поставки</CardTitle>
            </CardHeader>
            <CardContent>
              <CounterpartyHistory
                data={deliveries}
                columns={deliveryColumns}
                emptyMessage={loadingTab ? "Загрузка..." : "Поставок пока нет"}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
