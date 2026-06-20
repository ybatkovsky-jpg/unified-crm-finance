/**
 * Login Page
 *
 * Page component that renders the login form for user authentication.
 * This page is configured as the signIn page in NextAuth configuration.
 *
 * Route: /login
 */

import { LoginForm } from '@/components/login-form'

export default function LoginPage() {
  return (
    <main className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="max-w-md w-full space-y-8">
        {/* Header */}
        <div className="text-center">
          <h1 className="text-3xl font-bold text-gray-900">
            Sign in to your account
          </h1>
          <p className="mt-2 text-sm text-gray-600">
            Enter your email and password to access the CRM
          </p>
        </div>

        {/* Login Form Card */}
        <div className="bg-white py-8 px-6 shadow-sm rounded-lg border border-gray-200">
          <LoginForm />
        </div>

        {/* Footer */}
        <div className="text-center text-sm text-gray-500">
          <p>Unified CRM & Finance System</p>
        </div>
      </div>
    </main>
  )
}
