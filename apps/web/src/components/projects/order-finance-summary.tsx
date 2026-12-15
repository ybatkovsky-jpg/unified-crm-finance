"use client"

import { formatTransactionDescription } from "@/lib/format"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { parseJson } from "@/lib/api/shared"

interface FinanceSummary {
  currency: string
  contractAmount: number
  received: number
  spent: number
  receivable: number
  overpayment: number
  invoicePaymentMismatches: {refId: string}[]
  payable: number
  cashResult: number
  result: {
    profit: number; margin: number; expense: number;
    expenseBreakdown: { warehouseMaterials: number };
    warehouseIssues: { id: string; warehouseItemId: string; name: string; unit: string; quantity: number; unitCost: number | null; amount: number }[];
  }
  operations: { id: string; type: string; amount: number; description: string | null; date: string; invoiceId: string | null }[]
  bills: { id: string; number: string; partner: string; dueDate: string | null; outstanding: number }[]
}

export function OrderFinanceSummary({ projectId }: { projectId: string }) {
  const [summary, setSummary] = useState<FinanceSummary | null>(null)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const request = new AbortController()
    async function loadSummary() {
      try {
        const response = await fetch(`/api/projects/${projectId}/finances`, { signal: request.signal })
        const { data } = await parseJson<{ data: FinanceSummary }>(response)
        if (!request.signal.aborted) setSummary(data)
      } catch {
        if (!request.signal.aborted) setFailed(true)
      }
    }
    void loadSummary()
    return () => request.abort()
  }, [projectId, retry])

  const money = summary && new Intl.NumberFormat("ru-RU", { style: "currency", currency: summary.currency || "RUB" })
  const metrics = summary ? [
    { label: "Получено от клиента", value: summary.received },
    { label: "Оплачено расходов", value: summary.spent },
    { label: "Осталось получить", value: summary.receivable },
    { label: "Осталось оплатить по счетам", value: summary.payable },
  ] : []

  return (
    <Card id="order-finances" className="scroll-mt-24 border-t-2 border-t-primary/60">
      <CardHeader>
        <CardTitle>Оплаты и обязательства</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed && (
          <div className="space-y-2" role="alert">
            <p className="text-sm text-destructive">Не удалось загрузить финансы заказа.</p>
            <Button size="sm" variant="outline" onClick={() => { setFailed(false); setRetry(retry + 1) }}>Повторить</Button>
          </div>
        )}
        {!failed && !summary && <p role="status" className="text-sm text-muted-foreground">Загружаем оплаты и обязательства…</p>}
        {summary && money && (
          <>
            <p className="text-sm text-muted-foreground">Сумма договора <strong className="text-foreground">{money.format(summary.contractAmount)}</strong></p>
            <dl className="grid gap-3 sm:grid-cols-2">
              {metrics.map(({ label, value }) => (
                <div key={label} className="min-w-0 rounded-lg border bg-card p-3">
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="mt-1 signature-number break-words text-lg font-semibold tabular-nums">{money.format(value)}</dd>
                </div>
              ))}
            </dl>
            {summary.overpayment > 0 && <p className="text-sm text-muted-foreground">Переплата отдельно: {money.format(summary.overpayment)}</p>}
            {!!summary.invoicePaymentMismatches?.length && <p className="text-sm text-destructive">Отметки оплаты счетов не совпадают с проводками: {summary.invoicePaymentMismatches.length}. Требуется сверка.</p>}
            <p className="text-sm text-muted-foreground">Поступления за вычетом оплат <strong className="text-foreground">{money.format(summary.cashResult)}</strong></p>
            <section aria-label="Результат по заказу" className="rounded-lg border p-3">
              <p className="text-sm text-muted-foreground">Результат с учётом выполненных работ и расходов</p>
              <p className="mt-1 signature-number break-words text-lg font-semibold tabular-nums">{money.format(summary.result.profit)}</p>
              <p className="text-sm text-muted-foreground">Маржа {summary.result.margin}% · Затраты {money.format(summary.result.expense)}</p>
              {summary.result.warehouseIssues.length > 0 && (
                <details className="mt-2 border-t pt-2 text-sm">
                  <summary className="cursor-pointer font-medium">Списано со склада · {money.format(summary.result.expenseBreakdown.warehouseMaterials)}</summary>
                  <ul className="divide-y">
                    {summary.result.warehouseIssues.map((issue) => (
                      <li key={issue.id} className="flex flex-wrap justify-between gap-2 py-2">
                        <Link className="underline underline-offset-4" href={`/procurement/warehouse/${issue.warehouseItemId}`}>
                          {issue.name} · {issue.quantity.toLocaleString("ru-RU")} {issue.unit}
                        </Link>
                        <span className="tabular-nums">{issue.unitCost === null ? "Стоимость не указана" : money.format(issue.amount)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
            <details className="border-t pt-2">
              <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Подтверждающие операции и счета</summary>
              {!summary.operations.length && !summary.bills.length && <p className="text-sm text-muted-foreground">По заказу пока нет операций и открытых счетов.</p>}
              <ul className="divide-y">
                {summary.bills.map((bill) => (
                  <li key={bill.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                    <Link className="underline underline-offset-4" href={`/procurement/invoices/${bill.id}`}>
                      Счёт {bill.number} · {bill.partner}
                    </Link>
                    <span className="tabular-nums">{money.format(bill.outstanding)} к оплате</span>
                  </li>
                ))}
                {summary.operations.map((operation) => (
                  <li key={operation.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                    <Link className="underline underline-offset-4" href={`/finance/transactions/${operation.id}`}>
                      {formatTransactionDescription(operation.description) || (operation.type === "income" ? "Поступление" : "Расход")} · {new Date(operation.date).toLocaleDateString("ru-RU")}
                    </Link>
                    <span className="tabular-nums">{money.format(operation.type === "income" ? operation.amount : -operation.amount)}</span>
                  </li>
                ))}
              </ul>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  )
}
