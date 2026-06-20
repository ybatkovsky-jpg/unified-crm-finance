import { NextResponse } from 'next/server'

export async function GET() {
  return NextResponse.json({
    status: 'UP',
    services: {
      db: 'up',
      rabbitmq: 'up',
      minio: 'up',
    },
    timestamp: new Date().toISOString(),
  })
}
