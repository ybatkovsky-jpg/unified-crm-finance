import { PrismaClient } from '@prisma/client'
import { importSPKI } from 'jose'
import { createTrustedGovernanceService } from '@/server/trusted-governance/service'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('GOVERNANCE_CONFIGURATION')
  return value
}

async function main() {
  const db = new PrismaClient({ datasourceUrl: required('GOVERNANCE_DATABASE_URL') })
  try {
    const verificationKey = await importSPKI(required('AUTH_TRUSTED_PUBLIC_KEY'), 'ES256')
    const server = createTrustedGovernanceService({ db, verificationKey })
    const port = Number(process.env.GOVERNANCE_SERVICE_PORT ?? '3200')
    const host = process.env.GOVERNANCE_LISTEN_HOST ?? '127.0.0.1'
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('GOVERNANCE_CONFIGURATION')
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('GOVERNANCE_CONFIGURATION')
    console.log('Trusted governance service ready ' + address.port)
    const stop = () => server.close(async () => {
      await db.$disconnect()
      process.exit(0)
    })
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  } catch {
    await db.$disconnect()
    throw new Error('GOVERNANCE_START_FAILED')
  }
}

main().catch(() => {
  console.error('Trusted governance service startup failed')
  process.exitCode = 1
})
