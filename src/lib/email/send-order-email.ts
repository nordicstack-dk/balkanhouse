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
import { businessInfoFromSettings, type BusinessInfo } from '@/lib/business-info'
import type { Order, Setting } from '@/payload-types'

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
const SETTINGS_TTL_MS = 5 * 60 * 1000
type ShopSettings = { replyTo: string | null; business: BusinessInfo }
let settingsCache: { value: ShopSettings; at: number } | null = null

/**
 * What order emails take from Site Settings, cached for a few minutes:
 * - reply-to (audit item 19): `RESEND_REPLY_TO` when set, otherwise the
 *   support email, when one is filled in. The templates tell customers to
 *   reply; without this a reply goes to the sender address.
 * - business and pickup details (items 26, 28), rendered only when filled in.
 */
async function resolveShopSettings(options?: SendOrderEmailOptions): Promise<ShopSettings> {
  if (settingsCache && Date.now() - settingsCache.at < SETTINGS_TTL_MS) return settingsCache.value
  let settings: Partial<Setting> | null = null
  try {
    const payload = await resolvePayload(options)
    settings = (await payload.findGlobal({ slug: 'settings', depth: 0 })) as Partial<Setting>
  } catch (err) {
    log.warn('could not read Settings; sending without reply-to and business details', { err })
  }
  const fromEnv = process.env.RESEND_REPLY_TO?.trim()
  const support = settings?.email?.trim()
  const replyTo = fromEnv
    ? EMAIL_PATTERN.test(fromEnv)
      ? fromEnv
      : null
    : support && EMAIL_PATTERN.test(support)
      ? support
      : null
  const value = { replyTo, business: businessInfoFromSettings(settings) }
  settingsCache = { value, at: Date.now() }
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

  const { replyTo } = await resolveShopSettings(options)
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
  build: (business: BusinessInfo) => { subject: string; html: string },
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  const { business } = await resolveShopSettings(options)
  const to = recipient(order)
  if (!to) {
    log.warn('skipping send: order has no customer email', { orderId: order.id, emailType })
    let subject = ''
    try {
      subject = build(business).subject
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
  const { subject, html } = build(business)
  return sendOrderEmail({ order, emailType, to, subject, html, options })
}

export async function sendOrderReceived(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.ORDER_RECEIVED, (b) => orderReceivedEmail(order, b), options)
}

export async function sendPaymentLink(
  order: Order,
  paymentLinkUrl: string,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(
    order,
    EMAIL_TYPE.PAYMENT_LINK,
    (b) => paymentLinkEmail(order, paymentLinkUrl, b),
    options,
  )
}

export async function sendPaymentConfirmed(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.PAYMENT_CONFIRMED, (b) => paymentConfirmedEmail(order, b), options)
}

export async function sendOrderShipped(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.ORDER_SHIPPED, (b) => orderShippedEmail(order, b), options)
}

export async function sendOrderCancelled(
  order: Order,
  options?: SendOrderEmailOptions,
): Promise<SendOrderEmailResult> {
  return sendTo(order, EMAIL_TYPE.ORDER_CANCELLED, (b) => orderCancelledEmail(order, b), options)
}

/** Test hook: forget the cached reply-to address. */
export function resetReplyToCacheForTests(): void {
  settingsCache = null
}
