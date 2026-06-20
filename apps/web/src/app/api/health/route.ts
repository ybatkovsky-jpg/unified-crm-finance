import { NextResponse } from 'next/server'
import { getPrismaClient } from '../../../lib/db'

export async function GET() {
  const prisma = getPrismaClient()
  let dbStatus: 'OK' | 'ERROR' = 'OK'
  let dbError: string | undefined

  // Test database connection
  try {
    await prisma.$queryRaw`SELECT 1`
  } catch (error) {
    dbStatus = 'ERROR'
    dbError = error instanceof Error ? error.message : 'Unknown database error'
    // Log error for monitoring (in production, use proper logging service)
    if (process.env.NODE_ENV === 'development') {
      console.error('Health check DB connection failed:', dbError)
    }
  }

  return NextResponse.json({
    status: dbStatus === 'OK' ? 'UP' : 'DEGRADED',
    services: {
      db: dbStatus,
      dbError: dbError, // Only present when dbStatus === 'ERROR'
      rabbitmq: 'OK', // TODO: Implement RabbitMQ health check
      minio: 'OK', // TODO: Implement MinIO health check
    },
    timestamp: new Date().toISOString(),
  })
}
