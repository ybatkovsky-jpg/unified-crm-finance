/**
 * Navigation configuration — single source of truth for the app shell.
 *
 * Used by both the Sidebar (renders sections + icons) and the Topbar (renders
 * the active section's children as a sub-nav). Grouping mirrors the route
 * tree under src/app/(app).
 */

import type { LucideIcon } from "lucide-react"
import { hasSection, isRoleCode, pathToSection } from "@/lib/auth/roles"
import {
  Users,
  BookOpen,
  ShoppingCart,
  Wallet,
  BarChart3,
  Settings,
  LayoutDashboard,
  Contact,
  Handshake,
  FolderKanban,
  Building2,
  FileText,
  CheckSquare,
  Package,
  Truck,
  Receipt,
  ArrowRightLeft,
  CreditCard,
  Split,
  Gauge,
  TrendingUp,
  Boxes,
  UserCog,
  Landmark,
  Scale,
  Calculator,
  FileBarChart,
  GitCompareArrows,
  Banknote,
  Tags,
  ListTodo,
  CalendarClock,
  UsersRound,
  Network,
  Image,
} from "lucide-react"

export interface NavChild {
  label: string
  href: string
  icon: LucideIcon
}

export interface NavSection {
  /** Stable id used as framer-motion layoutId + active-section key. */
  id: string
  label: string
  /** Root path used to detect which section is active. */
  matchPrefix: string
  icon: LucideIcon
  /** Director-only sections are filtered out for other roles. */
  directorOnly?: boolean
  children: NavChild[]
}

export const NAV_SECTIONS: NavSection[] = [
  {
    id: "crm",
    label: "Клиенты и продажи",
    matchPrefix: "/crm",
    icon: LayoutDashboard,
    children: [
      { label: "Контакты", href: "/crm/contacts", icon: Contact },
      { label: "Сделки", href: "/deals", icon: Handshake },
      { label: "Заказы", href: "/projects", icon: FolderKanban },
      { label: "Договоры", href: "/contracts", icon: FileText },
    ],
  },
  {
    id: "tasks",
    label: "Задачи",
    matchPrefix: "/tasks",
    icon: ListTodo,
    children: [
      { label: "Мои задачи", href: "/tasks", icon: CheckSquare },
      { label: "Просроченные", href: "/tasks/overdue", icon: CalendarClock },
      { label: "Все задачи", href: "/tasks/all", icon: UsersRound },
    ],
  },
  {
    id: "calendar",
    label: "Календарь",
    matchPrefix: "/calendar",
    icon: CalendarClock,
    children: [
      { label: "Мой календарь", href: "/calendar", icon: CalendarClock },
      { label: "Синхронизация", href: "/calendar/sync", icon: Settings },
    ],
  },
  {
    id: "org",
    label: "Орг-платформа",
    matchPrefix: "/org",
    icon: Network,
    children: [
      { label: "Мои обязанности", href: "/org/duties", icon: Network },
      { label: "Бизнес-процессы", href: "/org/processes", icon: Network },
      { label: "Внутренние проекты", href: "/org/projects", icon: FolderKanban },
      { label: "Доска задач", href: "/org/board", icon: ListTodo },
      { label: "Шаблоны задач", href: "/org/templates", icon: CalendarClock },
      { label: "Структура", href: "/org/structure", icon: Network },
    ],
  },
  {
    id: "procurement",
    label: "Закупки",
    matchPrefix: "/procurement",
    icon: ShoppingCart,
    children: [
      { label: "Контрагенты", href: "/procurement/counterparties", icon: Building2 },
      { label: "Заявки", href: "/procurement/purchase-requests", icon: FileText },
      { label: "Счета", href: "/procurement/invoices", icon: Receipt },
      { label: "Согласование", href: "/procurement/approvals", icon: CheckSquare },
      { label: "Склад", href: "/procurement/warehouse", icon: Package },
      { label: "Поставки", href: "/procurement/deliveries", icon: Truck },
    ],
  },
  {
    id: "finance",
    label: "Финансы",
    matchPrefix: "/finance",
    icon: Wallet,
    children: [
      { label: "Обзор", href: "/finance", icon: LayoutDashboard },
      { label: "Транзакции", href: "/finance/transactions", icon: ArrowRightLeft },
      { label: "Платежи", href: "/finance/payments", icon: CreditCard },
      { label: "Банк-выписки", href: "/finance/statements", icon: Landmark },
      { label: "Долги", href: "/finance/debts", icon: Scale },
      { label: "Категории", href: "/finance/categories", icon: Split },
    ],
  },
  {
    id: "accounting",
    label: "Учёт",
    matchPrefix: "/accounting",
    icon: Calculator,
    children: [
      { label: "Обзор", href: "/accounting", icon: LayoutDashboard },
      { label: "Прибыли и убытки", href: "/accounting/pnl", icon: FileBarChart },
      { label: "План/факт", href: "/accounting/plan-fact", icon: GitCompareArrows },
      { label: "ДДС", href: "/accounting/cashflow", icon: Banknote },
      { label: "Статьи расходов", href: "/accounting/articles", icon: Tags },
    ],
  },
  {
    id: "analytics",
    label: "Аналитика",
    matchPrefix: "/analytics",
    icon: BarChart3,
    children: [
      { label: "Обзор", href: "/analytics", icon: LayoutDashboard },
      { label: "Воронка", href: "/analytics/funnel", icon: Split },
      { label: "Маржа", href: "/analytics/margin", icon: Gauge },
      { label: "Закупки", href: "/analytics/procurement", icon: Boxes },
      { label: "Команда", href: "/analytics/team", icon: TrendingUp },
    ],
  },
  {
    id: "learning",
    label: "Обучение",
    matchPrefix: "/learning",
    icon: BookOpen,
    children: [{ label: "Моё обучение", href: "/learning", icon: BookOpen }],
  },
  {
    id: "settings",
    label: "Настройки",
    matchPrefix: "/settings",
    icon: Settings,
    directorOnly: true,
    children: [
      { label: "Общие", href: "/settings/general", icon: Image },
      { label: "Пользователи", href: "/settings/users", icon: UserCog },
    ],
  },
]

