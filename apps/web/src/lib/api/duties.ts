type Person = { id: string; name: string | null }
export type DutyFunction = {
  id: string; name: string; department: string; description: string | null
  result: string; duties: string[]; programCodes: string[]
  assignments: {
    id: string; userId: string; role: string; name: string | null
    covers: { id: string; substitute: Person; startsOn: string; endsOn: string }[]
  }[]
}
export type Duties = {
  functions: DutyFunction[]
  users: Person[]
  programs: { id: string; title: string; code: string; retired?: boolean }[]
  today: string
  canManage: boolean
}

export async function dutyRequest(manage: boolean, signal?: AbortSignal): Promise<Duties> {
  const res = await fetch('/api/org/duties' + (manage ? '?manage=1' : ''), { cache: 'no-store', signal })
  if (!res.ok) throw new Error((await res.json()).message || 'Не удалось загрузить обязанности')
  return res.json()
}

export async function saveDuty(body: Record<string, unknown>) {
  const res = await fetch('/api/org/duties', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error((await res.json()).message || 'Не удалось сохранить изменения')
}
