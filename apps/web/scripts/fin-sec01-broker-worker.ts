/** Isolated SEC01 test broker process. Receives one request over stdin, never logs grants or keys. */
import { PrismaClient } from '@prisma/client'
import { createTrustedSessionAuthority } from '@/server/finance-auth-broker/session-authority'
import { issueReceiptGrant } from '@/server/finance-auth-broker/issue-grant'
import type { ReceiptOperation } from '@/lib/finance/receipt-grant-contract'

function key(name: string): Buffer {
  const value = process.env[name]
  if (!value || !/^[a-f0-9]{64}$/i.test(value)) throw new Error('BROKER_CONFIGURATION')
  return Buffer.from(value, 'hex')
}

async function main() {
  const url = new URL(process.env.FIN_BROKER_DATABASE_URL ?? '')
  if (process.env.FIN_BROKER_TEST !== '1' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      !/^\/fin_dl_test_[a-z0-9_]+$/.test(url.pathname)) throw new Error('BROKER_CONFIGURATION')
  const db = new PrismaClient({ datasourceUrl: url.toString() })
  try {
    const signingKey = key('FIN_BROKER_HMAC_KEY')
    const sessionKey = key('FIN_BROKER_SESSION_KEY')
    const authority = createTrustedSessionAuthority({
      db, sessionVerificationKey: sessionKey,
      issuer: 'crm-broker-test', audience: 'crm-broker-users',
      activeSigningKey: async () => ({
        version: process.env.FIN_BROKER_KEY_VERSION ?? '',
        material: signingKey, status: 'ACTIVE',
        validFrom: Number(process.env.FIN_BROKER_KEY_VALID_FROM),
        validUntil: Number(process.env.FIN_BROKER_KEY_VALID_UNTIL),
      }),
    })
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of process.stdin) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      length += buffer.length
      if (length > 65536) throw new Error('BROKER_REQUEST_TOO_LARGE')
      chunks.push(buffer)
    }
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      sessionToken: string; operation: ReceiptOperation
    }
    const grant = await issueReceiptGrant(authority, request.sessionToken, request.operation)
    process.stdout.write(JSON.stringify(grant))
  } finally {
    await db.$disconnect()
  }
}

main().catch(() => {
  process.stdout.write(JSON.stringify({ error: 'GRANT_DENIED' }))
  process.exitCode = 1
})
