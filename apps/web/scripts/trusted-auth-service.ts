import { PrismaClient } from '@prisma/client'
import { importPKCS8, importSPKI, SignJWT, jwtVerify } from 'jose'
import { createTrustedAuthService } from '@/server/finance-auth-broker/http-service'
import { createTrustedSessionIssuer } from '@/server/finance-auth-broker/trusted-session-issuer'
import { createTrustedSessionAuthority } from '@/server/finance-auth-broker/session-authority'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('BROKER_CONFIGURATION')
  return value
}

async function main() {
  const authDb = new PrismaClient({ datasourceUrl: required('AUTH_ISSUER_DATABASE_URL') })
  const grantDb = new PrismaClient({ datasourceUrl: required('AUTH_BROKER_DATABASE_URL') })
  try {
    const issuer = process.env.AUTH_ISSUER || 'pro-mebel-erp'
    const audience = process.env.AUTH_AUDIENCE || 'pro-mebel-erp-users'
    const privateKey = await importPKCS8(required('AUTH_TRUSTED_PRIVATE_KEY'), 'ES256')
    const publicKey = await importSPKI(required('AUTH_TRUSTED_PUBLIC_KEY'), 'ES256')
    const probe = await new SignJWT({}).setProtectedHeader({ alg: 'ES256' }).setIssuer(issuer).setAudience(audience).sign(privateKey)
    await jwtVerify(probe, publicKey, { issuer, audience, algorithms: ['ES256'] })
    const rawKey = required('FIN_BROKER_HMAC_KEY')
    if (!/^[a-f0-9]{64}$/i.test(rawKey)) throw new Error('BROKER_CONFIGURATION')
    const material = Buffer.from(rawKey, 'hex')
    const version = required('FIN_BROKER_KEY_VERSION')
    const validFrom = Number(required('FIN_BROKER_KEY_VALID_FROM'))
    const validUntil = Number(required('FIN_BROKER_KEY_VALID_UNTIL'))
    const login = createTrustedSessionIssuer({ db: authDb, privateKey, issuer, audience })
    const authority = createTrustedSessionAuthority({
      db: grantDb, sessionVerificationKey: publicKey, sessionAlgorithm: 'ES256', issuer, audience,
      activeSigningKey: async () => ({ version, material, status: 'ACTIVE', validFrom, validUntil }),
    })
    const port = Number(process.env.AUTH_BROKER_PORT ?? '3100')
    const host = process.env.AUTH_BROKER_LISTEN_HOST ?? '127.0.0.1'
    const server = createTrustedAuthService(login, authority)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('BROKER_ADDRESS')
    console.log('Trusted auth service ready ' + address.port)
    const stop = () => server.close(async () => {
      await Promise.all([authDb.$disconnect(), grantDb.$disconnect()])
      process.exit(0)
    })
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  } catch {
    await Promise.all([authDb.$disconnect(), grantDb.$disconnect()])
    throw new Error('BROKER_START_FAILED')
  }
}
main().catch(() => {
  console.error('Trusted auth service startup failed')
  process.exitCode = 1
})
