"use client"

import Link from "next/link"
import { useState } from "react"
import { Background, Controls, Handle, Position, ReactFlow, type Node, type NodeProps } from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import { Building2, Crown, Pencil, Plus, UserPlus } from "lucide-react"
import { createFunction, updateDepartment, updateFunction, type DepartmentData, type FunctionData } from "@/lib/api/org"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

type Editor = { kind: "department" | "function" | "new"; id: string; name: string; description: string }
type Branch = Node<{
  department: DepartmentData
  functions: FunctionData[]
  edit: (editor: Editor) => void
  assign: (fn: FunctionData) => void
  accent: string
}, "branch">

function DepartmentCard({ data }: NodeProps<Branch>) {
  const { department, functions, edit, assign, accent } = data
  return <div className="w-72 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-md">
    <Handle type="target" position={Position.Top} className="invisible" />
    <div className="flex items-center gap-2 border-t-4 bg-muted/60 p-4" style={{ borderColor: accent }}>
      <Building2 className="size-5 shrink-0" style={{ color: accent }} />
      <button className="nodrag flex flex-1 items-center justify-between gap-2 text-left font-semibold hover:underline"
        onClick={() => edit({ kind: "department", id: department.id, name: department.name, description: department.description ?? "" })}>
        <span className="min-w-0 break-words">{department.name}</span><Pencil className="size-4 shrink-0" />
      </button>
    </div>
    {department.description && <p className="break-words px-4 pt-3 text-xs text-muted-foreground">{department.description}</p>}
    <div className="divide-y px-4">
      {functions.map(fn => <div key={fn.id} className="space-y-2 py-3">
        <div className="flex items-center justify-between gap-2">
          <button className="nodrag min-w-0 break-words text-left text-sm font-medium hover:underline"
            onClick={() => edit({ kind: "function", id: fn.id, name: fn.name, description: fn.description ?? "" })}>{fn.name}</button>
          <button className="nodrag rounded-md p-2 text-muted-foreground hover:bg-muted" aria-label={"Назначить сотрудника — " + fn.name} onClick={() => assign(fn)}><UserPlus className="size-4" /></button>
        </div>
        <Link className="nodrag text-xs font-medium text-primary underline-offset-4 hover:underline" href={"/org/duties?edit=" + encodeURIComponent(fn.id)}>Обязанности и замещения →</Link>
        {fn.description && <p className="break-words text-xs text-muted-foreground">{fn.description}</p>}
        {fn.FunctionAssignment?.length ? fn.FunctionAssignment.map(a =>
          <div className="flex items-center gap-2 text-xs" key={a.id}>
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted font-semibold">{(a.User.name || a.User.email).slice(0, 1)}</span>
            <span className="break-all">{a.User.name || a.User.email}</span>
            {a.role === "head" && <Crown aria-label="Руководитель" className="size-4 shrink-0 text-amber-600" />}
          </div>) : <p className="text-xs text-muted-foreground">Нет назначений</p>}
      </div>)}
      <Button className="nodrag my-2 w-full" variant="ghost" onClick={() => edit({ kind: "new", id: department.id, name: "", description: "" })}><Plus />Добавить функцию</Button>
    </div>
  </div>
}

const nodeTypes = { branch: DepartmentCard }
const accents = ["#328479", "#b67c44", "#587cad", "#916a9f", "#718946"]

export function OrgChart({ departments, functions, assign, refresh }: {
  departments: DepartmentData[]
  functions: FunctionData[]
  assign: (fn: FunctionData) => void
  refresh: () => Promise<void>
}) {
  const [editor, edit] = useState<Editor>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const branches: Branch[] = departments.map((department, index) => ({
    id: department.id, type: "branch", position: { x: index * 320, y: 120 },
    data: { department, functions: functions.filter(fn => fn.departmentId === department.id),
      edit, assign, accent: accents[index % accents.length] },
  }))
  const root: Node = {
    id: "company", type: "input", position: { x: (branches.length - 1) * 160 + 44, y: 0 },
    data: { label: <strong>ПРО Мебель</strong> },
    style: { background: "var(--primary)", color: "var(--primary-foreground)", width: 200, borderRadius: 12, border: 0, fontSize: 17, padding: 15 },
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
  return <>
    <div className="mb-3 text-sm text-muted-foreground">Нажмите на название для редактирования. Перемещайте схему и меняйте масштаб для обзора.</div>
    <div className="h-[68vh] min-h-96 overflow-hidden rounded-xl border bg-muted/30">
      <ReactFlow nodes={[root, ...branches]} nodeTypes={nodeTypes} nodesConnectable={false} nodesDraggable={false}
        fitView fitViewOptions={{ padding: 0.1, minZoom: 0.15, maxZoom: 1 }} minZoom={0.15} maxZoom={1.6}
        edges={branches.map(branch => ({ id: "to-" + branch.id, source: root.id, target: branch.id,
          type: "smoothstep", style: { stroke: branch.data.accent, strokeWidth: 2 } }))}>
        <Background gap={20} color="var(--border)" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
    <Dialog open={Boolean(editor)} onOpenChange={open => { if (!open && !busy) { edit(undefined); setError("") } }}>
      {editor && <DialogContent>
        <DialogTitle>{editor.kind === "new" ? "Добавить функцию" : editor.kind === "department" ? "Изменить отдел" : "Изменить функцию"}</DialogTitle>
        <label>Название<Input value={editor.name} onChange={event => edit({ ...editor, name: event.target.value })} /></label>
        <label>Описание<Textarea value={editor.description} onChange={event => edit({ ...editor, description: event.target.value })} /></label>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button disabled={busy || !editor.name.trim()} onClick={save}>Сохранить</Button>
      </DialogContent>}
    </Dialog>
  </>
}
