"use client"

import { useEffect } from "react"
import { RefreshCwIcon, AlertTriangleIcon } from "lucide-react"

/**
 * Root-level error boundary for the entire application.
 * Catches render errors outside of the (app) route group (login page, etc.).
 */
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error("Root error:", error)
  }, [error])

  return (
    <div className="root-error-surface">
      <style>{` .root-error-surface { box-sizing:border-box; position:fixed; inset:0; display:grid; place-items:center; padding:24px; background:var(--background,#F2EFE9); color:var(--foreground,#262521); font-family:system-ui,sans-serif; text-align:center; } .dark .root-error-surface { background:var(--background,#0D0F12); color:var(--foreground,#EDECE8); } .root-error-surface > div { max-width:448px; display:flex; flex-direction:column; align-items:center; gap:16px; } .root-error-surface h2 { font-size:18px; margin:0; } .root-error-surface p { font-size:14px; line-height:1.5; margin:0; } .root-error-surface button { display:flex; align-items:center; gap:8px; border:1px solid currentColor; border-radius:8px; padding:10px 16px; background:transparent; color:inherit; font:inherit; cursor:pointer; } .root-error-surface button:focus-visible { outline:2px solid #BFA16D; outline-offset:3px; } `}</style>
      <div >
        <AlertTriangleIcon size={48} color="#A63D3D" aria-hidden="true" />
        <h2>Критическая ошибка</h2>
        <p>
          Произошла непредвиденная ошибка. Попробуйте обновить страницу.
        </p>
        <button type="button" onClick={reset}>
          <RefreshCwIcon size={16} aria-hidden="true" />
          <span>Повторить</span>
        </button>
      </div>
    </div>
  )
}
