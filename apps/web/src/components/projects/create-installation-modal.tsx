"use client"

import { useEffect, useState } from "react"
import { Plus } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { installationsApi, ApiClientError } from "@/lib/api/installations"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { financeRecognitionApi, type AcceptanceAllocationData } from "@/lib/api/finance-recognition"

interface CreateInstallationModalProps {
  projectId: string
  onCreate?: (installation: any) => void
}

export function CreateInstallationModal({ projectId, onCreate }: CreateInstallationModalProps) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [plannedStartDate, setPlannedStartDate] = useState("")
  const [workerId,setWorkerId]=useState<string|null>(null)
  const [advancePercent, setAdvancePercent] = useState("30")
  const [advanceAmount, setAdvanceAmount] = useState("")
  const [cost, setCost] = useState("")
  const [costAllocationId, setCostAllocationId] = useState("")
  const [allocations, setAllocations] = useState<AcceptanceAllocationData[]>([])
  const [notes, setNotes] = useState("")

  const resetForm = () => {
    setPlannedStartDate("")
    setWorkerId(null)
    setAdvancePercent("30")
    setAdvanceAmount("")
    setCost("")
    setCostAllocationId("")
    setNotes("")
    setError(null)
  }

  const handleOpenChange = (isOpen: boolean) => {
    setOpen(isOpen)
    if (!isOpen) resetForm()
  }
  useEffect(() => {
    if (!open) return
    let active = true
    financeRecognitionApi.listAllocations(projectId)
      .then(r => { if (active) setAllocations(r.data) })
      .catch(() => { if (active) setAllocations([]) })
    return () => { active = false }
  }, [open, projectId])
  const allocationLabel = (a: AcceptanceAllocationData) => a.scopeDescription || `Акт №${a.acceptanceAct?.number ?? "—"} · ${a.obligation?.code ?? a.obligationId}`

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setLoading(true)

    try {
      const response = await installationsApi.createInstallation(projectId, {
        plannedStartDate: plannedStartDate || null,
        workerId:workerId||undefined,
        advancePercent: advancePercent ? parseFloat(advancePercent) : undefined,
        advanceAmount: advanceAmount ? parseFloat(advanceAmount) : undefined,
        cost: cost ? parseFloat(cost) : undefined,
        costAllocationId: costAllocationId || undefined,
        notes: notes || undefined,
      })

      onCreate?.(response.data)
      setOpen(false)
      resetForm()
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        console.error("Failed to create installation:", err)
        setError("Не удалось создать монтаж. Попробуйте снова.")
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <Plus className="size-4" />
        <span className="ml-1.5">Добавить заход</span>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[450px]">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Новый заход на монтаж</DialogTitle>
            <DialogDescription>
              Запланируйте заход и назначьте монтажника. Начало работ — после полной оплаты заказа либо подтверждённого исключения руководителя.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            {error && (
              <div className="text-sm text-destructive bg-destructive/10 p-2 rounded">
                {error}
              </div>
            )}

            <div className="grid gap-2">
              <Label htmlFor="installation-worker">Монтажник</Label>
              <EntitySearchSelect id="installation-worker" type="user" value={workerId} onValueChange={setWorkerId} placeholder="Выберите монтажника"/>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="plannedDate">Плановая дата</Label>
              <Input
                id="plannedDate"
                type="date"
                value={plannedStartDate}
                onChange={(e) => setPlannedStartDate(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="advancePercent">Аванс (%)</Label>
                <Input
                  id="advancePercent"
                  type="number"
                  value={advancePercent}
                  onChange={(e) => setAdvancePercent(e.target.value)}
                  placeholder="30"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="advanceAmount">Сумма аванса (₽)</Label>
                <Input
                  id="advanceAmount"
                  type="number"
                  value={advanceAmount}
                  onChange={(e) => setAdvanceAmount(e.target.value)}
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="cost">Стоимость монтажа (₽)</Label>
              <Input
                id="cost"
                type="number"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                placeholder="0.00"
              />
            </div>

            {allocations.length > 0 && (
              <div className="grid gap-2">
                <Label>Распределение затрат на монтаж</Label>
                <Select
                  value={costAllocationId || "__auto"}
                  onValueChange={(v) => v && setCostAllocationId(v === "__auto" ? "" : v)}
                  items={{ __auto: "Автоматически (только при одном распределении)", ...Object.fromEntries(allocations.map(a => [a.id, allocationLabel(a)])) }}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__auto">Автоматически (только при одном распределении)</SelectItem>
                    {allocations.map(a => <SelectItem key={a.id} value={a.id}>{allocationLabel(a)}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">При нескольких распределениях выберите, к какому акту отнести стоимость монтажа.</p>
              </div>
            )}

            <div className="grid gap-2">
              <Label htmlFor="notes">Заметки</Label>
              <Textarea
                id="notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Детали монтажа..."
                rows={3}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={loading}
            >
              Отмена
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? "Создание..." : "Создать"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
