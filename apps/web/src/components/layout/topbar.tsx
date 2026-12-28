"use client"

/**
 * Top bar: active-section title + sub-nav (child page links), with the
 * notification bell, theme toggle, and user menu on the right. On mobile the
 * sub-nav collapses into a horizontal scroll and a burger opens the Sidebar.
 */
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useState, useRef, useEffect } from "react"
import { motion, AnimatePresence, useReducedMotion } from "framer-motion"
import { signatureMotion } from "@/lib/signature-motion"
import { Menu, LogOut, User as UserIcon, CalendarClock } from "lucide-react"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { NotificationBell } from "@/components/notification-bell"
import { ThemeToggle } from "./theme-toggle"
import { ContextHelp } from "@/components/learning/context-help"
import { GlobalSearch } from "./global-search"
import { getActiveSection, visibleNavSection } from "./nav-config"
import { useMe } from "./use-me"

export function Topbar({ onOpenMobile, mobileOpen, learningEnabled = true }: { onOpenMobile: () => void; mobileOpen: boolean; learningEnabled?: boolean }) {
  const pathname = usePathname()
  const router = useRouter()
  const reduceMotion = useReducedMotion()
  const { me } = useMe()

  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

const activeSection = visibleNavSection(getActiveSection(pathname), me?.roleCodes ?? [], { learningEnabled })

  // Close user menu on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false) }
    if (menuOpen) {
      document.addEventListener("mousedown", handler)
      document.addEventListener("keydown", escape)
    }
    return () => {
      document.removeEventListener("mousedown", handler)
      document.removeEventListener("keydown", escape)
    }
  }, [menuOpen])

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" })
    router.push("/login")
    router.refresh()
  }

  return (
    <header
      className="sticky top-0 z-20 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-card px-3 py-2 sm:px-4 lg:h-[var(--topbar-height)] lg:flex-nowrap lg:py-0"
    >
      {/* Mobile burger */}
      <button
        onClick={onOpenMobile}
        className="grid size-10 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted lg:hidden"
        id="mobile-menu-trigger"
        aria-expanded={mobileOpen}
        aria-haspopup="dialog"
        aria-controls={mobileOpen ? "mobile-menu-drawer" : undefined}
        aria-label="Открыть меню"
      >
        <Menu className="size-5" />
      </button>

      {/* Section title + sub-nav */}
      <div className="order-last flex w-full min-w-0 items-center gap-4 border-t pt-1.5 lg:order-none lg:w-auto lg:flex-1 lg:border-0 lg:pt-0">
        <span className="hidden shrink-0 text-sm font-semibold tracking-tight xl:block">
          {activeSection.label}
        </span>

        {/* Sub-nav: child page links, animated on section change */}
        <div className="relative min-w-0 flex-1">
            <motion.nav
              key={activeSection.id}
              initial={reduceMotion ? false : { opacity: 0, y: -2 }}
              animate={{ opacity: 1, y: 0 }}
              transition={signatureMotion.standard}
              aria-label="Разделы текущего меню"
              className="flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5"
            >
              {activeSection.children.map((child) => {
                const isActive =
                  pathname === child.href || (pathname.startsWith(child.href + "/") && !activeSection.children.some(other => other.href !== child.href && other.href.startsWith(child.href + "/") && (pathname === other.href || pathname.startsWith(other.href + "/"))))
                return (
                  <Link
                    key={child.href}
                    href={child.href}
                    className={cn(
                      buttonVariants({ variant: isActive ? "secondary" : "ghost", size: "sm" }),
                      "shrink-0", isActive && "bg-accent text-accent-foreground"
                    )}
                    aria-current={isActive ? "page" : undefined}
                  >
                    {child.label}
                  </Link>
                )
              })}
            </motion.nav>
        </div>
      </div>

      {/* Global search */}
      <GlobalSearch />

      {/* Right cluster */}
      <div className="ml-auto flex shrink-0 items-center gap-1 lg:ml-0">
        <ContextHelp />
        <ThemeToggle />
        <NotificationBell />

        {/* User menu */}
        <div className="relative" ref={menuRef}>
          <button
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Меню пользователя"
            aria-expanded={menuOpen}
            className="flex min-h-10 items-center gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-muted lg:min-h-8"
          >
            <span className="grid size-7 place-items-center rounded-md border border-primary/25 bg-primary/10 text-primary">
              <UserIcon className="size-4" />
            </span>
            {me?.name && (
              <span className="hidden max-w-28 truncate text-xs font-medium sm:block">
                {me.name}
              </span>
            )}
          </button>

          <AnimatePresence>
            {menuOpen && (
              <motion.div
                initial={reduceMotion ? false : { opacity: 0, scale: 0.99, y: -2 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={reduceMotion ? { opacity: 1 } : { opacity: 0, scale: 0.99, y: -2 }}
                transition={reduceMotion ? { duration: 0 } : signatureMotion.standard}
                className="absolute right-0 top-full mt-1.5 w-52 max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border bg-popover shadow-lg"
              >
                <div className="border-b px-3 py-2.5">
                  <p className="truncate text-sm font-medium">{me?.name ?? "Пользователь"}</p>
                  {me?.email && (
                    <p className="truncate text-xs text-muted-foreground">{me.email}</p>
                  )}
                </div>
                <Link
                  href="/calendar"
                  onClick={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <CalendarClock className="size-4" />
                  Google Календарь
                </Link>
                <button
                  onClick={handleLogout}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <LogOut className="size-4" />
                  Выйти
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </header>
  )
}
