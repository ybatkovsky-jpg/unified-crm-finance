import { describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret } from '@/lib/google-calendar/crypto'

describe('google calendar token encryption', () => {
  const secret = 'test-auth-secret'

  it('round-trips a refresh token and does not expose plaintext', () => {
    const token = '1//0g-example-refresh-token'
    const encrypted = encryptSecret(token, secret)
    expect(encrypted).not.toContain(token)
    expect(encrypted.startsWith('v1.')).toBe(true)
    expect(decryptSecret(encrypted, secret)).toBe(token)
  })

  it('uses a fresh IV for every encryption', () => {
    expect(encryptSecret('same', secret)).not.toBe(encryptSecret('same', secret))
  })

  it('fails with a wrong secret or tampered payload', () => {
    const encrypted = encryptSecret('token-value', secret)
    expect(() => decryptSecret(encrypted, 'another-secret')).toThrow()
    const parts = encrypted.split('.')
    // Меняем реальный байт шифртекста: правка последнего base64url-символа
    // может не изменить декодированные байты (неиспользуемые биты последнего символа).
    const bytes = Buffer.from(parts[3], 'base64url')
    bytes[0] ^= 0xff
    parts[3] = bytes.toString('base64url')
    expect(() => decryptSecret(parts.join('.'), secret)).toThrow()
    expect(() => decryptSecret('not-a-secret', secret)).toThrow()
  })

  it('requires AUTH_SECRET-derived key material', () => {
    expect(() => encryptSecret('token', undefined)).toThrow()
  })
})
