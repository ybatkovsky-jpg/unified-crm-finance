"use client"

import { useState, useEffect, useCallback } from "react"
import { RefreshCwIcon, PackageIcon, TruckIcon, FileTextIcon, ShoppingCartIcon } from "lucide-react"

import { parseJson, ApiClientError } from "@/lib/api/shared"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

interface SupplierData { supplierId: string; supplierName: string; invoiceCount: number; totalAmount: number }
interface MonthlyTrend { month: string; amount: number }
interface ProcurementData {
  summary: {
    purchaseRequestCount: number; invoiceCount: number; deliveryCount: number
    totalProcurementSpend: number; warehouseItemCount: number; stockQuantity: number
  }
  topSuppliers: SupplierData[]
  monthlyTrend: MonthlyTrend[]
}

function f(a: number): string {
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(a)
}

const PERIODS = [{ v: "3m", l: "3 мес." }, { v: "6m", l: "6 мес." }, { v: "12m", l: "12 мес." }, { v: "all", l: "Всё время" }]

export default function ProcurementMetricsPage() {
  const [data, setData] = useState<ProcurementData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [period, setPeriod] = useState("all")

  const fetchData = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/analytics/procurement-metrics?period=${period}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setData((await parseJson<{ data: ProcurementData }>(res)).data)
    } catch (err) { setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить.") }
    finally { setLoading(false) }
  }, [period])

  useEffect(() => { fetchData() }, [fetchData])

  if (loading) return <div className="container mx-auto min-w-0 p-3 sm:p-6 flex justify-center py-12"><RefreshCwIcon className="size-6 animate-spin text-muted-foreground" /><span className="ml-2 text-muted-foreground">Загрузка...</span></div>
  if (error || !data) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error || "Нет данных"}</p><Button variant="outline" onClick={fetchData}><RefreshCwIcon className="size-4" /><span className="ml-1.5">Повторить</span></Button></div></CardContent></Card></div>

  const { summary, topSuppliers, monthlyTrend } = data
  const maxMonthAmount = Math.max(...monthlyTrend.map(m => m.amount), 1)

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className="text-xs font-semibold tracking-[.18em] text-primary">SIGNATURE · ANALYTICS</p><h1 className="signature-heading mt-2 break-words text-3xl sm:text-4xl">Метрики закупок</h1></div>
        <Select value={period} onValueChange={v => { if (v) setPeriod(v) }} items={Object.fromEntries(PERIODS.map(p => [p.v, p.l]))}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{PERIODS.map(p => <SelectItem key={p.v} value={p.v}>{p.l}</SelectItem>)}</SelectGroup></SelectContent></Select>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <Card><CardContent className="pt-6 text-center"><FileTextIcon className="size-5 mx-auto mb-1 text-primary" /><div className="signature-number break-words text-2xl font-semibold">{summary.purchaseRequestCount}</div><div className="text-sm text-muted-foreground">Заявки на закупку</div></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><ShoppingCartIcon className="size-5 mx-auto mb-1 text-primary" /><div className="signature-number break-words text-2xl font-semibold">{summary.invoiceCount}</div><div className="text-sm text-muted-foreground">Счета</div></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><TruckIcon className="size-5 mx-auto mb-1 text-primary" /><div className="signature-number break-words text-2xl font-semibold">{summary.deliveryCount}</div><div className="text-sm text-muted-foreground">Поставки</div></CardContent></Card>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <Card><CardContent className="pt-6 text-center"><div className="signature-number break-words text-2xl font-semibold">{f(summary.totalProcurementSpend)}</div><div className="text-sm text-muted-foreground">Общие расходы</div></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><div className="signature-number break-words text-2xl font-semibold">{summary.warehouseItemCount}</div><div className="text-sm text-muted-foreground">Позиций на складе</div></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><div className="signature-number break-words text-2xl font-semibold">{summary.stockQuantity}</div><div className="text-sm text-muted-foreground">Кол-во единиц</div></CardContent></Card>
      </div>

      {/* Monthly Trend */}
      <Card>
        <CardHeader><CardTitle>Расходы на закупки по месяцам</CardTitle></CardHeader>
        <CardContent>
          {monthlyTrend.length === 0 ? <p className="text-muted-foreground text-sm py-4 text-center">Нет данных</p> : (
            <div className="space-y-1">
              {monthlyTrend.map(m => (
                <div key={m.month} className="flex flex-wrap sm:flex-nowrap items-center gap-3">
                  <div className="w-20 text-xs text-muted-foreground text-right shrink-0">{m.month}</div>
                  <div className="min-w-0 flex-1">
                    <div className="h-5 bg-primary rounded-r-md flex items-center justify-end px-2 min-w-[40px]" style={{ width: `${Math.max((m.amount / maxMonthAmount) * 100, 5)}%` }}>
                      <span className="text-primary-foreground text-xs font-semibold">{f(m.amount)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Top Suppliers */}
      <Card>
        <CardHeader><CardTitle>Топ поставщиков по объёму</CardTitle></CardHeader>
        <CardContent>
          {topSuppliers.length === 0 ? <p className="text-muted-foreground text-sm py-4 text-center">Нет данных</p> : (
            <div className="max-w-full overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead><tr className="border-b"><th className="text-left py-2">#</th><th className="text-left py-2">Поставщик</th><th className="text-right py-2">Счетов</th><th className="text-right py-2">Общая сумма</th></tr></thead>
                <tbody>
                  {topSuppliers.map((s, i) => (
                    <tr key={s.supplierId} className="border-b hover:bg-muted/50">
                      <td className="py-2 text-muted-foreground">{i + 1}</td>
                      <td className="py-2 font-medium">{s.supplierName}</td>
                      <td className="py-2 text-right">{s.invoiceCount}</td>
                      <td className="py-2 text-right font-medium">{f(s.totalAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
