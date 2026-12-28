import { describe, expect, it, vi } from 'vitest'
import { FinanceRecognitionApiClient } from '@/lib/api/finance-recognition'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('FinanceRecognitionApiClient', () => {
  it('lists obligations and allocations on project finance routes', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonResponse({ data: [] }))
    const client = new FinanceRecognitionApiClient({ baseUrl: '/api', fetch: fetchMock as unknown as typeof fetch })
    await client.listObligations('p1')
    await client.listAllocations('p2')
    await client.listRevenueRecognitions('p3')
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual([
      '/api/projects/p1/finance/obligations',
      '/api/projects/p2/finance/allocations',
      '/api/projects/p3/finance/revenue-recognitions',
    ])
    for (const call of fetchMock.mock.calls) {
      expect((call[1] as RequestInit | undefined)?.method).toBeUndefined()
      expect((call[1] as RequestInit | undefined)?.headers).toEqual({ 'Content-Type': 'application/json' })
    }
  })

  it('posts obligation and allocation exact strings', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonResponse({ data: { id: 'x' } }, 201))
    const client = new FinanceRecognitionApiClient({ baseUrl: '/api', fetch: fetchMock as unknown as typeof fetch })
    await client.createObligation('p1', { code: 'OB-1', title: 'Работы', amountKopecks: '4000000' })
    await client.createAllocation('p1', { acceptanceActId: 'a1', obligationId: 'o1', amountKopecks: '4000000', scopeDescription: 'Этап 1' })
    const first = fetchMock.mock.calls[0]!
    const second = fetchMock.mock.calls[1]!
    expect(first[0]).toBe('/api/projects/p1/finance/obligations')
    expect(first[1]!.method).toBe('POST')
    expect(JSON.parse(first[1]!.body as string)).toEqual({ code: 'OB-1', title: 'Работы', amountKopecks: '4000000' })
    expect(second[0]).toBe('/api/projects/p1/finance/allocations')
    expect(JSON.parse(second[1]!.body as string)).toMatchObject({ acceptanceActId: 'a1', obligationId: 'o1', amountKopecks: '4000000' })
  })

  it('sends Idempotency-Key and reason to reversal route', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonResponse({ data: { id: 'rev', amountKopecks: '-4000000' } }, 201))
    const client = new FinanceRecognitionApiClient({ baseUrl: '/api', fetch: fetchMock as unknown as typeof fetch })
    const result = await client.reverseRevenue('orig-1', 'idem-key-1234567890', 'claim', '2026-12-23')
    expect(result.data.amountKopecks).toBe('-4000000')
    const call = fetchMock.mock.calls[0]!
    expect(call[0]).toBe('/api/finance/revenue-recognitions/orig-1/reverse')
    expect(call[1]!.method).toBe('POST')
    expect(call[1]!.headers).toMatchObject({ 'Idempotency-Key': 'idem-key-1234567890' })
    expect(JSON.parse(call[1]!.body as string)).toEqual({ reasonCode: 'claim', businessDate: '2026-12-23' })
  })

  it('maps API conflicts to ApiClientError with message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fetchMock = vi.fn(async () => jsonResponse({ error: 'Conflict', message: 'Ключ идемпотентности уже использован.' }, 409))
      const client = new FinanceRecognitionApiClient({ fetch: fetchMock as unknown as typeof fetch })
      await expect(client.createObligation('p1', { code: 'OB', amountKopecks: '1' })).rejects.toMatchObject({
        name: 'ApiClientError', statusCode: 409, message: 'Ключ идемпотентности уже использован.',
      })
    } finally { spy.mockRestore() }
  })

  it('validates reversal identifiers before network', async () => {
    const fetchMock = vi.fn()
    const client = new FinanceRecognitionApiClient({ fetch: fetchMock as unknown as typeof fetch })
    await expect(client.reverseRevenue('', 'key', 'reason')).rejects.toMatchObject({ statusCode: 400 })
    await expect(client.reverseRevenue('id', '', 'reason')).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends cost record/reversal idempotency keys and reads financial result', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonResponse({ data: { id: 'x', recognizedRevenueKopecks: '0' } }, 201))
    const client = new FinanceRecognitionApiClient({ baseUrl: '/api', fetch: fetchMock as unknown as typeof fetch })
    await client.recordCost('p1', 'ui-cost-1234567890abcdef', {
      allocationId: 'al1', costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION',
      sourceId: 'mat-1', amountKopecks: '9000000',
    })
    await client.reverseCostEvent('evt1', 'ui-cost-reverse-1234567890', 'correction')
    await client.getFinancialResult('p1')
    const [recordCall, reverseCall, resultCall] = fetchMock.mock.calls
    expect(recordCall![0]).toBe('/api/projects/p1/finance/cost-events')
    expect((recordCall![1] as RequestInit).headers).toMatchObject({ 'Idempotency-Key': 'ui-cost-1234567890abcdef' })
    expect(JSON.parse((recordCall![1] as RequestInit).body as string)).toMatchObject({ allocationId: 'al1', amountKopecks: '9000000', costClass: 'MATERIALS' })
    expect(reverseCall![0]).toBe('/api/finance/cost-events/evt1/reverse')
    expect((reverseCall![1] as RequestInit).headers).toMatchObject({ 'Idempotency-Key': 'ui-cost-reverse-1234567890' })
    expect(JSON.parse((reverseCall![1] as RequestInit).body as string)).toEqual({ reasonCode: 'correction' })
    expect(resultCall![0]).toBe('/api/projects/p1/finance/result')
    expect((resultCall![1] as RequestInit).method).toBeUndefined()
  })
})
