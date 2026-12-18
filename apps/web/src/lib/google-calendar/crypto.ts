/**
 * Шифрование OAuth-токенов Google Календаря в БД.
 *
 * AES-256-GCM, ключ = SHA-256("google-calendar-token:" + AUTH_SECRET).
 * Формат: v1.<iv base64url>.<authTag base64url>.<ciphertext base64url>.
 * При смене AUTH_SECRET старые токены перестанут расшифровываться —
 * пользователю потребуется подключить календарь заново.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"

const VERSION = "v1"

function deriveKey(secret: string | undefined): Buffer {
  if (!secret) throw new Error("AUTH_SECRET is required to encrypt Google tokens")
  return createHash("sha256").update(`google-calendar-token:${secret}`).digest()
}

export function encryptSecret(plain: string, secret: string | undefined = process.env.AUTH_SECRET): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv)
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".")
}

export function decryptSecret(payload: string, secret: string | undefined = process.env.AUTH_SECRET): string {
  const parts = payload.split(".")
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Unsupported encrypted secret format")
  }
  const iv = Buffer.from(parts[1], "base64url")
  const tag = Buffer.from(parts[2], "base64url")
  const data = Buffer.from(parts[3], "base64url")
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Invalid encrypted secret format")

  const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
}
