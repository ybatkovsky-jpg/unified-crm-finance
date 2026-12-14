"use client"

import { useState, useEffect, useCallback } from "react"
import { RefreshCwIcon, UsersIcon } from "lucide-react"

import { parseJson, ApiClientError } from "@/lib/api/shared"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

interface Manager {
  userId: string; userName: string; dealCount: number; totalAmount: number
  avgAmount: number; conversion: number; interactionCount: number
  wonCount: number; lostCount: number; wonAmount: number; winRate: number
  activeTaskCount: number; overdueTaskCount: number; activeProjectCount: number
}

interface TeamData {
  managers: Manager[]
  summary: { totalDeals: number; totalAmount: number; avgConversion: number; managerCount: number; totalWonAmount?: number; totalOverdueTasks?: number }
}

function f(a: number): string {
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(a)
}

const PERIODS = [{ v: "3m", l: "3 мес." }, { v: "6m", l: "6 мес." }, { v: "12m", l: "12 мес." }, { v: "all", l: "Всё время" }]

export default function TeamPerformancePage() {
  const [data, setData] = useState<TeamData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [period, setPeriod] = useState("all")

  const fetchData = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/analytics/team-performance?period=${period}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setData((await parseJson<{ data: TeamData }>(res)).data)
    } catch (err) { setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить.") }
    finally { setLoading(false) }
  }, [period])

  useEffect(() => { fetchData() }, [fetchData])

  const maxAmount = data ? Math.max(...data.managers.map(m => m.totalAmount), 1) : 1
  const maxDeals = data ? Math.max(...data.managers.map(m => m.dealCount), 1) : 1

  if (loading) return <div className="container mx-auto min-w-0 p-3 sm:p-6 flex justify-center py-12"><RefreshCwIcon className="size-6 animate-spin text-muted-foreground" /><span className="ml-2 text-muted-foreground">Загрузка...</span></div>
  if (error || !data) return <div className="container mx-auto min-w-0 p-3 sm:p-6"><Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error || "Нет данных"}</p><Button variant="outline" onClick={fetchData}><RefreshCwIcon className="size-4" /><span className="ml-1.5">Повторить</span></Button></div></CardContent></Card></div>

  const { managers, summary } = data

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className="text-xs font-semibold tracking-[.18em] text-primary">SIGNATURE · ANALYTICS</p><h1 className="signature-heading mt-2 break-words text-3xl sm:text-4xl">Эффективность команды</h1></div>
        <Select value={period} onValueChange={v => { if (v) setPeriod(v) }} items={Object.fromEntries(PERIODS.map(p => [p.v, p.l]))}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{PERIODS.map(p => <SelectItem key={p.v} value={p.v}>{p.l}</SelectItem>)}</SelectGroup></SelectContent></Select>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Card><CardContent className="pt-6 text-center"><div className="signature-number break-words text-2xl font-semibold">{summary.managerCount}</div><div className="text-sm text-muted-foreground">Менеджеров</div></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><div className="signature-number break-words text-2xl font-semibold">{summary.totalDeals}</div><div className="text-sm text-muted-foreground">Всего сделок</div></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><div className="signature-number break-words text-2xl font-semibold">{f(summary.totalAmount)}</div><div className="text-sm text-muted-foreground">Общая сумма</div></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><div className="signature-number break-words text-2xl font-semibold">{summary.avgConversion}%</div><div className="text-sm text-muted-foreground">Ср. конверсия</div></CardContent></Card>
      </div>

      {/* Amount comparison bar chart */}
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><UsersIcon className="size-5" />Сумма сделок по менеджерам</CardTitle></CardHeader>
        <CardContent>
          <div className="space-y-2">
            {managers.map(m => (
              <div key={m.userId} className="flex flex-wrap sm:flex-nowrap items-center gap-3">
                <div className="w-32 text-sm font-medium text-right shrink-0 truncate">{m.userName}</div>
                <div className="min-w-0 flex-1">
                  <div className="h-6 bg-primary rounded-r-md flex items-center justify-end px-2 min-w-[40px]" style={{ width: `${Math.max((m.totalAmount / maxAmount) * 100, 5)}%` }}>
                    <span className="text-primary-foreground text-xs font-semibold">{f(m.totalAmount)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardHeader><CardTitle>Эффективность и нагрузка</CardTitle></CardHeader>
        <CardContent>
          <div className="max-w-full overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead><tr className="border-b text-muted-foreground">
                <th className="text-left py-2 font-medium">Сотрудник</th>
                <th className="text-right py-2 font-medium">Сделки</th>
                <th className="text-right py-2 font-medium">Сумма</th>
                <th className="text-right py-2 font-medium">Выиграно</th>
                <th className="text-right py-2 font-medium">Процент побед</th>
                <th className="text-right py-2 font-medium">Конверсия</th>
                <th className="text-right py-2 font-medium">Задачи</th>
                <th className="text-right py-2 font-medium">Просрочка</th>
                <th className="text-right py-2 font-medium">Проекты</th>
              </tr></thead>
              <tbody>
                {managers.map(m => (
                  <tr key={m.userId} className="border-b hover:bg-muted/50">
                    <td className="py-2 font-medium">{m.userName}</td>
                    <td className="py-2 text-right">{m.dealCount}</td>
                    <td className="py-2 text-right">{f(m.totalAmount)}</td>
                    <td className="py-2 text-right">
                      <span className="text-success">{f(m.wonAmount)}</span>
                      <span className="text-muted-foreground text-xs"> ({m.wonCount}✓ / {m.lostCount}✗)</span>
                    </td>
                    <td className="py-2 text-right">
                      {(m.wonCount + m.lostCount) > 0
                        ? <Badge variant={m.winRate >= 50 ? "default" : m.winRate >= 25 ? "secondary" : "destructive"}>{m.winRate}%</Badge>
                        : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="py-2 text-right"><Badge variant={m.conversion >= 50 ? "default" : m.conversion >= 25 ? "secondary" : "outline"}>{m.conversion}%</Badge></td>
                    <td className="py-2 text-right">{m.activeTaskCount}</td>
                    <td className="py-2 text-right">
                      {m.overdueTaskCount > 0
                        ? <Badge variant="destructive">{m.overdueTaskCount}</Badge>
                        : <span className="text-muted-foreground">0</span>}
                    </td>
                    <td className="py-2 text-right">{m.activeProjectCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
