"use client"
import { useEffect, useRef, useState } from "react"
import { MotionConfig } from "framer-motion"
import { Sidebar } from "./sidebar"
import { Topbar } from "./topbar"

const COLLAPSE_KEY = "pm.sidebar.collapsed"

export function AppShell({ children, learningEnabled = true }: { children: React.ReactNode; learningEnabled?: boolean }) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const wasMobileOpen = useRef(false)
  useEffect(() => {
    if (wasMobileOpen.current && !mobileOpen) {
      const trigger = document.getElementById("mobile-menu-trigger")
      if (trigger?.getClientRects().length) trigger.focus()
    }
    wasMobileOpen.current = mobileOpen
  }, [mobileOpen])
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)")
    const handle = () => { if (desktop.matches) setMobileOpen(false) }
    desktop.addEventListener("change", handle)
    handle()
    return () => desktop.removeEventListener("change", handle)
  }, [])
  useEffect(() => {
    try { setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1") } catch { /* storage unavailable */ }
  }, [])
  function toggleCollapse() {
    const next = !collapsed
    setCollapsed(next)
    try { localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0") } catch { /* storage unavailable */ }
  }
  return (
    <MotionConfig reducedMotion="user">
      <div data-app-shell className="min-h-dvh min-w-0" style={{ "--active-sidebar-width": collapsed ? "var(--sidebar-width-collapsed)" : "var(--sidebar-width)" } as React.CSSProperties}>
        <Sidebar mobileOpen={mobileOpen} onMobileClose={() => setMobileOpen(false)} collapsed={collapsed} onToggleCollapse={toggleCollapse} learningEnabled={learningEnabled} />
        <div inert={mobileOpen || undefined} className="flex min-h-dvh min-w-0 flex-col bg-background lg:pl-[var(--active-sidebar-width)] lg:transition-[padding-left] lg:duration-[var(--signature-panel)] lg:ease-out motion-reduce:transition-none">
          <Topbar mobileOpen={mobileOpen} onOpenMobile={() => setMobileOpen(true)} learningEnabled={learningEnabled} />
          <main className="signature-workspace min-w-0 flex-1">{children}</main>
        </div>
      </div>
    </MotionConfig>
  )
}
