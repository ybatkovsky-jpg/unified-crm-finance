/**
 * Invoice Collection API (S04 manual MVP)
 *
 * - GET  /api/invoices?projectId=&supplierId=&status=  → list with filters
 * - POST /api/invoices                                  → create (manual upload, PROC-27)
 */

import { NextRequest, NextResponse } from 'next/server'
import { invoices } from '../../../lib/db/invoices'
import type { InvoiceCreateInput } from '../../../lib/db/invoices'
import { mapErrorToResponse } from '../../../lib/api/error-mapping'
import { getSession } from '../../../lib/auth/session'
import { requireSectionWrite } from '../../../lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { validBudgetAmount, budgetId } from '@/lib/db/budget-validation'
import { validPaymentDate } from '@/lib/db/cashflow-validation'
import {canAttachFile} from '@/lib/auth/crm-scope'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401})
    const sp = request.nextUrl.searchParams
    const data = await invoices.findMany({
      projectId: sp.get('projectId') ?? undefined,
      supplierId: sp.get('supplierId') ?? undefined,
      purchaseRequestId: sp.get('purchaseRequestId') ?? undefined,
      status: sp.get('status') ?? undefined,
    }, { managerId: canViewAllProjects(session.roleCodes) ? undefined : session.id })
    return NextResponse.json({ data, count: data.length })
  } catch (error) {
    return mapErrorToResponse(error, 'list invoices')
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401})
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) || !budgetId(body.projectId) || !budgetId(body.supplierId)) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'projectId and supplierId are required' },
        { status: 400 }
      )
    }
    if (Object.keys(body).some(k=>!['projectId','supplierId','purchaseRequestId','number','invoiceNumber','totalAmount','dueDate','notes','sourceFileId','items'].includes(k)) ||
      (body.purchaseRequestId != null && !budgetId(body.purchaseRequestId)) ||
      (body.totalAmount !== undefined && !validBudgetAmount(body.totalAmount)) ||
      (body.dueDate != null && !validPaymentDate(body.dueDate)) ||
      (body.number !== undefined && !budgetId(body.number)) ||
      (body.sourceFileId != null && !budgetId(body.sourceFileId)) ||
      ['invoiceNumber','notes'].some(k=>body[k]!=null&&typeof body[k]!=='string') ||
      (body.items !== undefined && (!Array.isArray(body.items) || body.items.length > 1000 || body.items.some((i: unknown)=>{
        if (!i || typeof i !== 'object' || Array.isArray(i)) return true
        const item=i as Record<string,unknown>
        return Object.keys(item).some(k=>!['name','quantity','price'].includes(k)) || typeof item.name !== 'string' || !item.name.trim() ||
          typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0 ||
          (item.price !== undefined && !validBudgetAmount(item.price))
      })))) return NextResponse.json({error:'Validation failed',message:'Некорректные данные счёта или позиции.'},{status:400})
    if(body.sourceFileId&&!await canAttachFile(session,body.sourceFileId))return NextResponse.json({error:'Not found'},{status:404})
    const createData: InvoiceCreateInput = {
      projectId: body.projectId,
      supplierId: body.supplierId,
      purchaseRequestId: body.purchaseRequestId ?? undefined,
      number: body.number,
      invoiceNumber: body.invoiceNumber,
      totalAmount: body.totalAmount,
      dueDate: body.dueDate ? new Date(body.dueDate) : undefined,
      notes: body.notes,
      sourceFileId: body.sourceFileId,
      items: body.items,
    }
    const created = await invoices.create(createData, { managerId: canViewAllProjects(session.roleCodes) ? undefined : session.id }, session.id)
    return NextResponse.json({ data: created }, { status: 201 })
  } catch (error) {
    return mapErrorToResponse(error, 'create invoice')
  }
}
