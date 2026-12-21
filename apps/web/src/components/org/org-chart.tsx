"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { Background, Controls, Handle, Position, ReactFlow, type Node as FlowNode, type NodeProps } from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import { ArrowRightLeft, Building2, ChevronDown, ChevronLeft, ChevronRight, Crown, Maximize2, Network, Plus, Search, UserPlus } from "lucide-react"
import { ApiClientError, createDepartment, createFunction, updateDepartment, updateFunction, type DepartmentData, type FunctionData } from "@/lib/api/org"
import { MovePreview } from "./move-preview"
import { movePreview } from "@/lib/org/move-preview"
import { hierarchy, subtree } from "@/lib/org/tree"
import { chartBranches, chartPage, missingRoles } from "@/lib/org/chart"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

type Editor = { moveOnly?: boolean; kind: "department" | "function" | "new" | "sub"; parentId?: string | null; result?: string; id: string; name: string; description: string }
type Move = { fn: FunctionData; target: string; parentId?: string | null }
type Branch = FlowNode<{
  department: DepartmentData
  functions: FunctionData[]
  edit: (editor: Editor) => void
  assign: (fn: FunctionData, role?: "head" | "responsible") => void
  move: (id: string, target?: string) => void
  toggle: () => void
  collapsed: boolean
  measure: (height: number) => void
  accent: string
}, "branch">

function DepartmentCard({ data }: NodeProps<Branch>) {
  const { department, functions, edit, assign, accent, collapsed, toggle, move } = data
  const [over, highlight] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const tree = hierarchy(functions)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => data.measure(Math.ceil(entry.contentRect.height) + 2))
    if (card.current) observer.observe(card.current)
    return () => observer.disconnect()
  }, [data.measure])
  const gaps = functions.filter(fn => missingRoles(fn).length).length
  return <div ref={card} className={"w-80 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-md " + (over ? "ring-4 ring-primary" : "")}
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
        onClick={() => edit({ kind: "department", id: department.id, parentId: department.parentId, name: department.name, description: department.description ?? "" })}>
        <span className="block break-words font-semibold">{department.name} <span className="text-xs text-primary">Изменить</span></span>
        <span className="text-xs text-muted-foreground">Функций {functions.length} · С вакансиями {gaps}</span>
      </button>
      <Button variant="ghost" size="icon" className="nodrag" aria-expanded={!collapsed}
        aria-label={(collapsed ? "Развернуть " : "Свернуть ") + department.name} onClick={toggle}>
        <ChevronDown className={collapsed ? "-rotate-90" : ""} />
      </Button>
    </div>
    <Handle type="source" position={Position.Bottom} className="invisible" />
    {!collapsed && <>
      <div className="flex justify-between px-3 pt-2">
        <Button size="sm" variant="outline" onClick={() => edit({kind:"sub", id:"", parentId:department.id, name:"", description:""})}><Plus/>Подотдел</Button>
        <Button size="sm" variant="ghost" onClick={() => edit({kind:"department", moveOnly:true, id:department.id, parentId:department.parentId, name:department.name, description:department.description ?? ""})}>Переместить</Button>
      </div>
      {department.description && <p className="break-words px-4 pt-3 text-xs text-muted-foreground">{department.description}</p>}
      <div className="divide-y px-4">{functions.map(fn => <div key={fn.id} className={"space-y-2 py-3 " + (fn.parentId ? "border-l-2 pl-3" : "")}
        style={{marginLeft:Math.min(tree.depth.get(fn.id) ?? 0, 4)*9}}>
        {fn.parentId && <p className="break-words text-xs text-muted-foreground">↳ {tree.byId.get(fn.parentId)?.name}</p>}
        <div className="flex items-center gap-1">
          <button className="nodrag min-w-0 flex-1 break-words text-left text-[15px] font-semibold hover:underline"
            onClick={() => edit({ kind: "function", id: fn.id, parentId: fn.parentId, result: fn.profile?.result ?? "", name: fn.name, description: fn.description ?? "" })}>{fn.name} <span className="text-xs text-primary">Изменить</span></button>
          <button className="nodrag nopan grid size-9 shrink-0 cursor-grab place-items-center rounded-lg text-muted-foreground hover:bg-muted"
            title="Перенести функцию" aria-label={"Перенести — " + fn.name} draggable onDragStart={e => {
              e.dataTransfer.setData("application/x-org-function", fn.id)
              e.dataTransfer.effectAllowed = "move"
            }} onClick={() => move(fn.id)}><ArrowRightLeft size={16}/></button>
          <Button className="nodrag" variant="outline" size="icon" aria-label={"Назначить сотрудника — " + fn.name}
            onClick={() => assign(fn)}><UserPlus /></Button>
        </div>
        <div className="rounded-lg bg-muted/60 p-2 text-sm">
          <div className="text-xs text-muted-foreground">Конечный продукт</div>
          {fn.profile?.result ? <p className="whitespace-pre-wrap break-words">{fn.profile.result}</p> :
            <button className="text-primary underline" onClick={() => edit({kind:"function",id:fn.id,name:fn.name,description:fn.description ?? "",parentId:fn.parentId,result:""})}>Продукт не указан · Заполнить</button>}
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
        <button className="block text-xs font-medium text-primary hover:underline" onClick={() => edit({kind:"new",id:department.id,parentId:fn.id,name:"",description:""})}>+ Подчинённая функция</button>
        <Link className="nodrag inline-block text-xs font-medium text-primary hover:underline" href={"/org/duties?edit=" + encodeURIComponent(fn.id)}>Обязанности и замещения →</Link>
      </div>)}</div>
      <Button className="nodrag w-full rounded-none border-t py-5" variant="ghost"
        onClick={() => edit({ kind: "new", id: department.id, name: "", description: "" })}><Plus />Добавить функцию</Button>
    </>}
  </div>
}

