/**
 * NextAuth Middleware
 *
 * Protects /dashboard/* routes by requiring authentication.
 * Unauthenticated users are redirected to /login.
 * Authenticated users accessing /login are redirected to /dashboard.
 *
 * @see https://authjs.dev/reference/nextjs#middleware
 */

import { auth } from './lib/auth'

export default auth((req) => {
  const { pathname } = req.nextUrl
  const isAuthenticated = !!req.auth
  const isLoggedInPage = pathname.startsWith('/login')
  const isProtectedRoute = pathname.startsWith('/dashboard')

  // Redirect authenticated users away from login page
  if (isAuthenticated && isLoggedInPage) {
    console.log('[MIDDLEWARE] Authenticated user accessing /login, redirecting to /dashboard')
    return Response.redirect(new URL('/dashboard', req.url))
  }

  // Protect dashboard routes
  if (!isAuthenticated && isProtectedRoute) {
    console.log('[MIDDLEWARE] Unauthenticated user accessing protected route, redirecting to /login')
    return Response.redirect(new URL('/login', req.url))
  }
})

// Configure which routes the middleware should run on
export const config = {
  matcher: ['/dashboard/:path*', '/login'],
}
