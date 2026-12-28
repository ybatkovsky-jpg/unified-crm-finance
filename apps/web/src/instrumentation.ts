/**
 * Optional in-process periodic finance Outbox drain for the Node runtime.
 * Enabled explicitly in deployment with FINANCE_OUTBOX_WORKER_ENABLED=true.
 * Multi-instance safety comes from FinanceOutbox row locking, not single-process exclusivity.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.FINANCE_OUTBOX_WORKER_ENABLED !== 'true') return
  const key = Symbol.for('crm.finance.outbox.worker.timer')
  const holder = globalThis as typeof globalThis & { [key]?: ReturnType<typeof setInterval> }
  if (holder[key]) return
  const intervalMs = Math.max(5000, Number(process.env.FINANCE_OUTBOX_WORKER_INTERVAL_MS) || 30000)
  const drain = async () => {
    try {
      const { processPendingFinanceOutbox } = await import('./lib/db/finance-outbox')
      await processPendingFinanceOutbox(200)
    } catch (error) {
      console.error('[finance] periodic outbox worker tick failed', error)
    }
  }
  holder[key] = setInterval(() => { void drain() }, intervalMs)
  holder[key].unref?.()
  void drain()
}
