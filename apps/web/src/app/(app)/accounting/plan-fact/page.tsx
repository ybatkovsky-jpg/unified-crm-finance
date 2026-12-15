"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { RefreshCwIcon, GitCompareArrowsIcon } from "lucide-react"

import { ApiClientError, parseJson } from "@/lib/api/shared"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"

// The report is reconciled in kopecks, so display the same precision locally.
const planCurrency = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", minimumFractionDigits: 2, maximumFractionDigits: 2 })
const formatCurrency = (amount: number) => planCurrency.format(amount)

interface PlanFactRow {
  categoryId: string
  categoryName: string
  planned: number
  actual: number
  variance: number
  percentUsed: number
  transactionCount: number
}
interface PlanFactData {
  scope: string
  period: string
  rows: PlanFactRow[]
  budgetPlan?: {overriddenMonthShares:number;invalidBudgetIds:string[]}
  summary: {
    totalPlanned: number
    totalActual: number
    totalVariance: number
    percentUsed: number
    rowCount: number
  }
}

function thisMonthString(offset = 0): string {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
}

// Календарные месяцы, кварталы и годы; существующий Select.
function periodOptions(): { v: string; l: string }[] {
  const names = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"]
  const out: { v: string; l: string }[] = []
  const d = new Date()
  for(let year=d.getFullYear()+1;year>=d.getFullYear()-2;year--){
    out.push({v:String(year),l:`Год ${year}`})
    for(let q=1;q<=4;q++)out.push({v:`${year}-Q${q}`,l:`${q} квартал ${year}`})
    for(let month=0;month<12;month++)out.push({v:`${year}-${String(month+1).padStart(2,'0')}`,l:`${names[month]} ${year}`})
  }
  return out
}

export default function PlanFactPage() {
  const [data, setData] = useState<PlanFactData | null>(null)
  const [period, setPeriod] = useState(thisMonthString(0))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchPlanFact = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/accounting/plan-fact?period=${period}&scope=org`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = await parseJson<{ data: PlanFactData }>(res)
      setData(json.data)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить план/факт.")
    } finally { setLoading(false) }
  }, [period])

  useEffect(() => { fetchPlanFact() }, [fetchPlanFact])

  if (loading) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <div className="flex justify-center py-12">
          <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground">Загрузка...</span>
        </div>
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-col items-center gap-3 py-8">
              <p className="text-destructive">{error || "Не удалось загрузить"}</p>
              <Button variant="outline" onClick={fetchPlanFact}>
                <RefreshCwIcon className="size-4" /><span className="ml-1.5">Повторить</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  const { summary, rows } = data

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs font-semibold tracking-[.18em] text-primary">УПРАВЛЕНЧЕСКИЙ УЧЁТ</p><h1 className="signature-heading break-words text-2xl sm:text-3xl flex items-center gap-2">
          <GitCompareArrowsIcon className="size-6" /> План / факт по статьям
        </h1>
        <Select value={period} onValueChange={(v) => { if (v) setPeriod(v) }} items={Object.fromEntries(periodOptions().map((p) => [p.v, p.l]))}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>
            {periodOptions().map((p) => <SelectItem key={p.v} value={p.v}>{p.l}</SelectItem>)}
          </SelectGroup></SelectContent>
        </Select>
      </div>

      <p className="text-sm text-muted-foreground">План распределяется по месяцам: месяц заменяет квартал, квартал — год. Остаток копеек относится на первые месяцы. Пересекающиеся суммы не складываются.{data.budgetPlan?.overriddenMonthShares ? ` Замещено долей: ${data.budgetPlan.overriddenMonthShares}.` : ""}</p>
      {!!data.budgetPlan?.invalidBudgetIds.length && <p className="text-sm text-destructive">Есть бюджеты с некорректными периодами. Они исключены из расчёта.</p>}
      {/* Итоги */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Card><CardContent className="pt-6">
          <div className="text-muted-foreground text-sm">План</div>
          <div className="signature-number break-words text-2xl font-semibold mt-1">{formatCurrency(summary.totalPlanned)}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-6">
          <div className="text-muted-foreground text-sm">Факт</div>
          <div className="signature-number break-words text-2xl font-semibold mt-1">{formatCurrency(summary.totalActual)}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-6">
          <div className="text-muted-foreground text-sm">Отклонение</div>
          <div className={`signature-number break-words text-2xl font-semibold mt-1 ${summary.totalVariance >= 0 ? "text-success" : "text-destructive"}`}>
            {formatCurrency(summary.totalVariance)}
          </div>
        </CardContent></Card>
        <Card><CardContent className="pt-6">
          <div className="text-muted-foreground text-sm">Освоение плана</div>
          <div className={`signature-number break-words text-2xl font-semibold mt-1 ${summary.percentUsed > 100 ? "text-destructive" : ""}`}>{summary.percentUsed}%</div>
        </CardContent></Card>
      </div>

      <Card>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="p-3 font-medium">Статья</th>
                <th className="p-3 font-medium text-right">План</th>
                <th className="p-3 font-medium text-right">Факт</th>
                <th className="p-3 font-medium text-right">Отклонение</th>
                <th className="p-3 font-medium text-right">Освоение</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">Нет данных за период</td></tr>
              )}
              {rows.map((r) => {
                const overspent = r.actual > r.planned && r.planned > 0
                const noPlan = r.planned === 0 && r.actual > 0
                return (
                  <tr key={r.categoryId} className="border-b last:border-0">
                    <td className="p-3">
                      <Link href={`/finance/categories/${r.categoryId}`} className="hover:underline">{r.categoryName}</Link>
                      {noPlan && <Badge variant="destructive" className="ml-2 text-[10px] px-1 py-0">вне плана</Badge>}
                    </td>
                    <td className="p-3 text-right">{formatCurrency(r.planned)}</td>
                    <td className="p-3 text-right">{formatCurrency(r.actual)}</td>
                    <td className={`p-3 text-right ${r.variance < 0 ? "text-destructive" : "text-success"}`}>
                      {r.variance > 0 ? "+" : ""}{formatCurrency(r.variance)}
                    </td>
                    <td className="p-3 text-right">
                      {r.planned > 0 ? (
                        <span className={overspent ? "text-destructive font-medium" : ""}>{r.percentUsed}%</span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr className="border-t-2 font-medium">
                  <td className="p-3">Итого</td>
                  <td className="p-3 text-right">{formatCurrency(summary.totalPlanned)}</td>
                  <td className="p-3 text-right">{formatCurrency(summary.totalActual)}</td>
                  <td className={`p-3 text-right ${summary.totalVariance < 0 ? "text-destructive" : "text-success"}`}>
                    {summary.totalVariance > 0 ? "+" : ""}{formatCurrency(summary.totalVariance)}
                  </td>
                  <td className={`p-3 text-right ${summary.percentUsed > 100 ? "text-destructive" : ""}`}>{summary.percentUsed}%</td>
                </tr>
              </tfoot>
            )}
          </table>
        </CardContent>
      </Card>
    </div>
  )
}
