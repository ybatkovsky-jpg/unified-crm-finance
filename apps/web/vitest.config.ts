import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // Unit-test workers must not depend on deployment authentication secrets.
    env: {
      AUTH_SECRET: process.env.AUTH_SECRET || 'vitest-only-auth-secret-not-for-production-runtime',
    },
    include: ['src/__tests__/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
})
