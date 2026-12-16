import { EMAIL_STATUS, EMAIL_TYPE, type EmailStatus, type EmailType } from '@/lib/contracts'
import { getFromEmail, getResendClient } from '@/lib/email/resend'
import { createLogger, maskEmail } from '@/lib/log'
import {
  orderCancelledEmail,
  orderReceivedEmail,
  orderShippedEmail,
  paymentConfirmedEmail,
  paymentLinkEmail,
} from '@/lib/email/templates/order-emails'
import type { Payload } from 'payload'
import type { Order } from '@/payload-types'

const log = createLogger('email')

export type SendOrderEmailResult =
  | { ok: true; id?: string }
  | { ok: false; error: string }

/** Pass the caller's Payload instance when it has one (and in tests). */
export type SendOrderEmailOptions = { payload?: Payload }

type SendOrderEmailParams = {
  order: Order
  emailType: EmailType
  to: string
  subject: string
  html: string
  options?: SendOrderEmailOptions
}

async function resolvePayload(options?: SendOrderEmailOptions): Promise<Payload> {
  if (options?.payload) return options.payload
  // Imported lazily so this module doesn't statically pull in the Payload
  // config, which would form a cycle (config → Orders → send-order-email →
  // lib/payload → config).
  const { getPayloadClient } = await import('@/lib/payload')
  return getPayloadClient()
}

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
const REPLY_TO_TTL_MS = 5 * 60 * 1000
let replyToCache: { value: string | null; at: number } | null = null

/**
 * Reply-to address for order emails (audit item 19): `RESEND_REPLY_TO` when
 * set, otherwise the support email from Site Settings when one is filled in.
 * The templates tell customers to reply; without this a reply goes to the
 * sender address. Omitted when neither holds a valid address.
 */
async function resolveReplyTo(options?: SendOrderEmailOptions): Promise<string | null> {
  const fromEnv = process.env.RESEND_REPLY_TO?.trim()
  if (fromEnv) return EMAIL_PATTERN.test(fromEnv) ? fromEnv : null

  if (replyToCache && Date.now() - replyToCache.at < REPLY_TO_TTL_MS) return replyToCache.value
  let value: string | null = null
  try {
    const payload = await resolvePayload(options)
    const settings = (await payload.findGlobal({ slug: 'settings', depth: 0 })) as {
      email?: string | null
    }
    const email = settings?.email?.trim()
    value = email && EMAIL_PATTERN.test(email) ? email : null
  } catch (err) {
    log.warn('could not read Settings for reply-to; sending without it', { err })
  }
  replyToCache = { value, at: Date.now() }
  return value
}

/**
 * Records every send attempt as an `order-emails` row: `sent` on success and
 * `failed` with the error otherwise (audit item 19), so a failure shows in the
 * order's Email activity tab and the admin attention panel, where it can be
 * resent. Best-effort: a failure here must never break sending, so it only logs.
 */
async function recordEmail(params: {
  order: Order
  emailType: EmailType
  to: string
  subject: string
  status: EmailStatus
  resendId?: string
  error?: string
  options?: SendOrderEmailOptions
}): Promise<void> {
  try {
    const payload = await resolvePayload(params.options)
    const now = new Date().toISOString()
    await payload.create({
      collection: 'order-emails',
      data: {
        order: params.order.id,
        emailType: params.emailType,
        resendId: params.resendId,
        to: params.to,
        subject: params.subject,
        status: params.status,
        sentAt: now,
        lastEventAt: now,
        ...(params.error ? { lastError: params.error.slice(0, 500) } : {}),
      },
    })
  } catch (err) {
    log.error('failed to record order-emails row', {
      orderId: params.order.id,
      emailType: params.emailType,
      status: params.status,
      err,
    })
  }
}

async function sendOrderEmail(params: SendOrderEmailParams): Promise<SendOrderEmailResult> {
  const { order, emailType, to, subject, html, options } = params
  const masked = maskEmail(to)

  const fail = async (error: string): Promise<SendOrderEmailResult> => {
    await recordEmail({ order, emailType, to, subject, status: EMAIL_STATUS.FAILED, error, options })
    return { ok: false, error }
  }

  const client = getResendClient()
  if (!client) {
    log.warn('RESEND_API_KEY not configured; skipping send', {
      emailType,
      to: masked,
      orderId: order.id,
    })
    return fail('not_configured')
  }

  const replyTo = await resolveReplyTo(options)
  log.info('sending', { emailType, to: masked, orderId: order.id, from: getFromEmail() })

  try {
    const { data, error } = await client.emails.send({
      from: getFromEmail(),
      to,
      subject,
      html,
      ...(replyTo ? { replyTo } : {}),
      // Tags let the Resend webhook map events back to the order even if the
      // order-emails row write below has not landed yet.
      tags: [
        { name: 'order_id', value: String(order.id) },
        { name: 'email_type', value: emailType },
      ],
    })

    if (error) {
      log.error('Resend rejected send', {
        emailType,
        to: masked,
        orderId: order.id,
        error: error.message,
      })
      return fail(error.message)
    }

    log.info('sent', { emailType, to: masked, orderId: order.id, resendId: data?.id })

    await recordEmail({
      order,
      emailType,
      to,
      subject,
      status: EMAIL_STATUS.SENT,
      resendId: data?.id,
      options,
    })

    return { ok: true, id: data?.id }
  } catch (err) {
    log.error('send threw', { emailType, to: masked, orderId: order.id, err })
    return fail(err instanceof Error ? err.message : 'send_failed')
  }
}

function recipient(order: Order): string | null {
  const email = order.customerEmail?.trim()
  return email || null
}

/** Shared front half of every sender: no address is a recorded failure too. */
async function sendTo(
  order: Order,
  emailType: EmailType,
  build: () => { subject: string; html: string },
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  const to = recipient(order)
  if (!to) {
    log.warn('skipping send: order has no customer email', { orderId: order.id, emailType })
    let subject = ''
    try {
      subject = build().subject
    } catch {
      // An incomplete order may not render; the failed row matters more.
    }
    await recordEmail({
      order,
      emailType,
      to: '',
      subject,
      status: EMAIL_STATUS.FAILED,
      error: 'missing_email',
      options,
    })
    return { ok: false, error: 'missing_email' }
  }
  const { subject, html } = build()
  return sendOrderEmail({ order, emailType, to, subject, html, options })
}

export async function sendOrderReceived(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.ORDER_RECEIVED, () => orderReceivedEmail(order), options)
}

export async function sendPaymentLink(
  order: Order,
  paymentLinkUrl: string,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(
    order,
    EMAIL_TYPE.PAYMENT_LINK,
    () => paymentLinkEmail(order, paymentLinkUrl),
    options,
  )
}

export async function sendPaymentConfirmed(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.PAYMENT_CONFIRMED, () => paymentConfirmedEmail(order), options)
}

export async function sendOrderShipped(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.ORDER_SHIPPED, () => orderShippedEmail(order), options)
}

export async function sendOrderCancelled(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.ORDER_CANCELLED, () => orderCancelledEmail(order), options)
}

/** Test hook: forget the cached reply-to address. */
export function resetReplyToCacheForTests(): void {
  replyToCache = null
}
