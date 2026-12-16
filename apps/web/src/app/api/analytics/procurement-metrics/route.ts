/**
 * GET /api/analytics/procurement-metrics
 *
 * Procurement cycle times and supplier analytics.
 * Query params: period
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '../../../../lib/db/prisma'
import {toKopecks,fromKopecks,sumKopecks} from '@/lib/finance/money'
import {parsePeriodToDateRange,validReportPeriod} from '@/lib/periods'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector } from '@/lib/auth/permissions'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    // RBAC-fix: procurement-метрики доступны director и supply.
    const canView = isAdminOrDirector(session) || session.roleCodes.includes('supply')
    if (!canView) {
      return NextResponse.json({ error: 'Forbidden', message: 'Нет доступа к метрикам закупок' }, { status: 403 })
    }
    const searchParams = request.nextUrl.searchParams
    const period = searchParams.get('period') ?? 'all'

    if(!validReportPeriod(period,true))return NextResponse.json({error:'Validation failed'},{status:400})
    const range=parsePeriodToDateRange(period)
    const where={Project:{deletedAt:null},...(range?{createdAt:{gte:range.start,lte:range.end}}:{})}
    const purchaseRequestCount=await prisma.purchaseRequest.count({where})
    const invoiceCount=await prisma.invoice.count({where})
    const deliveryCount=await prisma.delivery.count({where})

    // Top suppliers by invoice amount
    const invoices = await prisma.invoice.findMany({
      where,
      include: {
        Counterparty: { select: { id: true, name: true } },
      },
    })

    const supplierMap = new Map<string, { name: string; invoiceCount: number; totalAmount: bigint }>()
    for (const inv of invoices) {
      const supplierId = inv.Counterparty?.id ?? 'unknown'
      const existing = supplierMap.get(supplierId) ?? { name: inv.Counterparty?.name ?? 'Unknown', invoiceCount: 0, totalAmount: 0n }
      existing.invoiceCount++
      existing.totalAmount += toKopecks(inv.totalAmount)
      supplierMap.set(supplierId, existing)
    }

    const topSuppliers = Array.from(supplierMap.entries())
      .map(([id, data]) => ({ supplierId: id, supplierName: data.name, invoiceCount: data.invoiceCount, totalAmount: fromKopecks(data.totalAmount) }))
      .sort((a, b) => b.totalAmount - a.totalAmount)
      .slice(0, 10)

    // Total procurement spend
    const totalProcurementSpend = fromKopecks(sumKopecks(invoices,inv=>toKopecks(inv.totalAmount)))

    // Warehouse stats
    const warehouseItemCount = await prisma.warehouseItem.count()
    // Семантический фикс: это кол-во единиц, а не ₽ (стоимость). Переименовано stockValue → stockQuantity.
    const stockQuantityAgg = await prisma.warehouseItem.aggregate({
      _sum: { quantity: true },
    })

    // Monthly procurement trend
    const monthlyInvoices = invoices.reduce((acc, inv) => {
      const key = `${inv.createdAt.getFullYear()}-${String(inv.createdAt.getMonth() + 1).padStart(2, '0')}`
      acc.set(key, (acc.get(key) ?? 0n) + toKopecks(inv.totalAmount))
      return acc
    }, new Map<string, bigint>())

    const monthlyTrend = Array.from(monthlyInvoices.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, amount]) => ({ month, amount:fromKopecks(amount) }))

    return NextResponse.json({
      data: {
        summary: {
          purchaseRequestCount,
          invoiceCount,
          deliveryCount,
          totalProcurementSpend,
          warehouseItemCount,
          stockQuantity: stockQuantityAgg._sum.quantity ?? 0,
        },
        topSuppliers,
        monthlyTrend,
      },
    })
  } catch (error) {
    console.error('Failed to compute procurement metrics:', error)
    return NextResponse.json(
      { error: 'Failed to compute metrics', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
