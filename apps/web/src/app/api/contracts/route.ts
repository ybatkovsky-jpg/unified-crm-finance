import {orderResponse} from '@/lib/api/order-conversion'
/**
 * Contracts Collection API Endpoint
 *
 * CRUD API for Contract model:
 * - GET: List all contracts (excluding soft-deleted)
 * - POST: Create a new contract
 *
 * GET /api/contracts
 * POST /api/contracts
 */

import { NextRequest, NextResponse } from 'next/server'
import { contracts, type ContractCreateInput } from '@/lib/db/contracts'
import { getSession } from '@/lib/auth/session'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { isAdmin } from '@/lib/auth/permissions'
import {crmActor,contractScope} from '@/lib/auth/crm-scope'

/**
 * GET /api/contracts
 *
 * Returns all active contracts (excludes soft-deleted).
 * Supports optional query parameters for filtering.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const {actor,denied}=await crmActor();if(denied)return denied
    const searchParams = request.nextUrl.searchParams
    const status = searchParams.get('status')
    const contactId = searchParams.get('contactId')
    const dealId = searchParams.get('dealId')

    const where: Record<string, unknown> = {...contractScope(actor)}
    if (status) where.status = status
    if (contactId) where.contactId = contactId
    if (dealId) where.dealId = dealId

    const allContracts = await contracts.findMany({
      where: Object.keys(where).length > 0 ? where : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        Contact: true,
        ContractSigner: true,
        ContractVersion: true,
        ContractTemplate: true,
      },
    })

    // Map Prisma PascalCase relations to API lowercase shape
    const mapped = allContracts.map((c) => {
      const { Contact, ContractSigner, ContractVersion, ContractTemplate, ...rest } = c as Record<string, unknown> & { Contact?: unknown; ContractSigner?: unknown; ContractVersion?: unknown; ContractTemplate?: unknown }
      return {
        ...rest,
        contact: Contact ?? null,
        signers: ContractSigner ?? [],
        versions: ContractVersion ?? [],
        template: ContractTemplate ?? null,
      }
    })

    return NextResponse.json({ data: mapped, count: mapped.length })
  } catch (error) {
    console.error('Failed to fetch contracts:', error)
    return NextResponse.json(
      { error: 'Failed to fetch contracts', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/contracts
 *
 * Creates a new contract.
 * Validates required fields.
 */
export async function POST(request:NextRequest):Promise<NextResponse>{
  return orderResponse(request,'contracts')
}
