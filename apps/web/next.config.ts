import type { NextConfig } from 'next'

// Security headers (best-practices audit 2026-07):
// Inline framework scripts are retained pending a nonce-based CSP design.
// unsafe-eval is needed for development/HMR only, never for production.
// HSTS belongs at the verified HTTPS reverse proxy, not the loopback HTTP app.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'" + (process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ""),
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  },
]

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Explicitly set the root directory for Turbopack
  // This prevents issues when there are multiple lockfiles in parent directories
  turbopack: {
    root: process.cwd(),
  },
  // По умолчанию — стандартный ".next". Через NEXT_DIST_DIR можно изолировать
  // артефакты dev-режима от production-сборки (совместное использование одного
  // .next между webpack-dev и turbopack-build приводит к битому кэшу и OOM).
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ]
  },
}

export default nextConfig
