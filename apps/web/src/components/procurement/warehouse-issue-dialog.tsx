"use client"

import { useState } from "react"
import { warehouseApi, ApiClientError } from "@/lib/api/warehouse"
import { productionsApi } from "@/lib/api/productions"
import type { ProductionData } from "@/lib/api/types"
import type { BOMItemData, WarehouseItemData } from "@/lib/api/types"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

export function WarehouseIssueDialog({ item, projectId, onIssued }: { item: BOMItemData; projectId:string; onIssued: () => void }) {
  const [open, setOpen] = useState(false)
  const [stock, setStock] = useState<WarehouseItemData[]>([])
  const [stockId, setStockId] = useState("")
  const [productionId,setProductionId]=useState("")
  const [productions,setProductions]=useState<ProductionData[]>([])
  const [quantity, setQuantity] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function load() {
    setBusy(true)
    setError("")
    setStock([])
    setStockId("")
    setProductionId("")
    setProductions([])
    setQuantity("")
    try {
      const [{data},{data:orders}]=await Promise.all([warehouseApi.getItems({search:item.article||item.name}),productionsApi.getProductions(projectId)])
      const eligible=orders.filter(p=>["active","completed"].includes(p.status)&&p.materialMode!=="partner_materials"&&p.materialsReceivedAt)
      setProductions(eligible)
      if(eligible.length===1)setProductionId(eligible[0].id)
      const matches = data.filter(row => row.unit === item.unit &&
        (item.article ? row.article === item.article : row.name === item.name))
      setStock(matches)
      setStockId(matches.length === 1 ? matches[0].id : "")
      if (!matches.length) setError("На складе нет совпадающей позиции по артикулу или наименованию и единице измерения.")
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить складские остатки.")
    } finally {
      setBusy(false)
    }
  }

  async function issue() {
    setBusy(true)
    setError("")
    try {
      await warehouseApi.applyTransaction(stockId, { type: "out", quantity: Number(quantity), bomItemId: item.id, productionId:productionId||undefined })
      setOpen(false)
      onIssued()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось списать материал.")
    } finally {
      setBusy(false)
    }
  }

  const selected = stock.find(row => row.id === stockId)
  const amount = Number(quantity)
  return (
    <Dialog open={open} onOpenChange={value => { setOpen(value); if (value) void load() }}>
      <DialogTrigger render={<Button type="button" size="xs" variant="outline" />}>
        Списать со склада
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Списать материал на заказ</DialogTitle>
          <DialogDescription>{item.name} · цена за {item.unit} по спецификации {Number(item.price).toLocaleString("ru-RU")}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void issue() }}>
          <label className="block space-y-1 text-sm">
            <span>Складская позиция</span>
            <select className="block w-full rounded-md border bg-background p-2" value={stockId} onChange={event => setStockId(event.target.value)} required disabled={busy}>
              <option value="">Выберите позицию</option>
              {stock.map(row => <option key={row.id} value={row.id}>{row.name} · {row.location || "Без ячейки"} · свободно {row.availableQty} · общий резерв {row.reservedQty} {row.unit}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>Производственный наряд</span>
            <select aria-label="Производственный наряд" className="block w-full rounded-md border bg-background p-2" value={productionId} onChange={event=>setProductionId(event.target.value)} disabled={busy}>
              <option value="">На заказ без наряда</option>
              {productions.map(p=><option key={p.id} value={p.id}>{p.title||p.id}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>Количество к списанию (свой резерв используется первым)</span>
            <Input type="number" step="any" min="0" max={selected?.quantity} required value={quantity} onChange={event => setQuantity(event.target.value)} disabled={busy} />
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={busy || !selected || amount <= 0 || amount > selected.quantity || Number(item.price) <= 0}>
            {busy ? "Подождите…" : "Подтвердить списание"}
          </Button>
          {Number(item.price) <= 0 && <p className="text-sm text-muted-foreground">Перед списанием укажите цену в спецификации.</p>}
        </form>
      </DialogContent>
    </Dialog>
  )
}
