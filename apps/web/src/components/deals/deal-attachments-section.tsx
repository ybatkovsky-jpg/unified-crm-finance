"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Download, FileText, Loader2, Pencil, Plus, Trash2, Upload } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { FilePreview, useFilePreview } from "@/components/shared/file-preview"
import {
  DEAL_ATTACHMENT_KINDS,
  dealAttachmentKindLabel,
  normalizeDealAttachmentName,
} from "@/lib/deal-attachments"
import type { DealAttachmentData } from "@/lib/api/types"
import {
  deleteDealAttachment,
  getDealAttachmentFile,
  getDealAttachments,
  updateDealAttachment,
  uploadDealAttachment,
} from "@/lib/api/deal-attachments"

const KIND_ITEMS = Object.fromEntries(DEAL_ATTACHMENT_KINDS.map((kind) => [kind.code, kind.label]))

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/**
 * «Файлы и документы» сделки: единый раздел для КП, договоров, актов,
 * проектов, чертежей и любых других файлов с ручным названием.
 */
export function DealAttachmentsSection({ dealId }: { dealId: string }) {
  const [attachments, setAttachments] = useState<DealAttachmentData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const filePreview = useFilePreview()

  const load = useCallback(async () => {
    try {
      setError(null)
      setAttachments(await getDealAttachments(dealId))
    } catch (e) {
      setError(errorMessage(e, "Не удалось загрузить файлы сделки. Попробуйте снова."))
    } finally {
      setLoading(false)
    }
  }, [dealId])

  useEffect(() => {
    setLoading(true)
    void load()
  }, [load])

  // ── Загрузка нового файла ───────────────────────────────────────────
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadKind, setUploadKind] = useState<string>("other")
  const [uploadName, setUploadName] = useState("")
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const openUpload = () => {
    setUploadKind("other")
    setUploadName("")
    setUploadFile(null)
    setUploadError(null)
    setUploadOpen(true)
  }

  const handleChooseFile = (file: File | null) => {
    setUploadFile(file)
    if (file) setUploadName(file.name)
  }

  const handleUpload = async () => {
    if (!uploadFile) {
      setUploadError("Выберите файл.")
      return
    }
    setUploading(true)
    setUploadError(null)
    try {
      await uploadDealAttachment(dealId, { file: uploadFile, kind: uploadKind, name: uploadName })
      setUploadOpen(false)
      await load()
    } catch (e) {
      setUploadError(errorMessage(e, "Не удалось прикрепить файл. Попробуйте снова."))
    } finally {
      setUploading(false)
    }
  }

  // ── Переименование / смена вида документа ───────────────────────────
  const [editing, setEditing] = useState<DealAttachmentData | null>(null)
  const [editKind, setEditKind] = useState("other")
  const [editName, setEditName] = useState("")
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  const openEdit = (attachment: DealAttachmentData) => {
    setEditing(attachment)
    setEditKind(attachment.kind)
    setEditName(attachment.name)
    setEditError(null)
  }

  const handleEdit = async () => {
    if (!editing) return
    setEditSaving(true)
    setEditError(null)
    try {
      await updateDealAttachment(dealId, editing.id, {
        name: normalizeDealAttachmentName(editName, editing.name),
        kind: editKind,
      })
      setEditing(null)
      await load()
    } catch (e) {
      setEditError(errorMessage(e, "Не удалось сохранить изменения."))
    } finally {
      setEditSaving(false)
    }
  }

  const handleDelete = async (attachment: DealAttachmentData) => {
    if (!window.confirm(`Удалить файл «${attachment.name}»?`)) return
    setBusyId(attachment.id)
    setError(null)
    try {
      await deleteDealAttachment(dealId, attachment.id)
      await load()
    } catch (e) {
      setError(errorMessage(e, "Не удалось удалить файл. Попробуйте снова."))
    } finally {
      setBusyId(null)
    }
  }

  const handleOpenFile = async (attachment: DealAttachmentData) => {
    setBusyId(attachment.id)
    try {
      const link = await getDealAttachmentFile(dealId, attachment.id)
      filePreview.openPreview({
        fileName: attachment.name || attachment.file.fileName,
        fileUrl: link.downloadUrl,
        mimeType: link.file.mimeType || undefined,
      })
    } catch (e) {
      setError(errorMessage(e, "Не удалось открыть файл. Попробуйте снова."))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <FileText className="size-4" />
              Файлы и документы
              {attachments.length > 0 && (
                <Badge variant="secondary" className="text-[10px]">
                  {attachments.length}
                </Badge>
              )}
            </span>
            <Button size="sm" variant="outline" onClick={openUpload}>
              <Plus className="size-4" />
              <span className="ml-1.5">Прикрепить файл</span>
            </Button>
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            Прикрепите КП, договор, акт выполненных работ, проект, чертежи, спецификацию или любой другой файл.
            Название документа можно задать вручную.
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {error && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-destructive" role="alert">{error}</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            </div>
          )}

          {loading ? (
            <p className="text-sm text-muted-foreground">Загрузка файлов…</p>
          ) : attachments.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Файлы ещё не прикреплены. Нажмите «Прикрепить файл», чтобы добавить КП, акт, проект или другой документ.
            </p>
          ) : (
            <ul className="space-y-2">
              {attachments.map((attachment) => (
                <li
                  key={attachment.id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <FileText className="mt-0.5 size-8 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{attachment.name}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <Badge variant="outline" className="text-[10px]">
                          {dealAttachmentKindLabel(attachment.kind)}
                        </Badge>
                        <span className="break-all">{attachment.file.fileName}</span>
                        <span aria-hidden>·</span>
                        <span>{formatFileSize(attachment.file.size)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void handleOpenFile(attachment)}
                      disabled={busyId === attachment.id}
                      title="Открыть или скачать"
                      aria-label={`Открыть файл «${attachment.name}»`}
                    >
                      {busyId === attachment.id ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Download className="size-4" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => openEdit(attachment)}
                      disabled={busyId === attachment.id}
                      title="Переименовать"
                      aria-label={`Переименовать файл «${attachment.name}»`}
                    >
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void handleDelete(attachment)}
                      disabled={busyId === attachment.id}
                      title="Удалить"
                      aria-label={`Удалить файл «${attachment.name}»`}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Диалог загрузки */}
      <Dialog
        open={uploadOpen}
        onOpenChange={(open) => {
          if (!uploading) setUploadOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Прикрепить файл</DialogTitle>
            <DialogDescription>
              Выберите вид документа и файл. Название можно задать или изменить вручную.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="deal-attachment-kind">Вид документа</Label>
              <Select
                value={uploadKind}
                onValueChange={(value) => setUploadKind(value ?? "other")}
                items={KIND_ITEMS}
              >
                <SelectTrigger id="deal-attachment-kind">
                  <SelectValue placeholder="Выберите вид документа" />
                </SelectTrigger>
                <SelectContent>
                  {DEAL_ATTACHMENT_KINDS.map((kind) => (
                    <SelectItem key={kind.code} value={kind.code}>
                      {kind.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="deal-attachment-name">Название</Label>
              <Input
                id="deal-attachment-name"
                value={uploadName}
                onChange={(e) => setUploadName(e.target.value)}
                placeholder="Например: Акт выполненных работ № 1"
                maxLength={200}
              />
              <p className="text-xs text-muted-foreground">
                Если не заполнить, будет использовано имя файла.
              </p>
            </div>

            <div className="grid gap-2">
              <Label>Файл</Label>
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => handleChooseFile(e.target.files?.[0] ?? null)}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                >
                  <Upload className="size-4" />
                  <span className="ml-1.5">Выбрать файл</span>
                </Button>
                {uploadFile ? (
                  <span className="break-all text-sm">
                    {uploadFile.name} · {formatFileSize(uploadFile.size)}
                  </span>
                ) : (
                  <span className="text-sm text-muted-foreground">Файл не выбран</span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Можно прикрепить файл любого формата.</p>
            </div>

            {uploadError && (
              <p className="text-sm text-destructive" role="alert">{uploadError}</p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setUploadOpen(false)} disabled={uploading}>
              Отмена
            </Button>
            <Button onClick={() => void handleUpload()} disabled={uploading || !uploadFile}>
              {uploading && <Loader2 className="mr-1.5 size-4 animate-spin" />}
              {uploading ? "Загрузка…" : "Прикрепить"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Диалог переименования */}
      <Dialog open={!!editing} onOpenChange={(open) => { if (!open && !editSaving) setEditing(null) }}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Изменить файл</DialogTitle>
            <DialogDescription>Укажите новое название или другой вид документа.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="deal-attachment-edit-kind">Вид документа</Label>
              <Select
                value={editKind}
                onValueChange={(value) => setEditKind(value ?? "other")}
                items={KIND_ITEMS}
              >
                <SelectTrigger id="deal-attachment-edit-kind">
                  <SelectValue placeholder="Выберите вид документа" />
                </SelectTrigger>
                <SelectContent>
                  {DEAL_ATTACHMENT_KINDS.map((kind) => (
                    <SelectItem key={kind.code} value={kind.code}>
                      {kind.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="deal-attachment-edit-name">Название</Label>
              <Input
                id="deal-attachment-edit-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                maxLength={200}
              />
            </div>

            {editError && <p className="text-sm text-destructive" role="alert">{editError}</p>}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)} disabled={editSaving}>
              Отмена
            </Button>
            <Button onClick={() => void handleEdit()} disabled={editSaving}>
              {editSaving && <Loader2 className="mr-1.5 size-4 animate-spin" />}
              {editSaving ? "Сохранение…" : "Сохранить"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <FilePreview
        open={filePreview.open}
        onOpenChange={filePreview.setOpen}
        fileName={filePreview.file?.fileName}
        fileUrl={filePreview.file?.fileUrl}
        mimeType={filePreview.file?.mimeType}
      />
    </>
  )
}
