"use client"

import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { acceptanceActsApi } from "@/lib/api/acceptance-act"
import {
  financeRecognitionApi,
  type AcceptanceAllocationData,
  type CostEventData,
  type ContractObligationData,
  type PerformerLiabilityData,
  type ProjectFinancialResultData,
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

function isCostReversible(e: CostEventData, events: CostEventData[]): boolean {
  if (e.entryType !== "ORIGINAL") return false
  if (events.some(x => x.entryType === "REVERSAL" && x.reversalOfId === e.id)) return false
  if (e.costRecognitions.some(r => r.entryType === "CORRECTION")) return false
  const reversedRecognitionIds = new Set(
    e.costRecognitions.filter(r => r.entryType === "REVERSAL" && r.reversalOfId).map(r => r.reversalOfId!)
  )
  return !e.costRecognitions.some(r =>
    r.entryType === "ORIGINAL" && !reversedRecognitionIds.has(r.id) &&
    (r.revenueRecognitionId !== null || (r.location === "WIP" && BigInt(r.amountKopecks) < 0n))
  )
}

export function FinanceRecognitionCard({ projectId, canRecord, onUpdate }: Props) {
  const [obligations, setObligations] = useState<ContractObligationData[]>([])
  const [allocations, setAllocations] = useState<AcceptanceAllocationData[]>([])
  const [revenues, setRevenues] = useState<RevenueRecognitionData[]>([])
  const [costEvents, setCostEvents] = useState<CostEventData[]>([])
  const [financialResult, setFinancialResult] = useState<ProjectFinancialResultData | null>(null)
  const [liabilities, setLiabilities] = useState<PerformerLiabilityData[]>([])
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
  const [costAllocationId, setCostAllocationId] = useState("")
  const [costClass, setCostClass] = useState("OTHER_APPROVED")
  const [costSourceType, setCostSourceType] = useState("OTHER_APPROVED")
  const [costSourceId, setCostSourceId] = useState("")
  const [costAmount, setCostAmount] = useState("")
  const [reversingCostId, setReversingCostId] = useState<string | null>(null)
  const [reverseCostReason, setReverseCostReason] = useState("")

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [obs, als, revs, costList, result, liabilityList, actList] = await Promise.all([
        financeRecognitionApi.listObligations(projectId),
        financeRecognitionApi.listAllocations(projectId),
        financeRecognitionApi.listRevenueRecognitions(projectId),
        financeRecognitionApi.listCostEvents(projectId),
        financeRecognitionApi.getFinancialResult(projectId),
        financeRecognitionApi.listPerformerLiabilities(projectId),
        acceptanceActsApi.listAcceptanceActs(projectId),
      ])
      setObligations(obs.data); setAllocations(als.data); setRevenues(revs.data); setActs(actList.data)
      setCostEvents(costList.data)
      setFinancialResult(result.data)
      setLiabilities(liabilityList.data)
      setAllocActId(prev => actList.data.some(a => a.id === prev) ? prev : (actList.data.find(a => a.status === "draft")?.id ?? ""))
      setAllocObligationId(prev => obs.data.some(o => o.id === prev) ? prev : (obs.data.find(o => o.status === "OPEN")?.id ?? ""))
      setCostAllocationId(prev => als.data.some(a => a.id === prev) ? prev : (als.data[0]?.id ?? ""))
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

  const submitCost = () => run(async () => {
    const amountKopecks = rublesToKopecks(costAmount)
    if (!costAllocationId || !costSourceId.trim() || !amountKopecks) throw new Error("Выберите распределение, укажите источник и положительную сумму затрат.")
    await financeRecognitionApi.recordCost(projectId, `ui-cost-${crypto.randomUUID()}`, {
      allocationId: costAllocationId, costClass, sourceType: costSourceType,
      sourceId: costSourceId.trim(), amountKopecks,
    })
  }, () => { setCostSourceId(""); setCostAmount("") })

  const submitCostReversal = (eventId: string) => run(async () => {
    if (!reverseCostReason.trim()) throw new Error("Укажите причину сторнирования затраты.")
    await financeRecognitionApi.reverseCostEvent(eventId, `ui-cost-reverse-${crypto.randomUUID()}`, reverseCostReason.trim())
  }, () => { setReversingCostId(null); setReverseCostReason("") })

  const reversedOriginalIds = new Set(revenues.filter(r => r.entryType === "REVERSAL" && r.reversalOfId).map(r => r.reversalOfId!))
  const correctedOriginalIds = new Set(revenues.filter(r => r.entryType === "CORRECTION" && r.correctionOfId).map(r => r.correctionOfId!))
  const correctedCostRevenueIds = new Set(costEvents.flatMap(event => event.costRecognitions)
    .filter(row => row.entryType === "CORRECTION" && row.revenueRecognitionId).map(row => row.revenueRecognitionId!))
  const netKopecks = revenues.reduce((sum, r) => sum + BigInt(r.amountKopecks), 0n)
  const draftActs = acts.filter(a => a.status === "draft")
  const openObligations = obligations.filter(o => o.status === "OPEN")

  return (
    <div className="space-y-5">
      {error && <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</div>}
      {loading ? <p className="text-sm text-muted-foreground">Загрузка финансовых данных…</p> : (
        <>
          {financialResult && (
            <div className="grid gap-2 rounded-md border bg-muted/30 p-3 text-sm sm:grid-cols-4">
              <div><div className="text-xs text-muted-foreground">Признанная выручка</div><strong>{formatKopecks(financialResult.recognizedRevenueKopecks)}</strong></div>
              <div><div className="text-xs text-muted-foreground">Себестоимость (COGS)</div><strong>{formatKopecks(financialResult.recognizedCostKopecks)}</strong></div>
              <div><div className="text-xs text-muted-foreground">Валовая прибыль</div><strong>{formatKopecks(financialResult.grossProfitKopecks)}</strong></div>
              <div><div className="text-xs text-muted-foreground">WIP / маржа</div><strong>{formatKopecks(financialResult.wipKopecks)}{financialResult.grossMarginBasisPoints !== null ? ` · ${(Number(financialResult.grossMarginBasisPoints) / 100).toFixed(2)}%` : " · —"}</strong></div>
            </div>
          )}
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
                        <span className="font-mono">{r.entryType === "REVERSAL" ? "Сторно" : r.entryType === "CORRECTION" ? "Корректировка" : "Признание"}</span>{" · "}
                        Акт {acts.find(a => a.id === r.acceptanceActId)?.number ? `№${acts.find(a => a.id === r.acceptanceActId)!.number}` : r.acceptanceActId.slice(0, 8)}{" · "}
                        <strong>{formatKopecks(r.amountKopecks)}</strong>{" · "}{r.businessDate} · период {r.periodKey}
                      </span>
                      {canRecord && r.entryType === "ORIGINAL" && !reversedOriginalIds.has(r.id) && !correctedOriginalIds.has(r.id) && !correctedCostRevenueIds.has(r.id) && reversingId !== r.id && (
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

          <section className="space-y-2">
            <h3 className="font-medium">Себестоимость и WIP</h3>
            {costEvents.length === 0 ? <p className="text-sm text-muted-foreground">Затрат нет. Затраты по черновику акта накапливаются в WIP; при подписании акта WIP автоматически списывается в COGS.</p> : (
              <div className="space-y-1">
                {costEvents.map(e => (
                  <div key={e.id} className="rounded-md border px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span><span className="font-mono">{e.costClass}</span>{" · "}{e.sourceType} / {e.sourceId} · <strong>{formatKopecks(e.amountKopecks)}</strong> · {e.businessDate}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">{e.costRecognitions.map(r => `${r.location}: ${formatKopecks(r.amountKopecks)}`).join(" · ")}</span>
                        {canRecord && isCostReversible(e, costEvents) && reversingCostId !== e.id && (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setReversingCostId(e.id); setReverseCostReason("") }}>Сторнировать затрату</Button>
                        )}
                      </div>
                    </div>
                    {reversingCostId === e.id && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Input className="min-w-60 flex-1" placeholder="Причина сторнирования затраты" value={reverseCostReason} onChange={ev => setReverseCostReason(ev.target.value)} />
                        <Button size="sm" variant="destructive" disabled={busy || !reverseCostReason.trim()} onClick={() => submitCostReversal(e.id)}>Подтвердить сторно затраты</Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setReversingCostId(null)}>Отмена</Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {canRecord && allocations.length > 0 && (
              <div className="grid gap-2 rounded-md border p-3 md:grid-cols-6">
                <select className="rounded-md border bg-background px-2 py-1.5 text-sm" aria-label="Распределение затрат" value={costAllocationId} onChange={e => setCostAllocationId(e.target.value)}>
                  {allocations.map(a => <option key={a.id} value={a.id}>Акт №{a.acceptanceAct?.number ?? "?"} · {a.obligation?.code || "—"}</option>)}
                </select>
                <select className="rounded-md border bg-background px-2 py-1.5 text-sm" aria-label="Класс затрат" value={costClass} onChange={e => setCostClass(e.target.value)}>
                  {["MATERIALS", "DELIVERY", "INSTALLATION", "DIRECT_LABOR", "OTHER_APPROVED"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <select className="rounded-md border bg-background px-2 py-1.5 text-sm" aria-label="Источник затрат" value={costSourceType} onChange={e => setCostSourceType(e.target.value)}>
                  {["OTHER_APPROVED", "MATERIAL_CONSUMPTION", "DELIVERY_PERFORMED", "INSTALLATION_PERFORMED", "DIRECT_LABOR_TIME"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input placeholder="ID источника" value={costSourceId} onChange={e => setCostSourceId(e.target.value)} />
                <Input placeholder="Сумма, ₽" inputMode="decimal" value={costAmount} onChange={e => setCostAmount(e.target.value)} />
                <Button disabled={busy || !costSourceId.trim() || !costAmount.trim()} onClick={submitCost}>Добавить затрату</Button>
              </div>
            )}
              <p className="text-xs text-muted-foreground">Ручное проведение фактических затрат. Доставка и монтаж с указанной стоимостью проводятся автоматически при единственном распределении; для нескольких распределений выберите распределение вручную.</p>
          </section>
          <section className="space-y-2">
            <h3 className="font-medium">Обязательства исполнителей</h3>
            {liabilities.length === 0 ? <p className="text-sm text-muted-foreground">Обязательств исполнителей нет.</p> : liabilities.map(l => (
              <div key={l.id} className="rounded-md border px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><span className="font-mono">{l.costEvent.sourceType}</span> / {l.costEvent.sourceId} · начислено <strong>{formatKopecks(l.amountKopecks)}</strong></span>
                  <span className="text-xs text-muted-foreground">остаток {formatKopecks(l.outstandingKopecks)} · {l.status}</span>
                </div>
                {l.ledgerRows.length > 0 && <div className="mt-1 text-xs text-muted-foreground">{l.ledgerRows.map(row => `${row.kind} ${formatKopecks(row.amountKopecks)} (${row.periodKey})`).join(" · ")}</div>}
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  )
}
