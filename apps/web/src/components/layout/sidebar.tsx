"use client"

/**
 * Fixed left sidebar for the app shell.
 *
 * - Desktop: persistent, collapsible to an icon-only rail (state persisted to
 *   localStorage). Active section is highlighted with a spring-animated pill
 *   (framer-motion layoutId).
 * - Mobile: a slide-in drawer toggled from the Topbar burger.
 */
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { motion, useReducedMotion } from "framer-motion"
import { signatureMotion } from "@/lib/signature-motion"
import { Sofa, ChevronsLeft, ChevronsRight, X } from "lucide-react"

import { cn } from "@/lib/utils"
import { canShowNavPath, getActiveSection, visibleNavSections } from "./nav-config"
import { SECTION_HOME } from "./section-home"
import { useMe } from "./use-me"
import { useBrand } from "./use-brand"

export function Sidebar({ mobileOpen, onMobileClose, collapsed, onToggleCollapse, learningEnabled = true }: { mobileOpen: boolean; onMobileClose: () => void; collapsed: boolean; onToggleCollapse: () => void; learningEnabled?: boolean }) {
  const pathname = usePathname()
  const reduceMotion = useReducedMotion()
  const { me } = useMe()
  const { brand } = useBrand()

  const drawer = useRef<HTMLElement>(null)
  const closeRef = useRef(onMobileClose)
  closeRef.current = onMobileClose
  useEffect(() => {
    if (!mobileOpen || !drawer.current) return
    const root = drawer.current
    root.querySelector<HTMLElement>("[data-mobile-menu-close]")?.focus()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeRef.current(); return }
      if (event.key !== "Tab") return
      const items = [...root.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),[tabindex="0"]')].filter(el => el.getClientRects().length > 0 && el.tabIndex >= 0)
      if (!items.length) { event.preventDefault(); return }
      const first = items[0], last = items[items.length - 1]
      if (!root.contains(document.activeElement) || (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault(); (event.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener("keydown", handleKey)
    return () => { document.removeEventListener("keydown", handleKey); document.body.style.overflow = previousOverflow }
  }, [mobileOpen])
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const roleCodes = me?.roleCodes ?? []
  const sections = visibleNavSections(roleCodes, { learningEnabled })
  const activeSection = getActiveSection(pathname)

  const renderContent = (compact: boolean) => (
    <div className="flex h-full flex-col">
      {/* Brand + collapse toggle */}
      <Link
        href="/"
        aria-label="ПРО Мебель — главная"
        className={cn(
          "flex h-[var(--topbar-height)] shrink-0 items-center gap-2.5 border-b px-4",
          compact && "justify-center px-0", mobileOpen && !compact && "pr-12"
        )}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-sidebar-primary/35 bg-sidebar-accent text-sidebar-primary overflow-hidden">
          {brand?.logoUrl ? (
            <img
              src={brand.logoUrl}
              alt="Логотип"
              className="h-full w-full object-contain"
            />
          ) : (
            <Sofa className="size-4.5" />
          )}
        </span>
        {!compact && (
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="text-sm font-semibold tracking-tight text-sidebar-foreground">ПРО Мебель</span>
            <span className="text-[10px] tracking-wide text-sidebar-primary">СИСТЕМА УПРАВЛЕНИЯ</span>
          </span>
        )}
      </Link>

      {/* Sections */}
      <nav aria-label="Основное меню" className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
        {sections.map((section) => {
          const isActive = activeSection.id === section.id
          const Icon = section.icon
          return (
            <Link
              key={section.id}
              href={canShowNavPath(SECTION_HOME[section.id] ?? "", roleCodes) ? SECTION_HOME[section.id] : section.children[0].href}
              title={compact ? section.label : undefined}
              aria-label={section.label}
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                // Close mobile drawer on navigate
                if (mobileOpen) onMobileClose()
              }}
              className={cn(
                "group/section relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
                compact && "justify-center px-0",
                isActive
                  ? "text-sidebar-accent-foreground bg-sidebar-accent"
                  : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              )}
            >
              {isActive && mounted && (
                <motion.span
                  layoutId="sidebar-active"
                  className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-sidebar-primary"
                  transition={reduceMotion ? { duration: 0 } : signatureMotion.indicator}
                />
              )}
              <Icon className="relative size-4.5 shrink-0" />
              {!compact && <span className="relative min-w-0 break-words">{section.label}</span>}
            </Link>
          )
        })}
      </nav>

      {/* Collapse toggle (desktop only) — always visible */}
      <div className="hidden shrink-0 border-t p-2.5 lg:block">
        <button
          onClick={onToggleCollapse}
          aria-label={compact ? "Развернуть меню" : "Свернуть меню"}
          className={cn(
            "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
            compact && "justify-center px-0"
          )}
        >
          {compact ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
          {!compact && <span>Свернуть</span>}
        </button>
      </div>
    </div>
  )

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        data-slot="sidebar"
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden border-r bg-sidebar lg:block",
          "transition-[width] duration-[var(--signature-panel)] ease-out motion-reduce:transition-none"
        )}
        style={{ width: "var(--active-sidebar-width)" }}
      >
        {renderContent(collapsed)}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
          <>
            <motion.div
              initial={reduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={reduceMotion ? { duration: 0 } : signatureMotion.standard}
              onClick={onMobileClose}
              className="fixed inset-0 z-40 bg-black/50 lg:hidden"
            />
            <motion.aside
              ref={drawer}
              id="mobile-menu-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Основное меню"
              data-slot="sidebar"
              initial={reduceMotion ? false : { x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={reduceMotion ? { duration: 0 } : signatureMotion.panel}
              className="fixed inset-y-0 left-0 z-50 w-[var(--sidebar-width)] max-w-[calc(100vw-3rem)] border-r bg-sidebar shadow-xl lg:hidden"
            >
              <button
                onClick={onMobileClose}
                className="absolute right-1.5 top-1.5 z-10 grid size-10 place-items-center rounded-lg text-muted-foreground hover:bg-sidebar-accent"
                data-mobile-menu-close
                aria-label="Закрыть меню"
              >
                <X className="size-4" />
              </button>
              {renderContent(false)}
            </motion.aside>
          </>
      )}
    </>
  )
}
