'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { BookOpen, CheckCircle2, Target, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { dutyRequest, saveDuty, type Duties, type DutyFunction } from '@/lib/api/duties'
import { FunctionLearning } from './function-learning'

const selectStyle = 'min-h-10 w-full rounded-lg border bg-background px-3 text-sm'
const date = (value: string) => value.slice(0, 10).split('-').reverse().join('.')
const message = (e: unknown) => e instanceof Error ? e.message : 'Не удалось выполнить запрос'

export function DutiesPanel({ edit }: { edit?: string }) {
  const manage = Boolean(edit)
  const [data, setData] = useState<Duties>()
  const [selected, select] = useState(edit)
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const [notice, notify] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    dutyRequest(manage, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result)
    }).catch(e => { if (!controller.signal.aborted) fail(message(e)) })
    return () => controller.abort()
  }, [manage, revision])
  const fn = data?.functions.find(item => item.id === selected) ?? data?.functions[0]
  return <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div><p className="text-xs font-semibold tracking-widest text-primary">ОРГАНИЗАЦИЯ</p>
        <h1 className="signature-heading mt-2 text-3xl font-semibold">{manage ? 'Управление функциями' : 'Мои обязанности'}</h1>
      </div>
      {manage ? <Link className="text-sm underline" href="/org/duties">Мои обязанности</Link> :
        data?.canManage && <Link className="text-sm underline" href="/org/duties?edit=all">Управление функциями</Link>}
    </header>
    {error ? <div role="alert">{error} <Button variant="outline" onClick={() => { fail(''); refresh(v => v + 1) }}>Повторить</Button></div>
      : !data ? <p role="status">Загрузка функций…</p>
      : !fn ? <p>{manage ? 'Создайте функцию в разделе «Структура».' : 'У вас пока нет назначенных функций.'}</p>
      : <div className="grid items-start gap-5 lg:grid-cols-[17rem_1fr]">
        <nav className="space-y-1 rounded-2xl border bg-card p-2" aria-label="Функции">
          {data.functions.map(item => <button key={item.id} aria-pressed={item.id === fn.id}
            onClick={() => { select(item.id); notify('') }}
            className="block w-full rounded-xl p-3 text-left hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary">
            <span className="block break-words text-xs text-muted-foreground">{item.department}</span>
            <span className="break-words font-medium">{item.name}</span>
            {manage && !item.assignments.length && <span className="block text-xs text-amber-700">Нет назначений</span>}
          </button>)}
        </nav>
        <div className="min-w-0 space-y-4">
          {notice && <p role="status" className="text-sm font-medium text-primary">{notice}</p>}
          <FunctionDetails key={fn.id} fn={fn} data={data} manage={manage}
            saved={text => { notify(text); refresh(v => v + 1) }} />
        </div>
      </div>}
  </main>
}

