"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { useMe } from "@/components/layout/use-me"
import { canShowNavPath } from "@/components/layout/nav-config"
import { RefreshCwIcon, TrendingUpIcon, TrendingDownIcon, DollarSignIcon, UsersIcon, BarChart3Icon, ShoppingCartIcon, WalletIcon } from "lucide-react"

import { parseJson, ApiClientError } from "@/lib/api/shared"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

type MetricKey = "finance" | "funnel" | "margin" | "team" | "procurement"
type MetricState = "forbidden" | "error" | null
interface DashboardData {
  finance: any
  funnel: any
  margin: any
  team: any
  procurement: any
  unavailable: Record<MetricKey, MetricState>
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
  const { me, loading: meLoading } = useMe()
  const roleKey = me?.roleCodes?.join(",") ?? ""

  const fetchAll = useCallback(async () => {
    if (meLoading) return
    setLoading(true); setError(null); setData(null)
    try {
      if (!roleKey) throw new Error("Missing session roles")
      const roles = roleKey.split(",")
      const params = `period=${period}`
      const get = (href: string, url: string): Promise<Response | null> =>
        canShowNavPath(href, roles) ? fetch(url) : Promise.resolve(null)
      const [financeRes, funnelRes, marginRes, teamRes, procRes] = await Promise.all([
        get("/finance", "/api/finance/summary"),
        get("/analytics/funnel", `/api/analytics/funnel?${params}`),
        get("/analytics/margin", `/api/analytics/margin?${params}&limit=5`),
        get("/analytics/team", `/api/analytics/team-performance?${params}`),
        get("/analytics/procurement", `/api/analytics/procurement-metrics?${params}`),
      ])

      const parse = async (res: Response | null): Promise<{ value: any; state: MetricState }> => {
        if (!res || res.status === 403) return { value: null, state: "forbidden" }
        if (!res.ok) return { value: null, state: "error" }
        try {
          const value = (await parseJson<any>(res)).data
          return value == null ? { value: null, state: "error" } : { value, state: null }
        } catch { return { value: null, state: "error" } }
      }

      const [finance, funnel, margin, team, procurement] = await Promise.all([
        parse(financeRes), parse(funnelRes), parse(marginRes), parse(teamRes), parse(procRes),
      ])

      setData({
        finance: finance.value, funnel: funnel.value, margin: margin.value, team: team.value, procurement: procurement.value,
        unavailable: { finance: finance.state, funnel: funnel.state, margin: margin.state, team: team.state, procurement: procurement.state },
      })
    } catch (err) { setError("Не удалось загрузить панель аналитики.") }
    finally { setLoading(false) }
  }, [period, roleKey, meLoading])

  useEffect(() => { fetchAll() }, [fetchAll])

