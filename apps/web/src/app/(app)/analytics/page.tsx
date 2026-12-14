"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { RefreshCwIcon, TrendingUpIcon, TrendingDownIcon, DollarSignIcon, UsersIcon, BarChart3Icon, ShoppingCartIcon, WalletIcon } from "lucide-react"

import { parseJson, ApiClientError } from "@/lib/api/shared"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

interface DashboardData {
  finance: any
  funnel: any
  margin: any
  team: any
  procurement: any
}

const PERIODS = [{ v: "3m", l: "3 мес." }, { v: "6m", l: "6 мес." }, { v: "12m", l: "12 мес." }, { v: "all", l: "Всё время" }]

function f(a: number): string {
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(a)
}

export default function AnalyticsDashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [period, setPeriod] = useState("all")

  const fetchAll = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const params = `period=${period}`
      const [financeRes, funnelRes, marginRes, teamRes, procRes] = await Promise.all([
        fetch(`/api/finance/summary`),
        fetch(`/api/analytics/funnel?${params}`),
        fetch(`/api/analytics/margin?${params}&limit=5`),
        fetch(`/api/analytics/team-performance?${params}`),
        fetch(`/api/analytics/procurement-metrics?${params}`),
      ])

      const parse = async (res: Response, label: string) => {
        if (!res.ok) return null
        try { return (await parseJson<any>(res)).data } catch { return null }
      }

      const [finance, funnel, margin, team, procurement] = await Promise.all([
        parse(financeRes, 'finance'),
        parse(funnelRes, 'funnel'),
        parse(marginRes, 'margin'),
        parse(teamRes, 'team'),
        parse(procRes, 'procurement'),
      ])

      setData({ finance, funnel, margin, team, procurement })
    } catch (err) { setError("Не удалось загрузить панель аналитики.") }
    finally { setLoading(false) }
  }, [period])

  useEffect(() => { fetchAll() }, [fetchAll])

  if (loading) return <div className="container mx-auto min-w-0 p-3 sm:p-6 flex justify-center py-12"><RefreshCwIcon className="size-6 animate-spin text-muted-foreground" /><span className="ml-2 text-muted-foreground">Загрузка панели аналитики...</span></div>
  if (error) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error}</p><Button variant="outline" onClick={fetchAll}><RefreshCwIcon className="size-4" /><span className="ml-1.5">Повторить</span></Button></div></CardContent></Card></div>

  const fData = data?.finance
  const fuData = data?.funnel
  const mData = data?.margin
  const tData = data?.team
  const pData = data?.procurement

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="signature-executive-header flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="min-w-0"><p className="text-xs font-semibold tracking-[.18em] text-primary">SIGNATURE · BUSINESS OVERVIEW</p><h1 className="signature-heading mt-2 break-words text-3xl sm:text-4xl">Аналитика</h1></div>
          <p className="text-sm text-muted-foreground mt-1">Ключевые показатели бизнеса</p>
        </div>
        <Select value={period} onValueChange={v => { if (v) setPeriod(v) }} items={Object.fromEntries(PERIODS.map(p => [p.v, p.l]))}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{PERIODS.map(p => <SelectItem key={p.v} value={p.v}>{p.l}</SelectItem>)}</SelectGroup></SelectContent></Select>
      </div>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-4">
        <Card className="signature-executive-metric signature-executive-metric-featured">
          <CardContent className="space-y-2 pt-4">
            <WalletIcon className="size-5 text-primary" />
            <div className={`signature-number break-words text-2xl font-semibold ${(fData?.totals?.balance ?? 0) >= 0 ? "text-success" : "text-destructive"}`}>{f(fData?.totals?.balance ?? 0)}</div>
            <div className="text-xs text-muted-foreground">Баланс</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="space-y-2 pt-4">
            <TrendingUpIcon className="size-5 text-primary" />
            <div className="signature-number break-words text-2xl font-semibold text-success">{f(fData?.totals?.income ?? 0)}</div>
            <div className="text-xs text-muted-foreground">Доходы</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="space-y-2 pt-4">
            <ShoppingCartIcon className="size-5 text-primary" />
            <div className="signature-number break-words text-2xl font-semibold text-destructive">{f(fData?.totals?.expense ?? 0)}</div>
            <div className="text-xs text-muted-foreground">Расходы</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="space-y-2 pt-4">
            <BarChart3Icon className="size-5 text-primary" />
            <div className="signature-number break-words text-2xl font-semibold">{fuData?.summary?.totalDeals ?? "—"}</div>
            <div className="text-xs text-muted-foreground">Активные сделки</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="space-y-2 pt-4">
            <UsersIcon className="size-5 text-primary" />
            <div className="signature-number break-words text-2xl font-semibold">{tData?.summary?.managerCount ?? "—"}</div>
            <div className="text-xs text-muted-foreground">Участники команды</div>
          </CardContent>
        </Card>
      </div>

      {/* Widget Row 1: Funnel + Margin */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Mini Funnel */}
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Воронка продаж</CardTitle>
            <Link href="/analytics/funnel"><Button variant="ghost" size="sm">Подробнее →</Button></Link>
          </CardHeader>
          <CardContent>
            {fuData?.stages?.length > 0 ? (
              <div className="space-y-1.5">
                {fuData.stages.slice(0, 5).map((s: any, i: number) => {
                  const maxCount = Math.max(...(fuData.stages.map((st: any) => st.dealCount) || [1]), 1)
                  const w = Math.max((s.dealCount / maxCount) * 100, 8)
                  return (
                    <div key={s.stageId} className="flex items-center gap-2">
                      <span className="w-20 text-xs text-right shrink-0 truncate">{s.stageName}</span>
                      <div className="min-w-0 flex-1 rounded-sm bg-muted"><div className="h-3 rounded-sm bg-primary" style={{ width: `${w}%` }} /></div>
                      <span className="text-xs font-medium w-8">{s.dealCount}</span>
                    </div>
                  )
                })}
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">Нет данных</p>}
          </CardContent>
        </Card>

        {/* Mini Margin */}
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Прибыль и убытки проектов</CardTitle>
            <Link href="/analytics/margin"><Button variant="ghost" size="sm">Подробнее →</Button></Link>
          </CardHeader>
          <CardContent>
            {mData?.summary ? (
              <div className="space-y-2 text-sm">
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Выручка:</span><span className="font-medium">{f(mData.summary.totalRevenue)}</span></div>
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Прибыль:</span><span className={`font-medium ${mData.summary.totalProfit >= 0 ? "text-success" : "text-destructive"}`}>{f(mData.summary.totalProfit)}</span></div>
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Средняя маржа:</span><Badge variant={mData.summary.avgMargin >= 20 ? "default" : "secondary"}>{mData.summary.avgMargin}%</Badge></div>
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Прибыльные / убыточные:</span><span>{mData.summary.profitableCount} / {mData.summary.unprofitableCount}</span></div>
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">Нет данных</p>}
          </CardContent>
        </Card>
      </div>

      {/* Widget Row 2: Team + Procurement */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Эффективность команды</CardTitle>
            <Link href="/analytics/team"><Button variant="ghost" size="sm">Подробнее →</Button></Link>
          </CardHeader>
          <CardContent>
            {tData?.managers?.length > 0 ? (
              <div className="space-y-1.5">
                {tData.managers.slice(0, 5).map((m: any) => (
                  <div key={m.userId} className="flex flex-wrap items-center justify-between gap-2 text-sm border-b pb-2">
                    <span className="truncate">{m.userName}</span>
                    <span className="text-muted-foreground">{m.dealCount} сделок · {f(m.totalAmount)}</span>
                  </div>
                ))}
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">Нет данных</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Закупки</CardTitle>
            <Link href="/analytics/procurement"><Button variant="ghost" size="sm">Подробнее →</Button></Link>
          </CardHeader>
          <CardContent>
            {pData?.summary ? (
              <div className="space-y-2 text-sm">
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Всего расходов:</span><span className="font-medium">{f(pData.summary.totalProcurementSpend)}</span></div>
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Заявки на закупку:</span><span>{pData.summary.purchaseRequestCount}</span></div>
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Счета:</span><span>{pData.summary.invoiceCount}</span></div>
                <div className="flex flex-wrap justify-between gap-2 border-b pb-2"><span>Поставки:</span><span>{pData.summary.deliveryCount}</span></div>
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">Нет данных</p>}
          </CardContent>
        </Card>
      </div>

      {/* Quick Links */}
      <Card>
        <CardHeader><CardTitle className="text-base">Подробные отчёты</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {[
              { href: "/analytics/funnel", label: "Воронка продаж", desc: "Конверсия по стадиям" },
              { href: "/analytics/margin", label: "Прибыль и убытки / Маржа", desc: "Прибыльность проектов" },
              { href: "/analytics/team", label: "Команда", desc: "Метрики менеджеров" },
              { href: "/analytics/procurement", label: "Закупки", desc: "Показатели цепочки поставок" },
            ].map(link => (
              <Link key={link.href} href={link.href} className="block min-w-0 rounded-lg border bg-card p-4 hover:border-primary transition-colors motion-reduce:transition-none">
                <div className="font-medium text-sm">{link.label}</div>
                <div className="text-xs text-muted-foreground">{link.desc}</div>
              </Link>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
