"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { Background, Controls, Handle, Position, ReactFlow, type Node as FlowNode, type NodeProps } from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import { ArrowRightLeft, Building2, ChevronDown, ChevronLeft, ChevronRight, Crown, Maximize2, Network, Plus, Search, UserPlus } from "lucide-react"
import { ApiClientError, createFunction, updateDepartment, updateFunction, type DepartmentData, type FunctionData } from "@/lib/api/org"
import { chartBranches, missingRoles } from "@/lib/org/chart"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

type Editor = { kind: "department" | "function" | "new"; id: string; name: string; description: string }
type Move = { fn: FunctionData; target: string }
type Branch = FlowNode<{
  department: DepartmentData
  functions: FunctionData[]
  edit: (editor: Editor) => void
  assign: (fn: FunctionData, role?: "head" | "responsible") => void
  move: (id: string, target?: string) => void
  toggle: () => void
  collapsed: boolean
  accent: string
}, "branch">

function DepartmentCard({ data }: NodeProps<Branch>) {
  const { department, functions, edit, assign, accent, collapsed, toggle, move } = data
  const [over, highlight] = useState(false)
  const gaps = functions.filter(fn => missingRoles(fn).length).length
  return <div className={"w-80 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-md " + (over ? "ring-4 ring-primary" : "")}
    onDragOver={e => {
      if (e.dataTransfer.types.includes("application/x-org-function")) { e.preventDefault(); highlight(true) }
    }}
    onDragLeave={e => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) highlight(false) }}
    onDrop={e => {
      e.preventDefault()
      highlight(false)
      const id = e.dataTransfer.getData("application/x-org-function")
      if (id) move(id, department.id)
    }}>
    <Handle type="target" position={Position.Top} className="invisible" />
    <div className="flex items-center gap-2 border-t-4 bg-muted/50 px-3 py-3" style={{ borderColor: accent }}>
      <div className="grid size-10 shrink-0 place-items-center rounded-xl text-white" style={{ backgroundColor: accent }}>
        <Building2 size={20} />
      </div>
      <button className="nodrag min-w-0 flex-1 text-left hover:underline" title="Изменить отдел"
        onClick={() => edit({ kind: "department", id: department.id, name: department.name, description: department.description ?? "" })}>
        <span className="block break-words font-semibold">{department.name}</span>
        <span className="text-xs text-muted-foreground">Функций {functions.length} · С вакансиями {gaps}</span>
      </button>
      <Button variant="ghost" size="icon" className="nodrag" aria-expanded={!collapsed}
        aria-label={(collapsed ? "Развернуть " : "Свернуть ") + department.name} onClick={toggle}>
        <ChevronDown className={collapsed ? "-rotate-90" : ""} />
      </Button>
    </div>
    {!collapsed && <>
      {department.description && <p className="break-words px-4 pt-3 text-xs text-muted-foreground">{department.description}</p>}
      <div className="divide-y px-4">{functions.map(fn => <div key={fn.id} className="space-y-2 py-3">
        <div className="flex items-center gap-1">
          <button className="nodrag min-w-0 flex-1 break-words text-left text-[15px] font-semibold hover:underline"
            onClick={() => edit({ kind: "function", id: fn.id, name: fn.name, description: fn.description ?? "" })}>{fn.name}</button>
          <button className="nodrag nopan grid size-9 shrink-0 cursor-grab place-items-center rounded-lg text-muted-foreground hover:bg-muted"
            title="Перенести функцию" aria-label={"Перенести — " + fn.name} draggable onDragStart={e => {
              e.dataTransfer.setData("application/x-org-function", fn.id)
              e.dataTransfer.effectAllowed = "move"
            }} onClick={() => move(fn.id)}><ArrowRightLeft size={16}/></button>
          <Button className="nodrag" variant="outline" size="icon" aria-label={"Назначить сотрудника — " + fn.name}
            onClick={() => assign(fn)}><UserPlus /></Button>
        </div>
        {fn.description && <p className="break-words text-xs text-muted-foreground">{fn.description}</p>}
        {fn.FunctionAssignment?.map(a => <div className="flex items-center gap-2 text-sm" key={a.id}>
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold">{(a.User.name || a.User.email).slice(0, 1)}</span>
          <span className="min-w-0 break-words">{a.User.name || a.User.email}</span>
          {a.role === "head" && <Crown aria-label="Руководитель" className="size-4 shrink-0 text-amber-600" />}
        </div>)}
        <div className="flex flex-wrap gap-1">{missingRoles(fn).map(role => <button key={role} onClick={() => assign(fn, role)}
          className="nodrag rounded-md border border-dashed border-amber-500/60 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-900 hover:underline dark:text-amber-200">
          {role === "head" ? "Нет руководителя" : "Нет исполнителя"}
        </button>)}</div>
        <Link className="nodrag inline-block text-xs font-medium text-primary hover:underline" href={"/org/duties?edit=" + encodeURIComponent(fn.id)}>Обязанности и замещения →</Link>
      </div>)}</div>
      <Button className="nodrag w-full rounded-none border-t py-5" variant="ghost"
        onClick={() => edit({ kind: "new", id: department.id, name: "", description: "" })}><Plus />Добавить функцию</Button>
    </>}
  </div>
}

