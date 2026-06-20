/**
 * NextAuth API Route Handler
 *
 * Exports the NextAuth handlers for /api/auth/* endpoints.
 * This route handles all authentication operations including:
 * - /api/auth/signin - Sign in page
 * - /api/auth/signout - Sign out
 * - /api/auth/callback - OAuth callbacks
 * - /api/auth/session - Get current session
 * - /api/auth/csrf - CSRF token
 * - /api/auth/providers - Get configured providers
 *
 * @see https://authjs.dev/reference/nextjs
 */

import { handlers } from '@/lib/auth'

export const { GET, POST } = handlers