function FunctionDetails({ fn, data, manage, saved }: {
  fn: DutyFunction; data: Duties; manage: boolean; saved: (text: string) => void
}) {
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [cover, setCover] = useState('')
  const [cancel, setCancel] = useState('')
  async function submit(body: Record<string, unknown>, text: string) {
    fail(''); setBusy(true)
    try {
      await saveDuty(body)
      setCover(''); setCancel(''); saved(text)
    } catch (e) { fail(message(e)) } finally { setBusy(false) }
  }
  return <>
    <section className="space-y-4 rounded-2xl border bg-card p-5">
      <h2 className="break-words text-xl font-semibold">{fn.name}</h2>
      {fn.description && <p className="break-words text-sm text-muted-foreground">{fn.description}</p>}
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault()
        if (!manage) return
        const fields = new FormData(event.currentTarget)
        void submit({ action: 'profile', functionId: fn.id, result: fields.get('result'),
          duties: String(fields.get('duties')).split('\n').map(s => s.trim()).filter(Boolean),
          programCodes: fields.getAll('program') }, 'Обязанности сохранены')
      }}>
        <div className="space-y-2 rounded-xl bg-primary/5 p-4">
          <label htmlFor="result" className="flex items-center gap-2 font-semibold"><Target size={18}/>Ожидаемый результат</label>
          {manage ? <Textarea required id="result" name="result" maxLength={2000} defaultValue={fn.result} />
            : <p className="whitespace-pre-wrap break-words">{fn.result || 'Результат пока не указан'}</p>}
        </div>
        <label htmlFor="duties" className="block font-semibold">Обязанности</label>
        {manage ? <Textarea required id="duties" name="duties" rows={5} placeholder="Каждая обязанность с новой строки" defaultValue={fn.duties.join('\n')} />
          : fn.duties.length ? <ul className="space-y-3">{fn.duties.map((d,i) => <li className="flex gap-2" key={i}>
            <CheckCircle2 className="mt-1 size-4 shrink-0 text-primary"/><span className="min-w-0 break-words">{d}</span>
          </li>)}</ul> : <p>Список пока не заполнен</p>}
        <h3 className="flex items-center gap-2 font-semibold"><BookOpen size={18}/>Регламенты и обучение</h3>
        {data.programs.filter(p => manage || fn.programCodes.includes(p.code)).map(p => manage ?
          <label key={p.code} className="flex items-center gap-2 text-sm"><input type="checkbox" name="program" value={p.code}
            defaultChecked={fn.programCodes.includes(p.code)} />{p.title}{p.retired && ' · Редакция отменена'}</label> :
          <Link className="block text-primary underline" key={p.code} href={'/learning?program=' + encodeURIComponent(p.id) + '#knowledge'}>{p.title}</Link>)}
        {!(manage ? data.programs : fn.programCodes).length && <p className="text-sm text-muted-foreground">Нет доступных программ</p>}
        {manage && <Button disabled={busy} type="submit">Сохранить обязанности</Button>}
      </form>
      {manage && <FunctionLearning key={fn.id + JSON.stringify(fn.programCodes)} functionId={fn.id}
        programs={data.programs.filter(p => !p.retired && fn.programCodes.includes(p.code))} />}
    </section>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <section className="space-y-4 rounded-2xl border bg-card p-5">
      <h3 className="flex items-center gap-2 font-semibold"><Users size={18}/>{manage ? 'Назначения и замещения' : 'Моя роль'}</h3>
      {manage && <p className="text-sm text-muted-foreground">Замещение действует по датам новых задач функции включительно, по Москве. Права доступа сохраняются. Чтобы передать уже созданные задачи, откройте <Link className="underline" href="/org/board">доску задач</Link> и нажмите «Сверить исполнителей».</p>}
      {manage && ['head','responsible'].map(role => !fn.assignments.some(a => a.role === role) &&
        <Link key={role} href="/org/structure" className="block text-sm underline">{role === 'head' ? 'Назначить руководителя' : 'Назначить исполнителя'}</Link>)}
      {fn.assignments.map(a => <div key={a.id} className="space-y-3 border-t pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>{a.role === 'head' ? 'Руководитель' : 'Исполнитель'} · {a.name}</div>
          {manage && <Button variant="outline" onClick={() => setCover(cover === a.id ? '' : a.id)}>
            {cover === a.id ? 'Закрыть' : 'Назначить заместителя'}</Button>}
        </div>
        {a.covers.map(c => <div key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
          {manage ? c.substitute.name : 'Вы замещаете сотрудника'} · {date(c.startsOn)} — {date(c.endsOn)}
          {manage && (cancel === c.id ? <>
            <Button disabled={busy} variant="destructive" onClick={() => submit({ action: 'cancel', coverId: c.id }, 'Замещение отменено')}>Подтвердить отмену</Button>
            <Button variant="ghost" onClick={() => setCancel('')}>Оставить</Button>
          </> : <Button variant="ghost" onClick={() => setCancel(c.id)}>Отменить замещение</Button>)}
        </div>)}
        {manage && cover === a.id && <form className="grid gap-3 rounded-xl bg-muted p-4 sm:grid-cols-2" onSubmit={e => {
          e.preventDefault()
          void submit({ ...Object.fromEntries(new FormData(e.currentTarget)), action: 'cover', assignmentId: a.id }, 'Заместитель назначен')
        }}>
          <label className="sm:col-span-2">Заместитель<select className={selectStyle} name="substituteId" required defaultValue="">
            <option value="">Выберите сотрудника</option>
            {data.users.filter(user => user.id !== a.userId).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select></label>
          <label>Начало<Input type="date" name="startsOn" required min={data.today} defaultValue={data.today}/></label>
          <label>Окончание<Input type="date" name="endsOn" required min={data.today}/></label>
          <Button type="submit" disabled={busy}>Сохранить замещение</Button>
        </form>}
      </div>)}
    </section>
  </>
}
