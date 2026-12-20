'use client'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

type Entry = { id: string; createdAt: string; author: { id: string; name: string } }
type Data = { write: boolean; messages: (Entry & { body: string })[]; documents: (Entry & { name: string; size: number })[] }
export default function ProjectCollaboration({ projectId }: { projectId: string }) {
  const url = '/api/org/projects/' + encodeURIComponent(projectId) + '/collaboration'
  const [data, setData] = useState<Data>()
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    fetch(url, { signal: controller.signal, cache: 'no-store' }).then(async r => {
      if (!r.ok) throw new Error()
      const next = await r.json()
      if (!controller.signal.aborted) setData(next)
    }).catch(() => { if (!controller.signal.aborted) setError('Не удалось загрузить обсуждения и документы') })
    return () => controller.abort()
  }, [url, revision])
  async function send(upload: boolean) {
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      if (upload && file) form.append('file', file)
      const r = await fetch(url, { method: 'POST', ...(upload ? { body: form } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) }) })
      if (!r.ok) throw new Error((await r.json()).message || 'Не удалось сохранить')
      if (upload) setFile(undefined)
      else setBody('')
      refresh(n => n + 1)
    } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка сохранения') }
    finally { setBusy(false) }
  }
  const stamp = (e: Entry) => e.author.name + ' · ' + new Date(e.createdAt).toLocaleString('ru-RU')
  return <section className="space-y-3 rounded-xl border p-4">
    <h3 className="font-semibold">Обсуждения и документы</h3>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {!data ? <Button variant="outline" onClick={() => refresh(n => n + 1)}>Обновить</Button> : <>
      <h4 className="text-sm font-medium">Обсуждения</h4>
      {data.write && <div className="space-y-2"><textarea aria-label="Сообщение проекта" maxLength={4000} value={body} onChange={e => setBody(e.target.value)} className="w-full rounded border bg-background p-2" /><Button disabled={busy || !body.trim()} onClick={() => void send(false)}>Отправить</Button></div>}
      <div className="max-h-72 space-y-2 overflow-auto">{data.messages.map(m => <article key={m.id} className="rounded border p-2"><p className="text-xs text-muted-foreground">{stamp(m)}</p><p className="whitespace-pre-wrap break-words text-sm">{m.body}</p></article>)}</div>
      <h4 className="text-sm font-medium">Документы</h4>
      {data.write && <div className="flex flex-wrap gap-2"><input key={file ? 'selected' : 'empty'} aria-label="Документ проекта" type="file" onChange={e => setFile(e.target.files?.[0])} className="max-w-full text-sm" /><Button disabled={busy || !file} onClick={() => void send(true)}>Загрузить</Button></div>}
      {data.documents.map(d => <div key={d.id} className="break-words text-sm"><a className="underline" href={url + '?document=' + encodeURIComponent(d.id)}>{d.name}</a> · {Math.ceil(d.size / 1024)} КБ <p className="text-xs text-muted-foreground">{stamp(d)}</p></div>)}
      <Button variant="outline" disabled={busy} onClick={() => refresh(n => n + 1)}>Обновить обсуждения</Button>
    </>}
  </section>
}
