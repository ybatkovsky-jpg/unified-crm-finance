"use client"
import { useTheme } from "next-themes"
import { useEffect, useState } from "react"
import { Sun, Moon, Monitor } from "lucide-react"
import { Button } from "@/components/ui/button"

const modes = ["system", "light", "dark"] as const
const labels = { system: "Системная", light: "Светлая", dark: "Тёмная" }

export function ThemeToggle() {
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const current = mounted && (theme === "light" || theme === "dark") ? theme : "system"
  const next = modes[(modes.indexOf(current) + 1) % modes.length]
  const Icon = current === "light" ? Sun : current === "dark" ? Moon : Monitor
  const label = `Тема: ${labels[current]}. Следующая: ${labels[next]}`
  return <Button variant="ghost" size="icon-sm" disabled={!mounted} onClick={() => setTheme(next)} title={label} aria-label={label}><Icon className="size-4" /></Button>
}