  if (loading) return <div className="container mx-auto min-w-0 p-3 sm:p-6 flex justify-center py-12"><RefreshCwIcon className="size-6 animate-spin text-muted-foreground" /><span className="ml-2 text-muted-foreground">Загрузка панели аналитики...</span></div>
  if (error) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error}</p><Button variant="outline" onClick={fetchAll}><RefreshCwIcon className="size-4" /><span className="ml-1.5">Повторить</span></Button></div></CardContent></Card></div>

  const fData = data?.finance
  const fuData = data?.funnel
  const mData = data?.margin
  const tData = data?.team
  const pData = data?.procurement
  const noData = (key: MetricKey) => data?.unavailable[key] === "forbidden" ? "Нет доступа" : data?.unavailable[key] === "error" ? "Недоступно" : "Нет данных"
  const canOpen = (key: MetricKey) => data?.unavailable[key] !== "forbidden"

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-5 lg:space-y-6 signature-dashboard">
      <div className="signature-executive-header flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="min-w-0"><p className="signature-dashboard-kicker">ОБЗОР БИЗНЕСА</p><h1 className="signature-heading mt-2 break-words text-3xl sm:text-4xl">Аналитика</h1></div>
          <p className="text-sm text-muted-foreground mt-1">Ключевые показатели бизнеса</p>
        </div>
        <Select value={period} onValueChange={v => { if (v) setPeriod(v) }} items={Object.fromEntries(PERIODS.map(p => [p.v, p.l]))}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{PERIODS.map(p => <SelectItem key={p.v} value={p.v}>{p.l}</SelectItem>)}</SelectGroup></SelectContent></Select>
      </div>

      {/* Top KPI Cards */}
      <div className="signature-kpi-grid grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
        <Card className="signature-executive-metric signature-executive-metric-featured">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><WalletIcon className="size-5 text-primary" /><span>Баланс</span></div>
            <div className={`signature-number break-words text-2xl font-semibold ${(fData?.totals?.balance ?? 0) >= 0 ? "text-success" : "text-destructive"}`}>{fData?.totals?.balance == null ? noData("finance") : f(fData.totals.balance)}</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><TrendingUpIcon className="size-5 text-primary" /><span>Доходы</span></div>
            <div className="signature-number break-words text-2xl font-semibold text-success">{fData?.totals?.income == null ? noData("finance") : f(fData.totals.income)}</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><ShoppingCartIcon className="size-5 text-primary" /><span>Расходы</span></div>
            <div className="signature-number break-words text-2xl font-semibold text-destructive">{fData?.totals?.expense == null ? noData("finance") : f(fData.totals.expense)}</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><BarChart3Icon className="size-5 text-primary" /><span>Активные сделки</span></div>
            <div className="signature-number break-words text-2xl font-semibold">{fuData?.summary?.totalDeals ?? noData("funnel")}</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><UsersIcon className="size-5 text-primary" /><span>Участники команды</span></div>
            <div className="signature-number break-words text-2xl font-semibold">{tData?.summary?.managerCount ?? noData("team")}</div>
          </CardContent>
        </Card>
      </div>

      {/* Widget Row 1: Funnel + Margin */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Mini Funnel */}
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="signature-panel-title">Воронка продаж</CardTitle>
            {canOpen("funnel") && <Link href="/analytics/funnel"><Button variant="ghost" size="sm">Подробнее →</Button></Link>}
          </CardHeader>
          <CardContent>
            {fuData?.stages?.length > 0 ? (
              <div className="space-y-3">
                {fuData.stages.slice(0, 5).map((s: any, i: number) => {
                  const maxCount = Math.max(...(fuData.stages.map((st: any) => st.dealCount) || [1]), 1)
                  const w = (s.dealCount / maxCount) * 100
                  return (
                    <div key={s.stageId} className="signature-chart-row">
                      <span className="signature-chart-label">{s.stageName}</span>
                      <div className="signature-chart-track"><div className="signature-chart-fill" style={{ width: `${w}%` }} /></div>
                      <span className="signature-chart-value">{s.dealCount}</span>
                    </div>
                  )
                })}
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">{noData("funnel")}</p>}
          </CardContent>
        </Card>

        {/* Mini Margin */}
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="signature-panel-title">Прибыль и убытки проектов</CardTitle>
            {canOpen("margin") && <Link href="/analytics/margin"><Button variant="ghost" size="sm">Подробнее →</Button></Link>}
          </CardHeader>
          <CardContent>
            {mData?.summary ? (
              <div className="space-y-2 text-sm">
                <div className="signature-data-row"><span>Выручка:</span><span className="font-medium">{f(mData.summary.totalRevenue)}</span></div>
                <div className="signature-data-row"><span>Прибыль:</span><span className={`font-medium ${mData.summary.totalProfit >= 0 ? "text-success" : "text-destructive"}`}>{f(mData.summary.totalProfit)}</span></div>
                <div className="signature-data-row"><span>Средняя маржа:</span><Badge variant={mData.summary.avgMargin >= 20 ? "default" : "secondary"}>{mData.summary.avgMargin}%</Badge></div>
                <div className="signature-data-row"><span>Прибыльные / убыточные:</span><span>{mData.summary.profitableCount} / {mData.summary.unprofitableCount}</span></div>
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">{noData("margin")}</p>}
          </CardContent>
        </Card>
      </div>

      {/* Widget Row 2: Team + Procurement */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="signature-panel-title">Эффективность команды</CardTitle>
            {canOpen("team") && <Link href="/analytics/team"><Button variant="ghost" size="sm">Подробнее →</Button></Link>}
          </CardHeader>
          <CardContent>
            {tData?.managers?.length > 0 ? (
              <div className="space-y-1.5">
                {tData.managers.slice(0, 5).map((m: any) => (
                  <div key={m.userId} className="flex flex-wrap items-center justify-between gap-2 text-sm border-b pb-2">
                    <span className="min-w-0 break-words">{m.userName}</span>
                    <span className="text-muted-foreground">{m.dealCount} сделок · {f(m.totalAmount)}</span>
                  </div>
                ))}
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">{noData("team")}</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="signature-panel-title">Закупки</CardTitle>
            {canOpen("procurement") && <Link href="/analytics/procurement"><Button variant="ghost" size="sm">Подробнее →</Button></Link>}
          </CardHeader>
          <CardContent>
            {pData?.summary ? (
              <div className="space-y-2 text-sm">
                <div className="signature-data-row"><span>Всего расходов:</span><span className="font-medium">{f(pData.summary.totalProcurementSpend)}</span></div>
                <div className="signature-data-row"><span>Заявки на закупку:</span><span>{pData.summary.purchaseRequestCount}</span></div>
                <div className="signature-data-row"><span>Счета:</span><span>{pData.summary.invoiceCount}</span></div>
                <div className="signature-data-row"><span>Поставки:</span><span>{pData.summary.deliveryCount}</span></div>
              </div>
            ) : <p className="text-sm text-muted-foreground text-center py-2">{noData("procurement")}</p>}
          </CardContent>
        </Card>
      </div>

      {/* Quick Links */}
      <Card>
        <CardHeader><CardTitle className="signature-panel-title">Подробные отчёты</CardTitle></CardHeader>
        <CardContent>
          <div className="signature-kpi-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {[
              { key: "funnel" as const, href: "/analytics/funnel", label: "Воронка продаж", desc: "Конверсия по стадиям" },
              { key: "margin" as const, href: "/analytics/margin", label: "Прибыль и убытки / Маржа", desc: "Прибыльность проектов" },
              { key: "team" as const, href: "/analytics/team", label: "Команда", desc: "Метрики менеджеров" },
              { key: "procurement" as const, href: "/analytics/procurement", label: "Закупки", desc: "Показатели цепочки поставок" },
            ].filter(link => canOpen(link.key)).map(link => (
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
