"use client"
export const dynamic = "force-dynamic"

import { useState, useEffect, useCallback, useRef } from "react"
import { useParams } from "next/navigation"
import Link from "next/link"
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react"

import { warehouseApi, ApiClientError } from "@/lib/api/warehouse"
import { useMe } from "@/components/layout/use-me"
import type { WarehouseItemDetail, WarehouseTransactionType } from "@/lib/api/types"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

const TYPE_LABELS: Record<WarehouseTransactionType, string> = {
  in: "Приём",
  out: "Расход",
  reserve: "Резерв",
  release: "Разрезерв",
};

export default function WarehouseDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { me, loading: meLoading } = useMe()
  const canOperateWarehouse = !!me?.roleCodes?.some(role => ["admin", "director", "supply", "storekeeper", "technologist"].includes(role))

  const canAddress = !meLoading && !!me?.roleCodes?.some(role => ["admin","director","supply","storekeeper"].includes(role))
  const [addressMode,setAddressMode] = useState<"reserve"|"out">("reserve")
  const [productionId,setProductionId] = useState("")
  const [bomItemId,setBomItemId] = useState("")
  const [addressQty,setAddressQty] = useState("1")
  const [reason,setReason] = useState("")
  const addressKey = useRef<string|null>(null)
  const [addressSuccess,setAddressSuccess] = useState(false)
  const [item, setItem] = useState<WarehouseItemDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [txType, setTxType] = useState<WarehouseTransactionType>("in")
  const [txQty, setTxQty] = useState("1")
  const [txNotes, setTxNotes] = useState("")
  const txAttemptKey = useRef<string | null>(null)

  const fetchItem = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await warehouseApi.getItem(id)
      setItem(res.data)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить позицию.")
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    fetchItem()
  }, [fetchItem])

  const handleApply = async () => {
    setBusy(true)
    setError(null)
    try {
      // Reuse one key for retries of the same logical operation; a changed form gets a new key.
      const idempotencyKey = txAttemptKey.current ?? crypto.randomUUID()
      txAttemptKey.current = idempotencyKey
      await warehouseApi.applyTransaction(id, {
        type: txType,
        quantity: Number(txQty),
        notes: txNotes.trim() || undefined,
        idempotencyKey,
      })
      txAttemptKey.current = null
      setTxQty("1")
      setTxNotes("")
      await fetchItem()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Операция не удалась.")
    } finally {
      setBusy(false)
    }
  }

  async function applyAddressed(){
    if(!canAddress || busy || !productionId.trim() || !bomItemId.trim() || !reason.trim() || !Number.isFinite(Number(addressQty)) || Number(addressQty)<=0)return
    setBusy(true);setError(null);setAddressSuccess(false)
    const idempotencyKey=addressKey.current??crypto.randomUUID()
    addressKey.current=idempotencyKey
    try{
      if(addressMode==="reserve"){
        const response=await fetch("/api/productions/"+encodeURIComponent(productionId.trim())+"/reserve",{
          method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({warehouseItemId:id,bomItemId:bomItemId.trim(),quantity:Number(addressQty),reason:reason.trim(),idempotencyKey})
        })
        if(!response.ok){const body=await response.json();throw new Error(body.message||body.error||"Резерв отклонён.")}
      }else{
        await warehouseApi.applyTransaction(id,{type:"out",quantity:Number(addressQty),productionId:productionId.trim(),bomItemId:bomItemId.trim(),notes:reason.trim(),idempotencyKey})
      }
      addressKey.current=null
      setAddressSuccess(true)
      await fetchItem()
    }catch(err){setError(err instanceof Error?err.message:"Адресная операция отклонена.")}
    finally{setBusy(false)}
  }
  function changeAddress(){addressKey.current=null;setAddressSuccess(false)}

  if (loading) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6 flex items-center py-12">
        <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
        <span role="status" className="ml-2 text-muted-foreground">Загрузка...</span>
      </div>
    )
  }

  if (error && !item) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-4">
        <BackLink />
        <p className="text-destructive">{error}</p>
        <Button variant="outline" onClick={fetchItem}>
          <RefreshCwIcon className="size-4" /> Повторить
        </Button>
      </div>
    )
  }

  if (!item) return null

  const isLow = item.availableQty <= item.minQuantity

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <BackLink />

      <div className="flex items-center gap-3">
        <h1 className="signature-heading break-words text-2xl sm:text-3xl">{item.name}</h1>
        {isLow && (
          <Badge variant="outline" className="text-warning border-warning/40">
            Низкий остаток
          </Badge>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Остатки</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
          <Stat label="Всего" value={`${item.quantity} ${item.unit}`} />
          <Stat label="Резерв" value={`${item.reservedQty}`} />
          <Stat label="Доступно" value={`${item.availableQty}`} highlight />
          <Stat label="Минимум" value={`${item.minQuantity}`} />
          <Stat label="Артикул" value={item.article || "—"} />
          <Stat label="Категория" value={item.category || "—"} />
          <Stat label="Место" value={item.location || "—"} />
        </CardContent>
      </Card>

      {/* Transaction form: role-restricted on the server; hide it from read-only roles. */}
      {!meLoading && canOperateWarehouse && <Card>
        <CardHeader>
          <CardTitle className="text-base">Операция</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1.5 w-44">
            <Label htmlFor="warehouse-operation-type">Тип</Label>
            <Select value={txType} onValueChange={(v) => { txAttemptKey.current = null; if (v) setTxType(v as WarehouseTransactionType) }} items={TYPE_LABELS}>
              <SelectTrigger id="warehouse-operation-type" aria-label="Тип операции">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(TYPE_LABELS) as WarehouseTransactionType[]).map((t) => (
                  <SelectItem key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5 w-28">
            <Label htmlFor="qty">Количество</Label>
            <Input id="qty" type="number" min="0" value={txQty} onChange={(e) => { txAttemptKey.current = null; setTxQty(e.target.value) }} />
          </div>
          <div className="flex flex-col gap-1.5 flex-1 min-w-[180px]">
            <Label htmlFor="notes">Комментарий</Label>
            <Input id="notes" value={txNotes} onChange={(e) => { txAttemptKey.current = null; setTxNotes(e.target.value) }} />
          </div>
          <Button onClick={handleApply} disabled={busy}>
            Применить
          </Button>
        </CardContent>
      </Card>}

      {canAddress && <Card>
        <CardHeader><CardTitle className="text-base">Материалы на производственный наряд</CardTitle></CardHeader>
        <CardContent>
          <form className="space-y-3" onSubmit={e=>{e.preventDefault();void applyAddressed()}}>
            <p className="text-sm text-muted-foreground">Введите идентификаторы наряда и строки спецификации из задания на выдачу. Сервер проверит соответствие материала, состояние наряда и доступный резерв.</p>
            <label className="block text-sm">Адресная операция
              <select className="block w-full rounded border bg-background p-2" value={addressMode} disabled={busy} onChange={e=>{changeAddress();setAddressMode(e.target.value as "reserve"|"out")}}>
                <option value="reserve">Резерв на наряд</option><option value="out">Выдача на наряд</option>
              </select>
            </label>
            <label className="block text-sm">Идентификатор наряда<Input required value={productionId} disabled={busy} onChange={e=>{changeAddress();setProductionId(e.target.value)}}/></label>
            <label className="block text-sm">Идентификатор строки спецификации<Input required value={bomItemId} disabled={busy} onChange={e=>{changeAddress();setBomItemId(e.target.value)}}/></label>
            <label className="block text-sm">Адресное количество<Input required type="number" min="0.000001" step="0.000001" value={addressQty} disabled={busy} onChange={e=>{changeAddress();setAddressQty(e.target.value)}}/></label>
            <label className="block text-sm">Основание операции<Input required value={reason} disabled={busy} onChange={e=>{changeAddress();setReason(e.target.value)}}/></label>
            <Button type="submit" disabled={busy||addressSuccess||!productionId.trim()||!bomItemId.trim()||!reason.trim()||!Number.isFinite(Number(addressQty))||Number(addressQty)<=0}>Выполнить адресную операцию</Button>
            {addressSuccess&&<p role="status">Адресная операция выполнена.</p>}
          </form>
        </CardContent>
      </Card>}

      {/* History */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">История операций</CardTitle>
        </CardHeader>
        <CardContent>
          {(!item.transactions || item.transactions.length === 0) ? (
            <p className="text-muted-foreground text-sm">Нет операций</p>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Дата</TableHead>
                    <TableHead>Тип</TableHead>
                    <TableHead>Кол-во</TableHead>
                    <TableHead>Комментарий</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {item.transactions.map((tx) => (
                    <TableRow key={tx.id}>
                      <TableCell>{new Date(tx.createdAt).toLocaleString("ru-RU")}</TableCell>
                      <TableCell>
                        <Badge variant="secondary">{TYPE_LABELS[tx.type as WarehouseTransactionType] ?? tx.type}</Badge>
                      </TableCell>
                      <TableCell className="font-medium">{tx.quantity}</TableCell>
                      <TableCell>{tx.notes || "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div>
      <div className="text-muted-foreground">{label}</div>
      <div className={`text-lg font-medium ${highlight ? "text-primary" : ""}`}>{value}</div>
    </div>
  )
}

function BackLink() {
  return (
    <Link
      href="/procurement/warehouse"
      className="inline-flex items-center text-sm text-muted-foreground hover:text-primary"
    >
      <ArrowLeftIcon className="size-4 mr-1" /> К списку позиций
    </Link>
  )
}