const nodeTypes = { branch: DepartmentCard }
const accents = ["#296860", "#916039", "#415D85", "#794F81", "#566933"]

export function OrgChart({ departments, functions, assign, refresh, initialDepartment }: {
  initialDepartment?: string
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
  const [focus, setFocus] = useState(initialDepartment)
  function goToPage(index: number) {
    setFocus(undefined)
    setPage(index)
  }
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
  const [heights, setHeights] = useState<Record<string,number>>({})
  const nested = matches.some(m => m.department.parentId)
  const { visible, current, last, offset, count } = chartPage(matches, columns, page, overview, collapsed, focus)
  const positions = new Map<string,{x:number;y:number}>()
  let slots = 0
  function place(parent: string | null, y: number) {
    for (const { department: d } of visible.filter(m => (m.department.parentId ?? null) === parent)) {
      const first = slots
      place(d.id, y + (heights[d.id] ?? 180) + 64)
      if (slots === first) slots++
      positions.set(d.id,{ x:(first+slots-1)*176, y })
    }
  }
  place(null,112)
  const branches: Branch[] = visible.map(({department, functions: items}) => ({
    id: department.id, type: "branch", position: positions.get(department.id)!,
    data: { department, functions: items,
      measure: height => setHeights(old => old[department.id] === height ? old : {...old, [department.id]: height}), edit, assign, accent: accents[departments.indexOf(department) % accents.length],
      collapsed: collapsed.includes(department.id),
      toggle: () => setCollapsed(ids => ids.includes(department.id) ? ids.filter(id => id !== department.id) : [...ids, department.id]),
      move: (id, target = "") => {
        const fn = functions.find(item => item.id === id)
        if (fn && target !== fn.departmentId) { setMoving({ fn, target:target || fn.departmentId, parentId:target?null:fn.parentId }); setError("") }
      },
    },
  }))
  const root: FlowNode = {
    id: "company", type: "input", position: { x: (slots - 1) * 176 + 52, y: 0 },
    data: { label: <strong className="flex items-center justify-center gap-2"><Network size={20}/>ПРО Мебель</strong> },
    style: { background: "var(--primary)", color: "var(--primary-foreground)", width: 216, borderRadius: 16, border: 0, fontSize: 17, padding: 14 },
  }
  const destination = departments.find(d => d.id === moving?.target)
  const transferImpact = moving && destination && movePreview(departments,functions,"function",moving.fn.id,moving.parentId ?? null,destination.id)
  const excluded = new Set(moving ? subtree(functions,moving.fn.id).map(f=>f.id) : [])
  async function transfer() {
    if (!moving || !destination || !transferImpact || busy) return
    setBusy(true)
    try {
      const changes = { parentId:moving.parentId ?? null, expectedParentId:moving.fn.parentId ?? null }
      await updateFunction(moving.fn.id, destination.id===moving.fn.departmentId
        ? { ...changes, expectedDepartmentId:moving.fn.departmentId }
        : { ...changes, fromDepartmentId:moving.fn.departmentId, departmentId:destination.id })
      setMoving(undefined)
      setSearch("")
      setVacant(false)
      setOverview(false)
      setCollapsed([])
      setFocus(destination.id)
      setNotice("Новое подчинение — " + transferImpact.to + " → " + moving.fn.name)
      await refresh()
    } catch (e) {
      setError(e instanceof ApiClientError && e.statusCode < 500 ? e.message : "Не удалось перенести функцию. Повторите попытку.")
    } finally { setBusy(false) }
  }
  const isFunction = editor?.kind === "function" || editor?.kind === "new"
  const departmentId = editor?.kind === "new" ? editor.id : functions.find(f => f.id === editor?.id)?.departmentId
  const candidates: DepartmentData[] = isFunction ? functions.filter(f => f.departmentId === departmentId) : departments
  const affected = subtree(candidates, editor?.kind === "new" ? "" : editor?.id ?? "")
  const original = candidates.find(c=>c.id===editor?.id)
  const impact = editor && (editor.kind==="department" || editor.kind==="function")
    ? movePreview(departments,functions,editor.kind,editor.id,editor.parentId ?? null) : undefined
  async function save() {
    if (!editor?.name.trim() || busy) return
    setBusy(true)
    setError("")
    const fields = { parentId:editor.parentId ?? null, result:editor.result?.trim() || undefined, name: editor.name.trim(), description: editor.description.trim() }
    try {
      let target = isFunction ? departmentId : editor.id
      if (editor.kind === "new") await createFunction({ departmentId: editor.id, ...fields })
      else if (editor.kind === "sub") target = (await createDepartment(fields)).data.id
      else if (editor.kind === "department") await updateDepartment(editor.id, { ...(editor.moveOnly ? {parentId:fields.parentId}:fields),expectedParentId:original?.parentId ?? null })
      else await updateFunction(editor.id, { ...fields, expectedParentId:original?.parentId ?? null,expectedDepartmentId:departmentId })
      edit(undefined)
      setSearch("")
      setFocus(target)
      setNotice(impact ? "Новое подчинение — " + impact.to + " → " + fields.name : "Сохранено — «" + fields.name + "».")
      setVacant(false)
      setOverview(false)
      setCollapsed([])
      await refresh()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Не удалось сохранить. Проверьте название и повторите попытку.")
    } finally { setBusy(false) }
  }
  const folded = matches.length > 0 && matches.every(m => collapsed.includes(m.department.id))
  const width = Math.max(320, slots * 352 - 32)
  const zoom = Math.min(1, Math.max(0.15, (frame - 30) / width))
  return <section className="overflow-hidden rounded-2xl border bg-card shadow-sm">
    <div className="flex flex-wrap items-center gap-2 border-b p-3 max-sm:[&_button]:px-2 max-sm:[&_button]:text-xs">
      <div className="relative min-w-0 flex-[1_1_260px]">
        <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
        <Input type="search" aria-label="Поиск по структуре" className="pl-9" placeholder="Отдел, функция, продукт или сотрудник" value={search}
          onChange={e => { setSearch(e.target.value); goToPage(0); setCollapsed([]); setNotice("") }} />
      </div>
      <Button variant={vacant ? "default" : "outline"} aria-pressed={vacant}
        onClick={() => { setVacant(!vacant); goToPage(0); setCollapsed([]) }}>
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
      {!overview && count > 0 && <div className="ml-auto flex items-center gap-2">
        <Button size="icon" variant="ghost" aria-label="Предыдущие отделы" disabled={!current} onClick={() => goToPage(current - 1)}><ChevronLeft /></Button>
        <span aria-live="polite">{nested && "Верхний уровень · "}{offset + 1}{Math.min(columns, count - offset) > 1 ? "–" + Math.min(count, offset + columns) : ""} из {count}</span>
        <Button size="icon" variant="ghost" aria-label="Следующие отделы" disabled={current === last} onClick={() => goToPage(current + 1)}><ChevronRight /></Button>
      </div>}
    </div>
    <div ref={canvas} className="h-[68vh] min-h-96 border-t bg-muted/40">
      {!branches.length ? <div className="grid h-full place-content-center gap-4 text-center">
        <p>Подходящих отделов и функций нет</p>
        <Button variant="outline" onClick={() => { setVacant(false); setSearch(""); goToPage(0) }}>Сбросить фильтры</Button>
      </div> : frame > 0 && <ReactFlow key={[frame, overview, !!search, focus, ...branches.map(b => b.id)].join("|")}
        nodes={[root, ...branches]} nodeTypes={nodeTypes} nodesConnectable={false} nodesDraggable={false}
        defaultViewport={{ x: (frame - width * zoom) / 2, y: 24, zoom }}
        fitView={overview || (nested && !!search) || !!focus}
        fitViewOptions={{ padding: 0.06, maxZoom: 1, nodes: !overview && focus && branches.some(b => b.id === focus) ? [{id: focus}] : undefined }}
        minZoom={0.04} maxZoom={1.6}
        edges={branches.map(branch => ({ id: "to-" + branch.id, source: branch.data.department.parentId ?? root.id, target: branch.id,
          type: "smoothstep", style: { stroke: branch.data.accent, strokeWidth: 2 } }))}>
        <Background gap={20} color="var(--border)" />
        <Controls showInteractive={false} />
      </ReactFlow>}
    </div>
    <Dialog open={Boolean(moving)} onOpenChange={open => { if (!open && !busy) { setMoving(undefined); setError("") } }}>
      {moving && <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>Перенести функцию</DialogTitle>
        <p className="break-words font-medium">{moving.fn.name}</p>
        <label className="min-w-0 space-y-2">Отдел назначения
          <select className="mt-2 block w-full min-w-0 rounded-lg border bg-background p-2" value={moving.target}
            onChange={e => { setMoving({ ...moving, target: e.target.value, parentId:null }); setError("") }}>
            <option value="">Выберите отдел</option>
            {hierarchy(departments).ordered.map(d => <option value={d.id} key={d.id}>{d.name}</option>)}
          </select>
        </label>
        {destination && <label>Вышестоящая функция
          <select className="mt-1 block w-full min-w-0 rounded-lg border bg-background p-2" value={moving.parentId ?? ""}
            onChange={e=>{setMoving({...moving,parentId:e.target.value || null});setError("")}}>
            <option value="">Напрямую в отделе</option>
            {hierarchy(functions).ordered.filter(f=>f.departmentId===destination.id && !excluded.has(f.id)).map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>}
        <MovePreview impact={transferImpact}/>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button disabled={busy || !transferImpact} onClick={transfer}>Подтвердить перенос</Button>
      </DialogContent>}
    </Dialog>
    <Dialog open={Boolean(editor)} onOpenChange={open => { if (!open && !busy) { edit(undefined); setError("") } }}>
      {editor && <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>{editor.moveOnly ? "Переместить отдел" : editor.kind === "sub" ? "Добавить подотдел" : editor.kind === "new" ? "Добавить функцию" : editor.kind === "department" ? "Изменить отдел" : "Изменить функцию"}</DialogTitle>
        {editor.moveOnly ? <p className="break-words font-medium">{editor.name}</p> : <label>Название<Input value={editor.name} onChange={event => edit({ ...editor, name: event.target.value })} /></label>}
        <label>{isFunction ? "Вышестоящая функция" : "Вышестоящий отдел"}
          <select className="mt-1 block w-full rounded-lg border bg-background p-2" value={editor.parentId ?? ""} onChange={e => edit({...editor,parentId:e.target.value || null})}>
            <option value="">{isFunction ? "Напрямую в отделе" : "Напрямую в компании"}</option>
            {hierarchy(candidates).ordered.filter(c => !affected.some(a => a.id === c.id)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <MovePreview impact={impact}/>
        {isFunction && <label>Конечный продукт<Textarea maxLength={2000} value={editor.result ?? ""} onChange={e => edit({...editor,result:e.target.value})} /></label>}
        {!editor.moveOnly && <label>Описание<Textarea value={editor.description} onChange={event => edit({ ...editor, description: event.target.value })} /></label>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button disabled={busy || (editor.moveOnly && !impact) || !editor.name.trim() || (isFunction && !editor.result?.trim())} onClick={save}>{impact || editor.moveOnly ? "Подтвердить перенос" : "Сохранить"}</Button>
      </DialogContent>}
    </Dialog>
  </section>
}