const nodeTypes = { branch: DepartmentCard }
const accents = ["#296860", "#916039", "#415D85", "#794F81", "#566933"]

export function OrgChart({ departments, functions, assign, refresh }: {
  departments: DepartmentData[]
  functions: FunctionData[]
  assign: Branch["data"]["assign"]
  refresh: () => Promise<void>
}) {
  const [editor, edit] = useState<Editor>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState<Move>()
  const [notice, setNotice] = useState("")
  const [search, setSearch] = useState("")
  const [vacant, setVacant] = useState(false)
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [page, setPage] = useState(0)
  const [overview, setOverview] = useState(false)
  const [frame, resize] = useState(0)
  const columns = Math.max(1, Math.floor(frame / 310))
  const canvas = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width))
    if (canvas.current) observer.observe(canvas.current)
    return () => observer.disconnect()
  }, [])
  const matches = chartBranches(departments, functions, search, vacant)
  const last = Math.max(0, Math.ceil(matches.length / columns) - 1)
  const current = Math.min(page, last)
  const offset = current * columns
  const visible = overview ? matches : matches.slice(offset, offset + columns)
  const branches: Branch[] = visible.map(({department, functions: items}, index) => ({
    id: department.id, type: "branch", position: { x: index * 352, y: 112 },
    data: { department, functions: items, edit, assign, accent: accents[departments.indexOf(department) % accents.length],
      collapsed: collapsed.includes(department.id),
      toggle: () => setCollapsed(ids => ids.includes(department.id) ? ids.filter(id => id !== department.id) : [...ids, department.id]),
      move: (id, target = "") => {
        const fn = functions.find(item => item.id === id)
        if (fn && target !== fn.departmentId) { setMoving({ fn, target }); setError("") }
      },
    },
  }))
  const root: FlowNode = {
    id: "company", type: "input", position: { x: (branches.length - 1) * 176 + 52, y: 0 },
    data: { label: <strong className="flex items-center justify-center gap-2"><Network size={20}/>ПРО Мебель</strong> },
    style: { background: "var(--primary)", color: "var(--primary-foreground)", width: 216, borderRadius: 16, border: 0, fontSize: 17, padding: 14 },
  }
  const source = departments.find(d => d.id === moving?.fn.departmentId)
  const destination = departments.find(d => d.id === moving?.target)
  async function transfer() {
    if (!moving || !destination || busy) return
    setBusy(true)
    try {
      await updateFunction(moving.fn.id, { fromDepartmentId: moving.fn.departmentId, departmentId: destination.id })
      setMoving(undefined)
      setSearch("")
      setVacant(false)
      setOverview(false)
      setCollapsed(ids => ids.filter(id => id !== destination.id))
      setPage(Math.floor(departments.indexOf(destination) / columns))
      setNotice("Функция «" + moving.fn.name + "» перенесена в отдел «" + destination.name + "».")
      await refresh()
    } catch (e) {
      setError(e instanceof ApiClientError && e.statusCode < 500 ? e.message : "Не удалось перенести функцию. Повторите попытку.")
    } finally { setBusy(false) }
  }
  async function save() {
    if (!editor?.name.trim() || busy) return
    setBusy(true)
    setError("")
    const fields = { name: editor.name.trim(), description: editor.description.trim() }
    try {
      if (editor.kind === "new") await createFunction({ departmentId: editor.id, ...fields })
      else if (editor.kind === "department") await updateDepartment(editor.id, fields)
      else await updateFunction(editor.id, fields)
      edit(undefined)
      await refresh()
    } catch {
      setError("Не удалось сохранить. Проверьте название и повторите попытку.")
    } finally { setBusy(false) }
  }
  const folded = matches.length > 0 && matches.every(m => collapsed.includes(m.department.id))
  const width = Math.max(320, branches.length * 352 - 32)
  const zoom = Math.min(1, Math.max(0.15, (frame - 30) / width))
  return <section className="overflow-hidden rounded-2xl border bg-card shadow-sm">
    <div className="flex flex-wrap items-center gap-2 border-b p-3 max-sm:[&_button]:px-2 max-sm:[&_button]:text-xs">
      <div className="relative min-w-0 flex-[1_1_260px]">
        <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
        <Input type="search" aria-label="Поиск по структуре" className="pl-9" placeholder="Отдел, функция или сотрудник" value={search}
          onChange={e => { setSearch(e.target.value); setPage(0); setCollapsed([]); setNotice("") }} />
      </div>
      <Button variant={vacant ? "default" : "outline"} aria-pressed={vacant}
        onClick={() => { setVacant(!vacant); setPage(0); setCollapsed([]) }}>
        С вакансиями · {functions.filter(fn => missingRoles(fn).length).length}
      </Button>
      <Button variant="outline" disabled={!matches.length} onClick={() => setCollapsed(folded ? [] : matches.map(m => m.department.id))}>
        {folded ? "Развернуть все" : "Свернуть все"}
      </Button>
      <Button variant="outline" aria-pressed={overview} onClick={() => setOverview(!overview)}><Maximize2 className="hidden sm:block" />{overview ? "По отделам" : "Вся схема"}</Button>
    </div>
    {notice && <p className="px-4 pt-3 text-sm text-primary" role="status">{notice}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm text-muted-foreground">
      <p className="hidden md:block">Нажмите на название для правки. Кнопка ↔ позволяет перенести функцию в другой отдел.</p>
      {!overview && matches.length > 0 && <div className="ml-auto flex items-center gap-2">
        <Button size="icon" variant="ghost" aria-label="Предыдущие отделы" disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft /></Button>
        <span aria-live="polite">{offset + 1}{visible.length > 1 ? "–" + (offset + visible.length) : ""} из {matches.length}</span>
        <Button size="icon" variant="ghost" aria-label="Следующие отделы" disabled={current === last} onClick={() => setPage(current + 1)}><ChevronRight /></Button>
      </div>}
    </div>
    <div ref={canvas} className="h-[68vh] min-h-96 border-t bg-muted/40">
      {!branches.length ? <div className="grid h-full place-content-center gap-4 text-center">
        <p>Подходящих отделов и функций нет</p>
        <Button variant="outline" onClick={() => { setVacant(false); setSearch(""); setPage(0) }}>Сбросить фильтры</Button>
      </div> : frame > 0 && <ReactFlow key={[frame, overview, ...branches.map(b => b.id)].join("|")}
        nodes={[root, ...branches]} nodeTypes={nodeTypes} nodesConnectable={false} nodesDraggable={false}
        defaultViewport={{ x: (frame - width * zoom) / 2, y: 24, zoom }}
        fitView={overview} fitViewOptions={{ padding: 0.06, maxZoom: 1 }} minZoom={0.04} maxZoom={1.6}
        edges={branches.map(branch => ({ id: "to-" + branch.id, source: root.id, target: branch.id,
          type: "smoothstep", style: { stroke: branch.data.accent, strokeWidth: 2 } }))}>
        <Background gap={20} color="var(--border)" />
        <Controls showInteractive={false} />
      </ReactFlow>}
    </div>
    <Dialog open={Boolean(moving)} onOpenChange={open => { if (!open && !busy) { setMoving(undefined); setError("") } }}>
      {moving && <DialogContent>
        <DialogTitle>Перенести функцию</DialogTitle>
        <p className="break-words font-medium">{moving.fn.name}</p>
        <label className="min-w-0 space-y-2">Отдел назначения
          <select className="mt-2 block w-full min-w-0 rounded-lg border bg-background p-2" value={moving.target}
            onChange={e => { setMoving({ ...moving, target: e.target.value }); setError("") }}>
            <option value="">Выберите отдел</option>
            {departments.filter(d => d.id !== moving.fn.departmentId).map(d => <option value={d.id} key={d.id}>{d.name}</option>)}
          </select>
        </label>
        {destination && <div className="space-y-2 rounded-xl bg-muted p-4 text-sm">
          <p className="break-words font-semibold">{source?.name} → {destination.name}</p>
          <p>Сохранятся все назначения ({moving.fn.FunctionAssignment?.length ?? 0}). Обязанности, замещения, задачи и шаблоны останутся связаны с функцией.</p>
        </div>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button disabled={busy || !destination} onClick={transfer}>Подтвердить перенос</Button>
      </DialogContent>}
    </Dialog>
    <Dialog open={Boolean(editor)} onOpenChange={open => { if (!open && !busy) { edit(undefined); setError("") } }}>
      {editor && <DialogContent>
        <DialogTitle>{editor.kind === "new" ? "Добавить функцию" : editor.kind === "department" ? "Изменить отдел" : "Изменить функцию"}</DialogTitle>
        <label>Название<Input value={editor.name} onChange={event => edit({ ...editor, name: event.target.value })} /></label>
        <label>Описание<Textarea value={editor.description} onChange={event => edit({ ...editor, description: event.target.value })} /></label>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button disabled={busy || !editor.name.trim()} onClick={save}>Сохранить</Button>
      </DialogContent>}
    </Dialog>
  </section>
}
