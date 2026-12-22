import { createHash } from 'node:crypto'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import { getMailboxCursor, storeIncomingMail, authorizeManualMailbox } from '@/lib/db/production-mail'
import { ConflictError } from '@/lib/db/errors'

const RAW_LIMIT = 12 * 1024 * 1024
const ATTACHMENT_LIMIT = 8 * 1024 * 1024
const BATCH_SIZE = 25
const EMAIL = /^[^\s<>,@]+@[^\s<>,@]+\.[^\s<>,@]+$/

export function isProductionEmail(value: string) {
  return value.length <= 254 && EMAIL.test(value)
}

function config() {
  const { PRODUCTION_MAIL_ADDRESS, PRODUCTION_MAIL_SMTP_HOST, PRODUCTION_MAIL_IMAP_HOST,
    PRODUCTION_MAIL_USER, PRODUCTION_MAIL_PASSWORD } = process.env
  const address = PRODUCTION_MAIL_ADDRESS?.trim()
  if (!address || !isProductionEmail(address) || !PRODUCTION_MAIL_SMTP_HOST || !PRODUCTION_MAIL_IMAP_HOST ||
      !PRODUCTION_MAIL_USER || !PRODUCTION_MAIL_PASSWORD) {
    throw new ConflictError('Подключите отдельный почтовый ящик для производственных нарядов.')
  }
  const local = process.env.PRODUCTION_MAIL_LOCAL_TEST === '1' &&
    [PRODUCTION_MAIL_SMTP_HOST, PRODUCTION_MAIL_IMAP_HOST].every((host) => host === '127.0.0.1' || host === 'localhost')
  const smtpPort = Number(process.env.PRODUCTION_MAIL_SMTP_PORT || 465)
  const imapPort = Number(process.env.PRODUCTION_MAIL_IMAP_PORT || 993)
  return {
    address, smtpPort, imapPort, local,
    smtpHost: PRODUCTION_MAIL_SMTP_HOST, imapHost: PRODUCTION_MAIL_IMAP_HOST,
    auth: { user: PRODUCTION_MAIL_USER, pass: PRODUCTION_MAIL_PASSWORD },
  }
}

export function productionMailAddress() {
  return config().address
}

export async function sendProductionMail(data: { addressTo: string; subject: string; body: string; messageId: string }) {
  const { address, smtpHost, smtpPort, auth, local } = config()
  const transport = nodemailer.createTransport({
    host: smtpHost, port: smtpPort, secure: !local && smtpPort === 465,
    requireTLS: !local && smtpPort !== 465, ignoreTLS: local, auth,
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    disableFileAccess: true, disableUrlAccess: true,
  })
  try {
    const result = await transport.sendMail({
      from: address, to: data.addressTo, replyTo: address,
      subject: data.subject, text: data.body, messageId: data.messageId,
    })
    if (!result.accepted.length) throw new Error('SMTP did not accept message')
  } finally {
    transport.close()
  }
}

export async function syncProductionMailbox(actorId:string,manualProductionId?:string) {
  if(manualProductionId!==undefined)await authorizeManualMailbox(actorId,manualProductionId)
  const { address, imapHost, imapPort, auth, local } = config()
  const client = new ImapFlow({
    host: imapHost, port: imapPort, secure: !local, doSTARTTLS: local ? false : undefined,
    auth, logger: false, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
  })
  let processed = 0
  let linked = 0
  try {
    await client.connect()
    const lock = await client.getMailboxLock('INBOX', { readOnly: true })
    try {
      if (!client.mailbox || !client.mailbox.exists) return { processed, linked }
      const mailbox = createHash('sha256')
        .update(`${imapHost}/${auth.user}/${client.mailbox.uidValidity}`).digest('hex')
      const cursor = await getMailboxCursor(mailbox)
      const found = await client.search({ uid: `${cursor + 1}:*` }, { uid: true })
      const uids = (found || []).filter((uid) => uid > cursor).sort((a, b) => a - b).slice(0, BATCH_SIZE)
      for (const uid of uids) {
        const info = await client.fetchOne(uid, { size: true, envelope: true }, { uid: true })
        if (!info) break
        const raw = (info.size ?? RAW_LIMIT + 1) <= RAW_LIMIT
          ? await client.fetchOne(uid, { source: true }, { uid: true })
          : null
        const mail = raw && raw.source && raw.source.byteLength <= RAW_LIMIT
          ? await simpleParser(raw.source, { skipImageLinks: true, skipTextToHtml: true })
          : null
        const files = mail?.attachments ?? []
        let bytes = 0
        const attachments = []
        for (const file of files) {
          if (attachments.length >= 12 || bytes + file.content.byteLength > ATTACHMENT_LIMIT) break
          bytes += file.content.byteLength
          attachments.push({
            name: Array.from((file.filename || 'Вложение').replace(/[\x00-\x1f/\\]/g, '_')).slice(0, 180).join(''),
            content: Uint8Array.from(file.content),
          })
        }
        const references = (Array.isArray(mail?.references) ? mail.references : [mail?.references])
          .concat(mail?.inReplyTo ?? info.envelope?.inReplyTo)
          .filter((id): id is string => !!id).slice(-30)
        const saved = await storeIncomingMail({
          mailbox, uid, addressFrom: (mail?.from?.value[0]?.address ?? info.envelope?.from?.[0]?.address ?? '').slice(0, 254),
          addressTo: address, messageId: (mail?.messageId ?? info.envelope?.messageId)?.slice(0, 998),
          subject: (mail?.subject ?? info.envelope?.subject ?? 'Без темы').slice(0, 300),
          body: (mail?.text ?? '').slice(0, 32000), references, attachments,
          warning: !mail ? 'Размер письма превышает лимит CRM. Откройте оригинал в почтовом ящике.'
            : attachments.length < files.length ? 'Часть вложений превышает лимит CRM. Откройте оригинал в почтовом ящике.' : undefined,
        },actorId,manualProductionId)
        processed++
        if (saved.productionId) linked++
      }
      return { processed, linked }
    } finally {
      lock.release()
    }
  } finally {
    client.close()
  }
}
