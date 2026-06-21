/**
 * Dashboard Layout Component
 *
 * Shared layout wrapper for all dashboard pages.
 * Provides consistent sidebar (desktop) / mobile sheet navigation
 * and header with theme toggle across the app.
 *
 * @see apps/web/src/components/sidebar.tsx
 * @see apps/web/src/components/header.tsx
 */

import { Header } from '@/components/header'
import { Sidebar } from '@/components/sidebar'
import { cn } from '@/lib/utils'

interface DashboardLayoutProps {
  children: React.ReactNode
  className?: string
}

export function DashboardLayout({ children, className }: DashboardLayoutProps) {
  return (
    <div className={cn('min-h-screen bg-background', className)}>
      {/* Desktop Sidebar */}
      <div className="hidden md:fixed md:inset-y-0 md:z-30 md:flex md:w-64">
        <Sidebar />
      </div>

      {/* Main Content Area */}
      <div className="md:pl-64">
        <Header />
        <main className="p-6">
          {children}
        </main>
      </div>
    </div>
  )
}
