/**
 * Org Function by-id API — PLAT-06.
 * - PATCH /api/org/functions/[id] → переименовать/описание (director only)
 * - DELETE /api/org/functions/[id] → мягко удалить (director only)
 */
import { NextRequest, NextResponse } from 'next/server'
import { org } from '@/lib/db/org'
import { getSession } from '@/lib/auth/session'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { isAdminOrDirector, requireSectionWrite } from '@/lib/auth/permissions'

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему' }, { status: 401 })
    const denied = requireSectionWrite(session, 'org')
    if (denied) return denied
    if (!isAdminOrDirector(session)) {
      return NextResponse.json({ error: 'Forbidden', message: 'Нет прав управления структурой' }, { status: 403 })
    }
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Некорректный запрос' }, { status: 400 })
    }
    if ('departmentId' in body || 'fromDepartmentId' in body) {
      if (typeof body.departmentId !== 'string' || typeof body.fromDepartmentId !== 'string') {
        return NextResponse.json({ error: 'Validation failed', message: 'Укажите исходный и новый отделы' }, { status: 400 })
      }
      try {
        const data = await org.moveFunction(id, body.fromDepartmentId, body.departmentId, session.id, body.parentId, body.expectedParentId)
        return NextResponse.json({ data })
      } catch (error) {
        return mapErrorToResponse(error, 'move function')
      }
    }
    const fn = await org.saveFunction(id, body, session.id)
    return NextResponse.json({ data: fn })
  } catch (error: any) {
    if (error.statusCode) {
      return NextResponse.json({ error: 'Validation failed', message: error.message }, { status: error.statusCode })
    }
    console.error('Failed to update function:', error)
    return NextResponse.json({ error: 'Failed to update function' }, { status: 500 })
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему' }, { status: 401 })
    const denied = requireSectionWrite(session, 'org')
    if (denied) return denied
    if (!isAdminOrDirector(session)) {
      return NextResponse.json({ error: 'Forbidden', message: 'Нет прав управления структурой' }, { status: 403 })
    }
    const { id } = await params
    await org.deleteFunction(id)
    return NextResponse.json({ ok: true })
  } catch (error: any) {
    if (error.statusCode) {
      return NextResponse.json({ error: 'Validation failed', message: error.message }, { status: error.statusCode })
    }
    console.error('Failed to delete function:', error)
    return NextResponse.json({ error: 'Failed to delete function' }, { status: 500 })
  }
}
