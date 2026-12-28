import type { ApiResponse, ApiClientConfig } from './types'
import { ApiClientError, parseApiError, parseJson, bindMethods } from './shared'

export type ContractObligationData = {
  id: string
  projectId: string
  contractId: string
  code: string
  title: string | null
  amountKopecks: string
  currency: string
  status: string
  createdAt: string
  updatedAt: string
}

export type AcceptanceAllocationData = {
  id: string
  acceptanceActId: string
  obligationId: string
  amountKopecks: string
  scopeDescription: string | null
  recognizedKopecks: string
  acceptanceAct?: { id: string; number: number; status: string }
  obligation?: { id: string; code: string; title: string | null }
  revenueRecognitions: Array<{ id: string; amountKopecks: string }>
  createdAt: string
}

export type RevenueRecognitionData = {
  id: string
  projectId: string
  acceptanceActId: string
  allocationId: string
  recognitionGeneration: number
  amountKopecks: string
  entryType: 'ORIGINAL' | 'REVERSAL' | 'CORRECTION'
  reversalOfId: string | null
  correctionOfId?: string | null
  claimSettlementLineId?: string | null
  reasonCode: string | null
  businessDate: string
  periodKey: string
  occurredAt: string
  commandKey: string
  entryKey: string
  createdAt: string
}

export type CostRecognitionData = {
  id: string
  costEventId: string
  projectId: string
  allocationId: string | null
  costClass: string
  location: 'WIP' | 'COGS'
  amountKopecks: string
  entryType: 'ORIGINAL' | 'REVERSAL' | 'CORRECTION'
  reversalOfId: string | null
  correctionOfId?: string | null
  claimSettlementLineId?: string | null
  compensationCashDocumentId?: string | null
  revenueRecognitionId: string | null
  businessDate: string
  periodKey: string
  commandKey: string
  entryKey: string
  createdAt: string
}

export type CostEventData = {
  id: string
  projectId: string
  allocationId: string | null
  costClass: string
  sourceType: string
  sourceId: string
  sourceRevision: number
  amountKopecks: string
  entryType: 'ORIGINAL' | 'REVERSAL'
  reversalOfId: string | null
  occurredAt: string
  businessDate: string
  periodKey: string
  commandKey: string
  entryKey: string
  createdAt: string
  costRecognitions: CostRecognitionData[]
}

export type ProjectFinancialResultData = {
  projectId: string
  currency: string
  recognizedRevenueKopecks: string
  recognizedCostKopecks: string
  grossProfitKopecks: string
  wipKopecks: string
  grossMarginBasisPoints: string | null
}

export type PerformerLiabilityData = {
  id: string
  costEventId: string
  performerId: string | null
  amountKopecks: string
  outstandingKopecks: string
  status: 'OPEN' | 'PARTIAL' | 'SETTLED'
  createdAt: string
  updatedAt: string
  costEvent: { id: string; costClass: string; sourceType: string; sourceId: string; occurredAt: string; businessDate: string }
  ledgerRows: Array<{ id: string; kind: string; amountKopecks: string; payoutEventId: string | null; businessDate: string; periodKey: string; idempotencyKey: string; createdAt: string }>
}

const DEFAULT_BASE_URL = '/api'

export class FinanceRecognitionApiClient {
  private baseUrl: string
  private fetchFn: typeof globalThis.fetch
  private defaultHeaders: Record<string, string>

  constructor(config: ApiClientConfig = {}) {
    this.baseUrl = config.baseUrl ?? DEFAULT_BASE_URL
    this.fetchFn = config.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
    this.defaultHeaders = { 'Content-Type': 'application/json', ...config.headers }
  }

  private url(path: string): string { return `${this.baseUrl}${path}` }

  listObligations(projectId: string): Promise<ApiResponse<ContractObligationData[]>> {
    return this.getList(`/projects/${projectId}/finance/obligations`)
  }

  createObligation(projectId: string, data: { code: string; title?: string | null; amountKopecks: string }): Promise<ApiResponse<ContractObligationData>> {
    return this.post(`/projects/${projectId}/finance/obligations`, data)
  }

  listAllocations(projectId: string): Promise<ApiResponse<AcceptanceAllocationData[]>> {
    return this.getList(`/projects/${projectId}/finance/allocations`)
  }

