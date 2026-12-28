"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { FileCheck, Loader2, Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { acceptanceActsApi, ApiClientError } from "@/lib/api/acceptance-act"
import { useMe } from "@/components/layout/use-me"
import type { AcceptanceActData, AcceptanceSignMethod } from "@/lib/api/types"

interface AcceptanceActCardProps {
  projectId: string
  /** Тип контрагента: "company" → юрлицо (менеджер), иначе физлицо (монтажник). */
  contactType?: string | null
  canManage?: boolean
  onUpdate?: () => void
}

const SIGNER_TYPE_LABEL: Record<string, string> = {
  individual: "Физлицо — подписывает монтажник на объекте",
  legal: "Юрлицо — подписывает менеджер (ЭДО/бумага)",
}

function pendingActKey(projectId: string, actorId: string) {
  return `crm:acceptance-act:create:${actorId}:${projectId}`
}

function getPendingActRequest(
  projectId: string,
  actorId: string
): string {
  const key = pendingActKey(projectId, actorId)
  const existing = localStorage.getItem(key)
  if (existing) return existing
  const requestId = crypto.randomUUID()
  localStorage.setItem(key, requestId)
  return requestId
}

function clearPendingActRequest(
  projectId: string,
  actorId: string
) {
  localStorage.removeItem(pendingActKey(projectId, actorId))
}

export function AcceptanceActCard({ projectId, contactType, canManage = true, onUpdate }: AcceptanceActCardProps) {
  const { me } = useMe()
  const [acts, setActs] = useState<AcceptanceActData[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const act = acts.find(a => a.id === selectedId) ?? acts[0] ?? null
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [signOpen, setSignOpen] = useState(false)
  const [signMethod, setSignMethod] = useState<AcceptanceSignMethod>("paper")
  const [signing, setSigning] = useState(false)

  const expectedSignerType = contactType === "company" ? "legal" : "individual"

  const fetchAct = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await acceptanceActsApi.listAcceptanceActs(projectId)
      setActs(response.data)
      setSelectedId(previous =>
        response.data.some(a => a.id === previous)
          ? previous
          : response.data[0]?.id ?? null
      )
    } catch {
      setError("Не удалось загрузить акт приёмки")
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    fetchAct()
  }, [fetchAct])

  const handleCreate = async () => {
    if (creatingRef.current) return
    creatingRef.current = true
    setCreating(true)
    setError(null)
    try {
      if (!me?.id) {
        throw new Error('Пользователь не определён')
      }
      const pending = localStorage.getItem(
        pendingActKey(projectId, me.id)
      )
      const response = acts.length === 0 && !pending
        ? await acceptanceActsApi.createAcceptanceAct(projectId)
        : await acceptanceActsApi
            .createAdditionalAcceptanceAct(
              projectId,
              getPendingActRequest(projectId, me.id)
            )
      setActs(previous => [
        ...previous.filter(a => a.id !== response.data.id),
        response.data
      ].sort((a, b) => a.number - b.number))
      setSelectedId(response.data.id)
      clearPendingActRequest(projectId, me.id)
      onUpdate?.()
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        setError("Не удалось создать акт приёмки")
      }
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  const handleSign = async () => {
    if (!act) return
    setSigning(true)
    setError(null)
    try {
      const response = await acceptanceActsApi.signAcceptanceAct(act.id, {
        signedById: me?.id || "system",
        signMethod,
      })
      setActs(previous => previous.map(a =>
        a.id === response.data.id ? response.data : a
      ))
      setSignOpen(false)
      onUpdate?.()
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message)
      } else {
        setError("Не удалось подписать акт")
      }
    } finally {
      setSigning(false)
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
        <Button variant="outline" size="sm" className="mt-2" onClick={fetchAct}>
          Попробовать снова
        </Button>
      </div>
    )
  }

  // Акт ещё не создан
  if (!act) {
    return (
      <div className="text-center py-6">
        <FileCheck className="size-8 mx-auto text-muted-foreground mb-2" />
        <p className="text-muted-foreground">Акт приёмки не создан</p>
        <p className="text-xs text-muted-foreground mt-1 mb-3">
          {SIGNER_TYPE_LABEL[expectedSignerType]}
        </p>
        {canManage&&<Button size="sm" disabled={creating} onClick={handleCreate}>
          Создать акт приёмки
        </Button>}
      </div>
    )
  }

  const isSigned = act.status === "signed"

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {acts.map(item => (
          <Button
            key={item.id}
            size="sm"
            variant={act.id === item.id ? "default" : "outline"}
            disabled={signing || creating || signOpen}
            onClick={() => {
              setSelectedId(item.id)
              setSignMethod(item.signMethod ?? "paper")
            }}
          >
            Акт №{item.number}
            {" — "}
            {item.status === "signed" ? "Подписан" : "Черновик"}
          </Button>
        ))}
        {canManage && (
          <Button
            size="sm"
            variant="outline"
            disabled={creating || signing || signOpen}
            onClick={handleCreate}
          >
            {creating ? "Создаём..." : "Добавить акт"}
          </Button>
        )}
      </div>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium">Акт #{act.number}</span>
          <Badge variant={isSigned ? "secondary" : "outline"}>
            {isSigned ? "Подписан" : "Черновик"}
          </Badge>
          {act.signerType && (
            <Badge variant="outline">
              {act.signerType === "legal" ? "Юрлицо" : "Физлицо"}
            </Badge>
          )}
        </div>
        {!isSigned && canManage && (
          <Dialog open={signOpen} onOpenChange={setSignOpen}>
            <DialogTrigger
              render={
                <Button size="sm" className="bg-green-600 hover:bg-green-700">
                  <Check className="size-3 mr-1" />
                  Подписать акт
                </Button>
              }
            />
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Подписать акт приёмки</DialogTitle>
                <DialogDescription>
                  {SIGNER_TYPE_LABEL[act.signerType || expectedSignerType]}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-2 py-2">
                <label className="text-sm font-medium">Способ подписи</label>
                <Select value={signMethod} onValueChange={(v) => setSignMethod((v ?? "paper") as AcceptanceSignMethod)} items={{ paper: "Бумага", edo: "ЭДО" }}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="paper">Бумага</SelectItem>
                    <SelectItem value="edo">ЭДО</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setSignOpen(false)}>
                  Отмена
                </Button>
                <Button onClick={handleSign} disabled={signing} className="bg-green-600 hover:bg-green-700">
                  {signing ? "Подписываем..." : "Подписать"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>

      <div className="flex items-center gap-4 text-sm text-muted-foreground">
        {isSigned && act.signedAt && (
          <span>Подписан: {new Date(act.signedAt).toLocaleDateString("ru-RU")}</span>
        )}
        {act.signMethod && (
          <span>Способ: {act.signMethod === "edo" ? "ЭДО" : "Бумага"}</span>
        )}
        {act.SignedBy && <span>Подписал: {act.SignedBy.name}</span>}
      </div>

      {act.notes && <p className="text-xs text-muted-foreground">{act.notes}</p>}

      {!isSigned && (
        <p className="text-xs text-muted-foreground">
          {SIGNER_TYPE_LABEL[act.signerType || expectedSignerType]}
        </p>
      )}
    </div>
  )
}
