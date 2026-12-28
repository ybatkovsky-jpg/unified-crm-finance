import "../globals.css"
import { AppShell } from "@/components/layout/app-shell"
import {getSession} from "@/lib/auth/session"
import {learningModuleEnabled} from "@/lib/auth/pilot-scope"
import {redirect} from "next/navigation"

/**
 * Layout for the authenticated app surface. All business pages live under this
 * route group (so the URL is unchanged) and inherit the sidebar + topbar shell.
 * `/login` and `/` are intentionally outside this group and render without it.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if(!await getSession())redirect('/login')
  return <AppShell learningEnabled={learningModuleEnabled()}>{children}</AppShell>
}
