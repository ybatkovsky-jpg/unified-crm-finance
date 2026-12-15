"use client"

import { formatTransactionDescription } from "@/lib/format"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { RefreshCwIcon, TrendingUpIcon, TrendingDownIcon, WalletIcon, CalendarIcon, BarChart3Icon } from "lucide-react"

import { ApiClientError, parseJson } from "@/lib/api/shared"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from "@/components/ui/select"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"
import { OrderFinanceSummary } from "@/components/projects/order-finance-summary"

interface FinanceSummary {
  totals: { income: number; expense: number; balance: number }
  period: string
  budgets: { totalBudgeted: number|null; budgetCount: number|null; budgetHealth: number|null; comparisonAvailable:boolean }
  payments: {
    upcoming: Array<{
      id: string; date: string; amount: number; type: string
      status: string; description: string | null
      counterpartyName: string | null; projectName: string | null; dueDate: string | null
    }>
    upcomingTotal: number
  }
  transactions: {
    recent: Array<{
      id: string; date: string; amount: number; type: string
      description: string | null; status: string
      categoryName: string | null; projectName: string | null
    }>
    confirmed: number; pending: number; total: number
  }
  categoryBreakdown: Array<{
    categoryId: string; categoryName: string; type: string
    totalAmount: number; transactionCount: number
  }>
}

function formatCurrency(a: number): string {
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" }).format(a)
}
function formatDate(d: string | Date): string {
  return new Date(d).toLocaleDateString("ru-RU")
}
const STATUS_LABELS: Record<string, string> = {
  planned: "Запланировано",
  scheduled: "Назначено",
  paid: "Оплачено",
  cancelled: "Отменено",
}
const TYPE_LABELS: Record<string, string> = { income: "Доход", expense: "Расход" }

