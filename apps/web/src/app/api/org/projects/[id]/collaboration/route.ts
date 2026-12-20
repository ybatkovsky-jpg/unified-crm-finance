import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess, requireSectionWrite, isAdminOrDirector } from '@/lib/auth/permissions'
import { prisma } from '@/lib/db/prisma'
import { uploadFile, deleteFile, storageMode, openStoredFile } from '@/lib/storage/s3'
import { canContribute, messageText, documentName, MAX_PROJECT_DOCUMENT_BYTES } from '@/lib/org/project-collaboration'

type Params = { params: Promise<{ id: string }> }
const author = { select: { id: true, name: true } } as const
const messageSelect = { id: true, body: true, createdAt: true, author } as const
const documentSelect = { id: true, name: true, size: true, createdAt: true, author } as const
const missing = () => NextResponse.json({ error: 'Not found', message: 'Проект или документ недоступен' }, { status: 404 })
const invalid = () => NextResponse.json({ error: 'Validation failed', message: 'Проверьте сообщение или файл' }, { status: 400 })
const failed = () => NextResponse.json({ error: 'Unavailable', message: 'Не удалось выполнить операцию' }, { status: 503 })

async function handle(request: Request, { params }: Params) {
  let uploadedKey: string | undefined
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const check = request.method === 'GET' ? requireSectionAccess : requireSectionWrite
    const denied = check(session, 'org') || check(session, 'tasks')
    if (denied) return denied
    const { id } = await params
    const manage = isAdminOrDirector(session)
    const project = await prisma.orgProject.findFirst({
      where: { id, deletedAt: null, ...(manage ? {} : { members: { some: { userId: session.id } } }) },
      select: { id: true, members: { where: { userId: session.id }, select: { role: true } } },
    })
    if (!project) return missing()
    const write = canContribute(manage, project.members[0]?.role)
    if (request.method === 'GET') {
      const documentId = new URL(request.url).searchParams.get('document')
      if (documentId !== null) {
        const doc = await prisma.orgProjectDocument.findFirst({ where: { id: documentId, projectId: id } })
        if (!doc) return missing()
        const stream = await openStoredFile(doc.storageKey, doc.bucket)
        return new Response(stream, { headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(doc.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        } })
      }
      const [messages, documents] = await Promise.all([
        prisma.orgProjectMessage.findMany({ where: { projectId: id }, select: messageSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 }),
        prisma.orgProjectDocument.findMany({ where: { projectId: id }, select: documentSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 }),
      ])
      return NextResponse.json({ messages, documents, write }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    if (!write) return missing()
    if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      const length = Number(request.headers.get('content-length'))
      if (length > MAX_PROJECT_DOCUMENT_BYTES + 65536) return NextResponse.json({ error: 'Too large' }, { status: 413 })
      const form = await request.formData().catch(() => null)
      const file = form?.get('file')
      if (!file || typeof file === 'string' || !file.size) return invalid()
      if (file.size > MAX_PROJECT_DOCUMENT_BYTES) return NextResponse.json({ error: 'Too large', message: 'Максимум 10 МБ' }, { status: 413 })
      const key = 'org-project/' + randomUUID()
      await uploadFile(key, Buffer.from(await file.arrayBuffer()), 'application/octet-stream')
      uploadedKey = key
      const doc = await prisma.orgProjectDocument.create({ data: {
        projectId: id, authorId: session.id, name: documentName(file.name), storageKey: key,
        bucket: storageMode() === 'local' ? 'local' : process.env.S3_BUCKET!, size: file.size,
      }, select: documentSelect })
      uploadedKey = undefined
      return NextResponse.json({ data: doc }, { status: 201 })
    }
    const body = await request.json().catch(() => null)
    const message = messageText(body?.body)
    if (!message) return invalid()
    const created = await prisma.orgProjectMessage.create({ data: { projectId: id, authorId: session.id, body: message }, select: messageSelect })
    return NextResponse.json({ data: created }, { status: 201 })
  } catch (error) {
    if (uploadedKey) await deleteFile(uploadedKey).catch(() => undefined)
    console.error('Project collaboration failed', error)
    return failed()
  }
}
export { handle as GET, handle as POST }