  createAllocation(projectId: string, data: { acceptanceActId: string; obligationId: string; amountKopecks: string; scopeDescription?: string | null }): Promise<ApiResponse<AcceptanceAllocationData>> {
    return this.post(`/projects/${projectId}/finance/allocations`, data)
  }

  listRevenueRecognitions(projectId: string): Promise<ApiResponse<RevenueRecognitionData[]>> {
    return this.getList(`/projects/${projectId}/finance/revenue-recognitions`)
  }

  listCostEvents(projectId: string): Promise<ApiResponse<CostEventData[]>> {
    return this.getList(`/projects/${projectId}/finance/cost-events`)
  }

  async getFinancialResult(projectId: string): Promise<ApiResponse<ProjectFinancialResultData>> {
    const response = await this.fetchFn(this.url(`/projects/${projectId}/finance/result`), { headers: this.defaultHeaders })
    if (!response.ok) return parseApiError(response)
    return parseJson<ApiResponse<ProjectFinancialResultData>>(response)
  }

  async listPerformerLiabilities(projectId: string): Promise<ApiResponse<PerformerLiabilityData[]>> {
    return this.getList<PerformerLiabilityData>(`/projects/${projectId}/finance/performer-liabilities`)
  }

  async recordCost(projectId: string, requestKey: string, data: { allocationId: string; costClass: string; sourceType: string; sourceId: string; sourceRevision?: number; amountKopecks: string; businessDate?: string }): Promise<ApiResponse<{ event: CostEventData; recognitions: CostRecognitionData[] }>> {
    if (!projectId || !requestKey) throw new ApiClientError(400, 'Validation failed', 'projectId and requestKey are required')
    const response = await this.fetchFn(this.url(`/projects/${projectId}/finance/cost-events`), {
      method: 'POST',
      headers: { ...this.defaultHeaders, 'Idempotency-Key': requestKey },
      body: JSON.stringify(data),
    })
    if (!response.ok) return parseApiError(response)
    return parseJson<ApiResponse<{ event: CostEventData; recognitions: CostRecognitionData[] }>>(response)
  }

  async reverseCostEvent(id: string, requestKey: string, reasonCode: string): Promise<ApiResponse<{ event: CostEventData; recognitions: CostRecognitionData[] }>> {
    if (!id || !requestKey) throw new ApiClientError(400, 'Validation failed', 'id and requestKey are required')
    const response = await this.fetchFn(this.url(`/finance/cost-events/${id}/reverse`), {
      method: 'POST',
      headers: { ...this.defaultHeaders, 'Idempotency-Key': requestKey },
      body: JSON.stringify({ reasonCode }),
    })
    if (!response.ok) return parseApiError(response)
    return parseJson<ApiResponse<{ event: CostEventData; recognitions: CostRecognitionData[] }>>(response)
  }

  async reverseRevenue(id: string, requestKey: string, reasonCode: string, businessDate?: string): Promise<ApiResponse<RevenueRecognitionData>> {
    if (!id || !requestKey) throw new ApiClientError(400, 'Validation failed', 'id and requestKey are required')
    const response = await this.fetchFn(this.url(`/finance/revenue-recognitions/${id}/reverse`), {
      method: 'POST',
      headers: { ...this.defaultHeaders, 'Idempotency-Key': requestKey },
      body: JSON.stringify({ reasonCode, ...(businessDate ? { businessDate } : {}) }),
    })
    if (!response.ok) return parseApiError(response)
    return parseJson<ApiResponse<RevenueRecognitionData>>(response)
  }

  private async getList<T>(path: string): Promise<ApiResponse<T[]>> {
    const response = await this.fetchFn(this.url(path), { headers: this.defaultHeaders })
    if (!response.ok) return parseApiError(response)
    return parseJson<ApiResponse<T[]>>(response)
  }

  private async post<T>(path: string, body: unknown): Promise<ApiResponse<T>> {
    const response = await this.fetchFn(this.url(path), { method: 'POST', headers: this.defaultHeaders, body: JSON.stringify(body) })
    if (!response.ok) return parseApiError(response)
    return parseJson<ApiResponse<T>>(response)
  }
}

export const financeRecognitionApi = bindMethods(new FinanceRecognitionApiClient())
export const {
  listObligations,
  createObligation,
  listAllocations,
  createAllocation,
  listRevenueRecognitions,
  listCostEvents,
  recordCost,
  reverseCostEvent,
  reverseRevenue,
} = financeRecognitionApi
export default financeRecognitionApi