export default function FinanceDashboardPage() {
  const [summary, setSummary] = useState<FinanceSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedOrder, setSelectedOrder] = useState<string | null>(null)
  const [period,setPeriod]=useState(()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`})
  const year=new Date().getFullYear()
  const monthNames=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь']
  const periods=[{v:'all',l:'Всё время (без плана)'},...[year,year-1].flatMap(y=>[{v:String(y),l:`Год ${y}`},...Array.from({length:4},(_,q)=>({v:`${y}-Q${q+1}`,l:`${q+1} квартал ${y}`})),...monthNames.map((name,i)=>({v:`${y}-${String(i+1).padStart(2,'0')}`,l:`${name} ${y}`}))])]

  const fetchSummary = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/finance/summary?period=${encodeURIComponent(period)}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = await parseJson<{ data: FinanceSummary }>(res)
      setSummary(json.data)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить панель.")
    } finally { setLoading(false) }
  }, [period])

  useEffect(() => { fetchSummary() }, [fetchSummary])

  if (loading) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <div className="flex justify-center py-12"><RefreshCwIcon className="size-6 animate-spin text-muted-foreground" /><span className="ml-2 text-muted-foreground">Загрузка панели...</span></div>
      </div>
    )
  }

  if (error || !summary) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <Card><CardContent className="pt-6"><div className="flex flex-col items-center gap-3 py-8"><p className="text-destructive">{error || "Не удалось загрузить"}</p><Button variant="outline" onClick={fetchSummary}><RefreshCwIcon className="size-4" /><span className="ml-1.5">Повторить</span></Button></div></CardContent></Card>
      </div>
    )
  }

  const { totals, budgets, payments, transactions, categoryBreakdown } = summary

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-5 lg:space-y-6 signature-dashboard">
      <header className="signature-executive-header"><p className="signature-dashboard-kicker">ФИНАНСЫ</p><h1 className="signature-heading mt-2 break-words">Финансовая панель</h1><p className="mt-1 text-sm text-muted-foreground">Подтверждённые проводки (кассовый контур) и эффективный бюджет за {summary.period === "all" ? "всё время" : summary.period}. Последние операции и ближайшие обязательства — отдельно.</p></header>
      <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-muted-foreground">Отчётный период</span><Select value={period} onValueChange={v=>{if(v)setPeriod(v)}} items={Object.fromEntries(periods.map(p=>[p.v,p.l]))}><SelectTrigger className="w-56"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{periods.map(p=><SelectItem key={p.v} value={p.v}>{p.l}</SelectItem>)}</SelectGroup></SelectContent></Select></div>
      <section aria-labelledby="finance-order-title" className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="finance-order-title" className="text-lg font-semibold">Финансы заказа</h2>
          <div className="w-full sm:w-80">
            <label htmlFor="finance-order-select" className="sr-only">Выберите заказ</label>
            <EntitySearchSelect id="finance-order-select" type="project"
              value={selectedOrder} onValueChange={setSelectedOrder}
              placeholder="Найдите заказ по названию или номеру" />
          </div>
        </div>
        {selectedOrder && <OrderFinanceSummary key={selectedOrder} projectId={selectedOrder} />}
      </section>

      {/* KPI Cards */}
      <div className="signature-kpi-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Card className="signature-executive-metric signature-executive-metric-featured">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><WalletIcon className="size-4" /> Сальдо периода</div>
            <div className={`signature-number break-words text-2xl font-semibold mt-1 ${totals.balance >= 0 ? "text-success" : "text-destructive"}`}>{formatCurrency(totals.balance)}</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><TrendingUpIcon className="size-4" /> Доходы</div>
            <div className="signature-number break-words text-2xl font-semibold text-success mt-1">{formatCurrency(totals.income)}</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><TrendingDownIcon className="size-4" /> Расходы</div>
            <div className="signature-number break-words text-2xl font-semibold text-destructive mt-1">{formatCurrency(totals.expense)}</div>
          </CardContent>
        </Card>
        <Card className="signature-executive-metric">
          <CardContent className="signature-kpi-body">
            <div className="signature-kpi-label"><BarChart3Icon className="size-4" /> Бюджеты</div>
            <div className="signature-number break-words text-2xl font-semibold mt-1">{budgets.budgetCount ?? "—"}</div>
            <div className="text-xs text-muted-foreground">{budgets.totalBudgeted===null ? "Нет ограниченного периода" : `${formatCurrency(budgets.totalBudgeted)} эффективный план`}</div>
          </CardContent>
        </Card>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Recent Transactions */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle className="signature-panel-title">Последние транзакции</CardTitle>
              <Link href="/finance/transactions"><Button variant="outline" size="sm">Смотреть все</Button></Link>
            </div>
          </CardHeader>
          <CardContent>
            {transactions.recent.length === 0 ? (
              <p className="text-muted-foreground text-sm py-4 text-center">Транзакций пока нет</p>
            ) : (
              <div className="space-y-2">
                {transactions.recent.slice(0, 5).map(tx => (
                  <div key={tx.id} className="signature-data-row">
                    <div className="min-w-0">
                      <Link href={`/finance/transactions/${tx.id}`} className="text-primary hover:underline truncate block">{formatTransactionDescription(tx.description) || tx.id.slice(0, 8)}</Link>
                      <span className="text-muted-foreground text-xs">{formatDate(tx.date)} · {tx.categoryName}</span>
                    </div>
                    <span className={`signature-number font-medium break-words ${tx.type === "income" ? "text-success" : "text-destructive"}`}>
                      {tx.type === "income" ? "+" : "−"}{formatCurrency(tx.amount)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Upcoming Payments */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle className="signature-panel-title">Предстоящие платежи</CardTitle>
              <Link href="/finance/payments"><Button variant="outline" size="sm">Смотреть все</Button></Link>
            </div>
          </CardHeader>
          <CardContent>
            {payments.upcoming.length === 0 ? (
              <p className="text-muted-foreground text-sm py-4 text-center">Нет предстоящих платежей</p>
            ) : (
              <div className="space-y-2">
                {payments.upcoming.slice(0, 5).map(p => (
                  <div key={p.id} className="signature-data-row">
                    <div className="min-w-0">
                      <span className="truncate block">{p.description || p.counterpartyName || "Платёж"}</span>
                      <span className="text-muted-foreground text-xs">
                        {p.dueDate ? `Срок: ${formatDate(p.dueDate)}` : formatDate(p.date)}
                        <Badge variant="outline" className="ml-1 text-[10px] px-1">{STATUS_LABELS[p.status] ?? p.status}</Badge>
                      </span>
                    </div>
                    <span className="signature-number font-medium break-words">{formatCurrency(p.amount)}</span>
                  </div>
                ))}
              </div>
            )}
            {payments.upcomingTotal > 0 && (
              <div className="mt-3 pt-3 border-t text-sm font-medium text-right">{formatCurrency(payments.upcomingTotal)} предстоит</div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Category Breakdown */}
      {categoryBreakdown.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="signature-panel-title">Разбивка по категориям</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-2">
              {categoryBreakdown.map(cat => (
                <div key={cat.categoryId} className="signature-data-row">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge variant={cat.type === "income" ? "default" : "secondary"}>{TYPE_LABELS[cat.type] ?? cat.type}</Badge>
                    <Link href={`/finance/categories/${cat.categoryId}`} className="hover:underline">{cat.categoryName}</Link>
                    <span className="text-muted-foreground text-xs">({cat.transactionCount} опер.)</span>
                  </div>
                  <span className="font-medium">{formatCurrency(cat.totalAmount)}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