/**
 * Resolve the active nav section for a given pathname.
 *
 * Матчит по полному списку разделов (без фильтра directorOnly) — сам факт
 * нахождения пользователя на `/settings` означает, что у него есть доступ.
 * directorOnly фильтруется отдельно в Sidebar при отрисовке списка.
 * Falls back to "crm" (the app default route) when nothing matches.
 */
export function getActiveSection(pathname: string): NavSection {
  const sections = NAV_SECTIONS

  // Прямое совпадение по matchPrefix
  const matched = sections.find(
    (s) => pathname === s.matchPrefix || pathname.startsWith(s.matchPrefix + "/")
  )
  if (matched) return matched

  // CRM включает /deals, /projects, /contracts (не под /crm)
  const crmSection = sections.find((s) => s.id === "crm")
  if (crmSection && (
    pathname.startsWith("/deals") ||
    pathname.startsWith("/projects") ||
    pathname.startsWith("/contracts")
  )) {
    return crmSection
  }

  return sections[0]
}

/**
 * Navigation visibility mirrors existing section and report API permissions.
 * This is a presentation filter, not an authorization boundary.
 */
export function canShowNavPath(href: string, roleCodes: readonly string[]): boolean {
  const roles = roleCodes.filter(isRoleCode)
  // Личные настройки Google Календаря доступны каждому пользователю с ролью.
  if (href === "/calendar" || href === "/calendar/sync") return roles.length > 0
  const section = pathToSection(href)
  if (!section || !hasSection(roles, section)) return false
  switch (href) {
    case "/analytics/funnel": return hasSection(roles, "crm")
    case "/analytics/margin": return hasSection(roles, "finance")
    case "/analytics/team": return roles.includes("admin") || roles.includes("director")
    case "/analytics/procurement": return roles.includes("admin") || roles.includes("director") || roles.includes("supply")
    default: return true
  }
}

/** Preserve the orders entry for project-only roles inside the CRM nav group. */
export function visibleNavSection(section: NavSection, roleCodes: readonly string[], opts?: { learningEnabled?: boolean }): NavSection {
  // REL-03-FIX-01: выключенный серверный модуль обучения скрывается из навигации.
  if (section.id === "learning" && opts?.learningEnabled === false) return { ...section, children: [] }
  const children = section.children.filter(child => canShowNavPath(child.href, roleCodes))
  const label = section.id === "crm" && !children.some(child => child.href === "/deals") && children.some(child => child.href === "/projects")
    ? "Заказы" : section.label
  return { ...section, label, children }
}

export function visibleNavSections(roleCodes: readonly string[], opts?: { learningEnabled?: boolean }): NavSection[] {
  return NAV_SECTIONS.map(section => visibleNavSection(section, roleCodes, opts)).filter(section => section.children.length > 0)
}

/** Users icon re-exported for the sidebar footer avatar fallback. */
export { Users }
