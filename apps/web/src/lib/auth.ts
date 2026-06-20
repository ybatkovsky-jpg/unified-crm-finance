/**
 * NextAuth v5 Configuration
 *
 * Credentials provider with bcrypt password verification and JWT strategy.
 * This configuration handles authentication using email/password credentials.
 *
 * @see https://authjs.dev/reference/nextjs
 */

import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { prisma } from './db'

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    Credentials({
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          console.error('[AUTH] Missing credentials')
          return null
        }

        try {
          const user = await prisma.user.findUnique({
            where: { email: String(credentials.email) },
          })

          if (!user) {
            console.error('[AUTH] User not found:', credentials.email)
            return null
          }

          if (!user.passwordHash) {
            console.error('[AUTH] User has no password hash:', user.id)
            return null
          }

          const isPasswordValid = await bcrypt.compare(
            String(credentials.password),
            user.passwordHash
          )

          if (!isPasswordValid) {
            console.error('[AUTH] Invalid password for user:', user.email)
            return null
          }

          console.log('[AUTH] User authenticated successfully:', user.email)

          return {
            id: user.id,
            email: user.email,
            name: user.name,
          }
        } catch (error) {
          console.error('[AUTH] Authorization error:', error)
          return null
        }
      },
    }),
  ],
  session: {
    strategy: 'jwt',
  },
  pages: {
    signIn: '/login',
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id
        token.email = user.email
      }
      return token
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string
        session.user.email = token.email as string
      }
      return session
    },
  },
})
