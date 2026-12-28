import { NextRequest, NextResponse } from 'next/server'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'

/**
 * Internal scheduler entrypoint. Requires a dedicated secret; never exposed to browser users.
 * A rejected attempt never changes financial data.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.FINANCE_OUTBOX_DRAIN_SECRET
  if (!secret) return NextResponse.json({ error: 'Service unavailable', message: 'Outbox drain secret is not configured.' }, { status: 503 })
  if (request.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const data = await processPendingFinanceOutbox(200)
    return NextResponse.json({ data })
  } catch {
    return NextResponse.json({ error: 'Outbox drain failed' }, { status: 500 })
  }
}
