/**
 * Contract Versions API Endpoint
 *
 * API for contract version management:
 * - GET: List all versions of a contract
 * - POST: Create a new version
 *
 * GET /api/contracts/[id]/versions
 * POST /api/contracts/[id]/versions
 */

import { NextRequest, NextResponse } from 'next/server'
import { validateVersionContent, mutationStatus } from '@/lib/db/offer-validation'
import { ValidationError } from '@/lib/db/errors'
import { contracts } from '@/lib/db/contracts'
import {requireContract,canAttachFile,contractScope} from '@/lib/auth/crm-scope'

interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * GET /api/contracts/[id]/versions
 *
 * Returns all versions of a contract.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const {denied}=await requireContract(id);if(denied)return denied

    const versions = await contracts.getVersions(id)

    return NextResponse.json({ data: versions, count: versions.length })
  } catch (error) {
    console.error('Failed to fetch contract versions:', error)
    return NextResponse.json(
      { error: 'Failed to fetch contract versions', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/contracts/[id]/versions
 *
 * Creates a new version of a contract.
 */
export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id: contractId } = await params
    const {actor,denied}=await requireContract(contractId);if(denied)return denied
    const body = await request.json()

    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Invalid body')
    validateVersionContent(body.contentMd)
    if (body.generatedPdfFileId != null && (typeof body.generatedPdfFileId !== 'string' || !body.generatedPdfFileId.trim())) throw new ValidationError('Invalid PDF id')
    if(body.generatedPdfFileId&&!await canAttachFile(actor,body.generatedPdfFileId))return NextResponse.json({error:'Not found'},{status:404})

    // Verify contract exists
    const contract = await contracts.findUnique(contractId)
    if (!contract) {
      return NextResponse.json(
        { error: 'Contract not found', message: `Contract with id ${contractId} not found` },
        { status: 404 }
      )
    }

    const version = await contracts.addVersion(
      contractId,
      body.contentMd,
      actor.id,
      body.generatedPdfFileId || undefined,
      contractScope(actor)
    )

    return NextResponse.json({ data: version }, { status: 201 })
  } catch (error) {
    console.error('Failed to create contract version:', error)
    return NextResponse.json(
      { error: 'Failed to create contract version', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: mutationStatus(error) }
    )
  }
}
