"use client"

import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { acceptanceActsApi } from "@/lib/api/acceptance-act"
import {
  financeRecognitionApi,
  type AcceptanceAllocationData,
  type ContractObligationData,
  type RevenueRecognitionData,
} from "@/lib/api/finance-recognition"
import type { AcceptanceActData } from "@/lib/api/types"

interface Props {
  projectId: string
  canRecord: boolean
  onUpdate?: () => void
}

function rublesToKopecks(value: string): string | null {
  const text = value.trim().replace(",", ".")
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ""] = text.split(".")
  const kopecks = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"))
  return kopecks > 0n ? kopecks.toString() : null
}

function formatKopecks(value: string): string {
  const kopecks = BigInt(value)
  const n = Number(kopecks)
  if (!Number.isSafeInteger(n)) return `${value} коп.`
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", minimumFractionDigits: 2 }).format(n / 100)
}

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

export function FinanceRecognitionCard({ projectId, canRecord, onUpdate }: Props) {
  const [obligations, setObligations] = useState<ContractObligationData[]>([])
  const [allocations, setAllocations] = useState<AcceptanceAllocationData[]>([])
  const [revenues, setRevenues] = useState<RevenueRecognitionData[]>([])
  const [acts, setActs] = useState<AcceptanceActData[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState("")
  const [title, setTitle] = useState("")
  const [obligationAmount, setObligationAmount] = useState("")
  const [allocActId, setAllocActId] = useState("")
  const [allocObligationId, setAllocObligationId] = useState("")
  const [allocAmount, setAllocAmount] = useState("")
  const [allocDescription, setAllocDescription] = useState("")
  const [reversingId, setReversingId] = useState<string | null>(null)
  const [reverseReason, setReverseReason] = useState("")

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [obs, als, revs, actList] = await Promise.all([
        financeRecognitionApi.listObligations(projectId),
        financeRecognitionApi.listAllocations(projectId),
        financeRecognitionApi.listRevenueRecognitions(projectId),
        acceptanceActsApi.listAcceptanceActs(projectId),
      ])
      setObligations(obs.data); setAllocations(als.data); setRevenues(revs.data); setActs(actList.data)
      setAllocActId(prev => actList.data.some(a => a.id === prev) ? prev : (actList.data.find(a => a.status === "draft")?.id ?? ""))
      setAllocObligationId(prev => obs.data.some(o => o.id === prev) ? prev : (obs.data.find(o => o.status === "OPEN")?.id ?? ""))
    } catch (e) { setError(message(e, "Не удалось загрузить финансовые данные заказа.")) }
    finally { setLoading(false) }
  }, [projectId])

  useEffect(() => { load() }, [load])

  const run = async (fn: () => Promise<unknown>, success?: () => void) => {
    setBusy(true); setError(null)
    try { await fn(); success?.(); await load(); onUpdate?.() }
    catch (e) { setError(message(e, "Не удалось выполнить финансовую операцию.")) }
    finally { setBusy(false) }
  }

  const submitObligation = () => run(async () => {
    const amountKopecks = rublesToKopecks(obligationAmount)
    if (!amountKopecks) throw new Error("Введите положительную сумму в рублях (до двух знаков после запятой).")
    await financeRecognitionApi.createObligation(projectId, { code: code.trim(), title: title.trim() || null, amountKopecks })
  }, () => { setCode(""); setTitle(""); setObligationAmount("") })

  const submitAllocation = () => run(async () => {
    const amountKopecks = rublesToKopecks(allocAmount)
    if (!allocActId || !allocObligationId || !amountKopecks) throw new Error("Выберите черновик акта, обязательство и укажите сумму.")
    await financeRecognitionApi.createAllocation(projectId, {
      acceptanceActId: allocActId, obligationId: allocObligationId, amountKopecks,
      scopeDescription: allocDescription.trim() || null,
    })
  }, () => { setAllocAmount(""); setAllocDescription("") })

  const submitReversal = (originalId: string) => run(async () => {
    if (!reverseReason.trim()) throw new Error("Укажите причину сторнирования.")
    await financeRecognitionApi.reverseRevenue(originalId, `ui-${crypto.randomUUID()}`, reverseReason.trim())
  }, () => { setReversingId(null); setReverseReason("") })

  const reversedOriginalIds = new Set(revenues.filter(r => r.entryType === "REVERSAL" && r.reversalOfId).map(r => r.reversalOfId!))
  const netKopecks = revenues.reduce((sum, r) => sum + BigInt(r.amountKopecks), 0n)
  const draftActs = acts.filter(a => a.status === "draft")
  const openObligations = obligations.filter(o => o.status === "OPEN")

  return (
    <div className="space-y-5">
      {error && <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</div>}
      {loading ? <p className="text-sm text-muted-foreground">Загрузка финансовых данных…</p> : (
        <>
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">Обязательства по договору</h3>
              <span className="text-sm text-muted-foreground">Признано выручки: {formatKopecks(netKopecks.toString())}</span>
            </div>
            {obligations.length === 0 ? <p className="text-sm text-muted-foreground">Обязательства не созданы. Без них финансовое признание по актам не активируется.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 pr-3">Код</th><th className="pr-3">Название</th><th className="pr-3">Сумма</th><th>Статус</th></tr></thead>
                  <tbody>{obligations.map(o => <tr key={o.id} className="border-b last:border-0"><td className="py-1 pr-3 font-mono">{o.code}</td><td className="pr-3">{o.title || "—"}</td><td className="pr-3 whitespace-nowrap">{formatKopecks(o.amountKopecks)}</td><td>{o.status}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {canRecord && (
              <div className="grid gap-2 rounded-md border p-3 md:grid-cols-4">
                <Input placeholder="Код (например OB-1)" value={code} onChange={e => setCode(e.target.value)} />
                <Input placeholder="Название" value={title} onChange={e => setTitle(e.target.value)} />
                <Input placeholder="Сумма, ₽" inputMode="decimal" value={obligationAmount} onChange={e => setObligationAmount(e.target.value)} />
                <Button disabled={busy || !code.trim() || !obligationAmount.trim()} onClick={submitObligation}>Добавить обязательство</Button>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="font-medium">Распределение по актам</h3>
            {allocations.length === 0 ? <p className="text-sm text-muted-foreground">Распределений нет. Акт без распределения подписывается в legacy-режиме без проводок.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 pr-3">Акт</th><th className="pr-3">Обязательство</th><th className="pr-3">Распределено</th><th>Признано</th></tr></thead>
                  <tbody>{allocations.map(a => <tr key={a.id} className="border-b last:border-0"><td className="py-1 pr-3">№{a.acceptanceAct?.number ?? "?"} · {a.acceptanceAct?.status || "?"}</td><td className="pr-3 font-mono">{a.obligation?.code || a.obligationId}</td><td className="pr-3 whitespace-nowrap">{formatKopecks(a.amountKopecks)}</td><td>{formatKopecks(a.recognizedKopecks)}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {canRecord && draftActs.length > 0 && openObligations.length > 0 && (
              <div className="grid gap-2 rounded-md border p-3 md:grid-cols-5">
                <select className="rounded-md border bg-background px-2 py-1.5 text-sm" aria-label="Черновик акта" value={allocActId} onChange={e => setAllocActId(e.target.value)}>
                  {draftActs.map(a => <option key={a.id} value={a.id}>Акт №{a.number}</option>)}
                </select>
                <select className="rounded-md border bg-background px-2 py-1.5 text-sm" aria-label="Обязательство" value={allocObligationId} onChange={e => setAllocObligationId(e.target.value)}>
                  {openObligations.map(o => <option key={o.id} value={o.id}>{o.code} · {formatKopecks(o.amountKopecks)}</option>)}
                </select>
                <Input placeholder="Сумма, ₽" inputMode="decimal" value={allocAmount} onChange={e => setAllocAmount(e.target.value)} />
                <Input placeholder="Описание (необязательно)" value={allocDescription} onChange={e => setAllocDescription(e.target.value)} />
                <Button disabled={busy || !allocAmount.trim()} onClick={submitAllocation}>Распределить</Button>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="font-medium">Признание выручки</h3>
            {revenues.length === 0 ? <p className="text-sm text-muted-foreground">Проводок признания нет. Выручка появится атомарно при подписании акта, для которого создано распределение.</p> : (
              <div className="space-y-1">
                {revenues.map(r => (
                  <div key={r.id} className="rounded-md border px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <span className="font-mono">{r.entryType === "REVERSAL" ? "Сторно" : "Признание"}</span>{" · "}
                        Акт {acts.find(a => a.id === r.acceptanceActId)?.number ? `№${acts.find(a => a.id === r.acceptanceActId)!.number}` : r.acceptanceActId.slice(0, 8)}{" · "}
                        <strong>{formatKopecks(r.amountKopecks)}</strong>{" · "}{r.businessDate} · период {r.periodKey}
                      </span>
                      {canRecord && r.entryType === "ORIGINAL" && !reversedOriginalIds.has(r.id) && reversingId !== r.id && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => { setReversingId(r.id); setReverseReason("") }}>Сторнировать</Button>
                      )}
                    </div>
                    {r.reasonCode && <div className="mt-1 text-xs text-muted-foreground">Причина: {r.reasonCode}</div>}
                    {reversingId === r.id && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Input className="min-w-60 flex-1" placeholder="Причина сторнирования" value={reverseReason} onChange={e => setReverseReason(e.target.value)} />
                        <Button size="sm" variant="destructive" disabled={busy || !reverseReason.trim()} onClick={() => submitReversal(r.id)}>Подтвердить сторно</Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setReversingId(null)}>Отмена</Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">Сторнирование создаёт обратную запись и не удаляет историю. Выручка, обязательства и распределения рассчитываются в копейках.</p>
          </section>
        </>
      )}
    </div>
  )
}
