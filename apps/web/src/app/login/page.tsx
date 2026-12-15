"use client"

import { useState, Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { SpaceField, SpaceControls } from "./space-field"
import "./luxe.css"

/**
 * Inner login form. Extracted so `useSearchParams()` runs inside a Suspense
 * boundary — required by Next for pages that can be statically prerendered.
 */
function LoginForm() {
  const router = useRouter()
  const params = useSearchParams()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (loading) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      })
      const data = await res.json().catch(() => ({} as Record<string, unknown>))
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Ошибка входа")
        setLoading(false)
        return
      }
      const next = params.get("next") || "/"
      // Permit same-origin application paths only, not script or external URLs.
      let target = "/"
      if (next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") && !/[\x00-\x1f\x7f]/.test(next)) {
        const candidate = new URL(next, window.location.origin)
        if (candidate.origin === window.location.origin && !candidate.pathname.startsWith("//")) target = candidate.pathname + candidate.search + candidate.hash
      }
      router.push(target)
      router.refresh()
    } catch {
      setError("Сеть недоступна")
      setLoading(false)
    }
  }

  return (
    <main className="luxe-login">
      <img className="luxe-interior" src="/signature/interior.webp" alt="" aria-hidden="true" fetchPriority="high" decoding="async" />
      <SpaceField paused={paused || loading} speed={speed} />
      <SpaceControls paused={paused || loading} speed={speed} onPause={()=>setPaused(v=>!v)} onSpeed={setSpeed}/>
      <div className="luxe-brand">
        <img src="/signature/brand.webp" alt="Фирменный знак ПРО Мебель" width={220} height={220} decoding="async"/>
        <h1>ПРО МЕБЕЛЬ</h1><p>КАЧЕСТВО И ИНДИВИДУАЛЬНОСТЬ</p>
      </div>
      <div className="luxe-form-wrap">
        <form className="luxe-form" onSubmit={handleSubmit} aria-busy={loading}>
          <div className="luxe-eyebrow">ЕДИНАЯ СИСТЕМА УПРАВЛЕНИЯ</div>
          <h2>Рабочее пространство</h2>
          <p className="luxe-sub">Единая система управления компанией</p>
          {error && <div role="alert" className="luxe-error">{error}</div>}
          <label htmlFor="login-email">Электронная почта</label>
          <input id="login-email" type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required />
          <label htmlFor="login-password">Пароль</label>
          <input id="login-password" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required placeholder="••••••••"/>
          <button type="submit" className="luxe-submit" disabled={loading}>{loading?"Вход…":"Войти"}</button>
        </form>
      </div>
    </main>
  )
}

/**
 * Default export — wraps the form in a Suspense boundary so the page can be
 * statically prerendered despite `useSearchParams()` usage.
 */
export default function LoginPage() {
  return (
    <Suspense fallback={<main className="luxe-login" aria-busy="true"><img className="luxe-interior" src="/signature/interior.webp" alt="" aria-hidden="true" fetchPriority="high" decoding="async" /></main>}>
      <LoginForm />
    </Suspense>
  )
}
