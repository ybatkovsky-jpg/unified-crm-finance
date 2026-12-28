"use client"

import { useState, useEffect, useCallback } from "react"
import { useMe } from "@/components/layout/use-me"
import { Gift, Loader2, Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { designerBonusesApi, ApiClientError } from "@/lib/api/designer-bonus"
import { financeRecognitionApi } from "@/lib/api/finance-recognition"
import type { DesignerBonusData } from "@/lib/api/types"

interface DesignerBonusCardProps {
  projectId: string
  onUpdate?: () => void
}

function formatRub(n: number): string {
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(n)
}

export function DesignerBonusCard({ projectId, onUpdate }: DesignerBonusCardProps) {
  const {me,isAdmin,isDirector}=useMe()
  const canWrite=isAdmin||isDirector||!!me?.roleCodes?.includes('accountant')
  const [bonus, setBonus] = useState<DesignerBonusData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [setupOpen, setSetupOpen] = useState(false)
  const [percent, setPercent] = useState("10")
  const [saving, setSaving] = useState(false)
  const [marking, setMarking] = useState(false)
  const [earning, setEarning] = useState(false)
  const [earned, setEarned] = useState(false)

  const fetchBonus = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await designerBonusesApi.getDesignerBonus(projectId)
      setBonus(response.data)
      if (response.data) setPercent(String(Math.round(response.data.percent * 100)))
      if (response.data) {
        const liabilities = await financeRecognitionApi.listPerformerLiabilities(projectId)
        setEarned(liabilities.data.some(l => l.costEvent.sourceType === "DESIGNER_BONUS_EARNED" && l.costEvent.sourceId === `designer-bonus:${response.data!.id}`))
      } else setEarned(false)
    } catch (err) {
      console.error("Failed to fetch designer bonus:", err)
      setError("Не удалось загрузить бонус дизайнеру")
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    fetchBonus()
  }, [fetchBonus])

  const handleSetup = async () => {
    if(!canWrite||saving)return
    const parsed=Number(percent)
    if(!percent.trim()||!Number.isFinite(parsed)||parsed<0||parsed>100){setError('Укажите процент от 0 до 100');return}
    setSaving(true)
    setError(null)
    try {
      const response = await designerBonusesApi.upsertDesignerBonus(projectId, {
        percent: parsed / 100,
      })
      setBonus(response.data)
      setSetupOpen(false)
      onUpdate?.()
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        setError("Не удалось сохранить бонус")
      }
    } finally {
      setSaving(false)
    }
  }

  const handleMarkPaid = async () => {
    if (!bonus||!canWrite||marking||bonus.status==='paid') return
    setMarking(true)
    setError(null)
    try {
      const response = await designerBonusesApi.markPaid(bonus.id)
      setBonus(response.data)
      setEarned(true)
      onUpdate?.()
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        setError("Не удалось отметить выплату")
      }
    } finally {
      setMarking(false)
    }
  }

  const handleEarn = async () => {
    if (!bonus || !canWrite || earning || bonus.status === 'paid') return
    setEarning(true)
    setError(null)
    try {
      const response = await designerBonusesApi.earn(bonus.id)
      setBonus(response.data)
      setEarned(true)
      onUpdate?.()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось зафиксировать заработанный бонус")
    } finally {
      setEarning(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-6">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="text-center py-6">
        <p className="text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={fetchBonus}>
          Попробовать снова
        </Button>
      </div>
    )
  }

  // Бонус не заведён
  if (!bonus) {
    return (
      <div className="text-center py-6">
        <Gift className="size-8 mx-auto text-muted-foreground mb-2" />
        <p className="text-muted-foreground">Бонус дизайнеру не заведён</p>
        <p className="text-xs text-muted-foreground mt-1 mb-3">
          По умолчанию 10% от суммы договора
        </p>
        {canWrite && <Dialog open={setupOpen} onOpenChange={setSetupOpen}>
          <DialogTrigger render={<Button size="sm">Завести бонус</Button>} />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Бонус дизайнеру</DialogTitle>
              <DialogDescription>
                Процент от суммы договора. Сумма рассчитается автоматически.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2 py-2">
              <Label htmlFor="bonus-percent">Процент, %</Label>
              <Input
                id="bonus-percent"
                type="number"
                min="0"
                max="100"
                step="1"
                value={percent}
                onChange={(e) => setPercent(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setSetupOpen(false)}>Отмена</Button>
              <Button onClick={handleSetup} disabled={saving}>
                {saving ? "Сохранение..." : "Сохранить"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>}
      </div>
    )
  }

  const isPaid = bonus.status === "paid"

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium">{formatRub(Number(bonus.amount))}</span>
          <Badge variant={isPaid ? "secondary" : "outline"}>
            {isPaid ? "Выплачен" : earned ? "Заработан · ожидает выплаты" : "Ожидает выполнения условий"}
          </Badge>
        </div>
        {!isPaid && canWrite && earned && (
          <Button size="sm" onClick={handleMarkPaid} disabled={marking}>
            <Check className="size-3 mr-1" />
            {marking ? "..." : "Отметить выплаченным"}
          </Button>
        )}
        {!isPaid && canWrite && !earned && (
          <Button size="sm" onClick={handleEarn} disabled={earning}>
            <Check className="size-3 mr-1" />
            {earning ? "..." : "Зафиксировать заработанный бонус"}
          </Button>
        )}
      </div>

      <div className="flex items-center gap-4 text-sm text-muted-foreground">
        <span>{Math.round(bonus.percent * 100)}% от договора</span>
        {bonus.Designer && <span>Дизайнер: {bonus.Designer.name}</span>}
        {isPaid && bonus.paidAt && (
          <span>Выплачен: {new Date(bonus.paidAt).toLocaleDateString("ru-RU")}</span>
        )}
      </div>

      {bonus.notes && <p className="text-xs text-muted-foreground">{bonus.notes}</p>}
    </div>
  )
}
