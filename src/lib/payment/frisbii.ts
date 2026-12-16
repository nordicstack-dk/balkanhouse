import { createHmac, timingSafeEqual } from 'node:crypto'

import { toOre } from '@/lib/pricing'

import { InvalidWebhookPayloadError } from './types'
import type {
  CancelPaymentSessionResult,
  ChargeInfo,
  CreatePaymentLinkParams,
  CreatePaymentLinkResult,
  PaymentGateway,
  PaymentWebhookResult,
  PaymentWebhookStatus,
} from './types'

const DEFAULT_API_BASE_URL = 'https://api.frisbii.com/v1'
const DEFAULT_CHECKOUT_API_BASE_URL = 'https://checkout-api.frisbii.com/v1'

type ChargeSessionResponse = {
  id: string
  url: string
}

type FrisbiiWebhookEvent = {
  id?: string
  timestamp?: string
  signature?: string
  event_type?: string
  event_id?: string
  invoice?: string
  customer?: string
  payment_method_reference?: string
}

export function isSuccessfulChargeState(state: string | null | undefined): boolean {
  if (!state) {
    return false
  }

  const normalized = state.toLowerCase()
  return normalized === 'settled' || normalized === 'authorized'
}

export function isCancelledChargeState(state: string | null | undefined): boolean {
  return state?.toLowerCase() === 'cancelled'
}

function getApiKey(): string {
  const key = process.env.FLATPAY_API_KEY ?? process.env.FRISBII_API_KEY
  if (!key) {
    throw new Error(
      'Payment API key is not configured. Set FLATPAY_API_KEY (preferred) or FRISBII_API_KEY in .env',
    )
  }
  return key
}

function basicAuthHeader(apiKey: string): string {
  return `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`
}

const DEFAULT_TIMEOUT_MS = 8000

/**
 * fetch with an AbortController timeout and optional bounded retry. A slow or
 * hung gateway must not tie up a serverless invocation until the platform
 * timeout (audit F7). Only pass `retries` for idempotent requests (GET/DELETE).
 */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; retries?: number } = {},
): Promise<Response> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, retries = 0 } = options
  let lastError: unknown

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetch(url, { ...init, signal: controller.signal })
    } catch (err) {
      lastError = err
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt))
        continue
      }
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError
}

function sanitizeHandle(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.\-@]/g, '-').slice(0, 255)
}

export function orderHandleFromId(orderId: string | number): string {
  return sanitizeHandle(String(orderId))
}

function computeWebhookSignature(timestamp: string, id: string, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}${id}`).digest('hex')
}

function signaturesMatch(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected)
  const actualBuffer = Buffer.from(actual)

  if (expectedBuffer.length !== actualBuffer.length) {
    return false
  }

  return timingSafeEqual(expectedBuffer, actualBuffer)
}

function verifyWebhookSignature(
  event: FrisbiiWebhookEvent,
  headers: Record<string, string>,
  secret: string,
): void {
  const headerSignature =
    headers['x-frisbii-signature'] ??
    headers['X-Frisbii-Signature'] ??
    headers['x-reepay-signature'] ??
    headers['X-Reepay-Signature']

  const timestamp = event.timestamp
  const id = event.id

  // Only strings are signed; a number/object here is treated as missing, so it
  // fails as a bad signature (never as a TypeError).
  if (typeof timestamp === 'string' && timestamp && typeof id === 'string' && id) {
    const computed = computeWebhookSignature(timestamp, id, secret)
    const provided = typeof event.signature === 'string' ? event.signature : headerSignature
    if (typeof provided === 'string' && provided && signaturesMatch(computed, provided)) {
      return
    }

    console.error('[frisbii webhook] signature mismatch', {
      eventId: id,
      hasBodySignature: Boolean(event.signature),
      hasHeaderSignature: Boolean(headerSignature),
      hint: 'FLATPAY_WEBHOOK_SECRET must match the Secret key in Frisbii → Configuration → Webhooks',
    })
  } else {
    console.error('[frisbii webhook] signature verification skipped: missing timestamp or id', {
      hasTimestamp: Boolean(timestamp),
      hasId: Boolean(id),
    })
  }

  // NOTE: verification succeeds ONLY via the HMAC-over-secret comparison above.
  // A previous fallback here compared event.signature against the header
  // signature — two request-controlled values — which authenticated nothing and
  // let anyone forge a "settled" webhook (audit F1). Never compare two
  // request-derived values as an auth check.
  throw new Error('Invalid Frisbii webhook signature')
}

/** Frisbii events that mean money was secured for the charge. */
const PAID_EVENTS = new Set(['invoice_authorized', 'invoice_settled'])
/** Frisbii events that mean the charge is finally cancelled. */
const CANCELLED_EVENTS = new Set(['invoice_cancelled'])

/**
 * Map a Frisbii event type to the order transition it may trigger.
 *
 * Only exact event names are mapped (audit item 1). `invoice_failed` is NOT a
 * cancellation: Frisbii documents that a failed charge "may later be
 * authorized, settled, cancelled or fail again" with the same handle, so one
 * declined card attempt must not cancel the order. It maps to `pending` (logged,
 * no change). Everything else (refunds, reactivations, customer events) is
 * `pending` as well. The resulting status is a trigger only: the charge state is
 * confirmed with the gateway before anything is written (applyPaymentWebhook).
 */
export function resolveWebhookStatus(eventType: string): PaymentWebhookStatus {
  const normalized = eventType.trim().toLowerCase()
  if (PAID_EVENTS.has(normalized)) return 'paid'
  if (CANCELLED_EVENTS.has(normalized)) return 'cancelled'
  return 'pending'
}

/**
 * Frisbii retries a failing webhook for up to 3 days, so an event older than
 * that (plus a day of margin for clock skew and slow retries) cannot be a
 * legitimate delivery. This is a replay ceiling, not a freshness window: a
 * ±5-minute limit would drop legitimate retries (audit item 16). Duplicates
 * within the window are caught by event-id dedupe (item 7), and every state
 * change is confirmed with the gateway anyway.
 */
export const WEBHOOK_MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000

export function isWebhookTooOld(timestamp: string | undefined, now: Date = new Date()): boolean {
  if (!timestamp) return false
  const sentAt = Date.parse(timestamp)
  if (!Number.isFinite(sentAt)) return false
  return now.getTime() - sentAt > WEBHOOK_MAX_AGE_MS
}

/** Convert DKK to øre without float drift (e.g. 1.005 → 101, not 100). */
export function dkkToMinorUnits(amountDkk: number): number {
  return toOre(amountDkk)
}

export class FrisbiiPaymentGateway implements PaymentGateway {
  private readonly apiBaseUrl: string
  private readonly checkoutApiBaseUrl: string

  constructor(
    apiBaseUrl = process.env.FLATPAY_API_BASE_URL ?? DEFAULT_API_BASE_URL,
    checkoutApiBaseUrl =
      process.env.FLATPAY_CHECKOUT_API_BASE_URL ?? DEFAULT_CHECKOUT_API_BASE_URL,
  ) {
    this.apiBaseUrl = apiBaseUrl.replace(/\/$/, '')
    this.checkoutApiBaseUrl = checkoutApiBaseUrl.replace(/\/$/, '')
  }

  async createPaymentLink(params: CreatePaymentLinkParams): Promise<CreatePaymentLinkResult> {
    const apiKey = getApiKey()
    const handle = sanitizeHandle(String(params.orderId))
    const customerHandle = sanitizeHandle(params.customerEmail)

    // TODO(owner decision, audit "settle" observation): this session is created
    // without `settle`, which Frisbii defaults to false, so a successful payment
    // is only AUTHORISED and must be captured within ~7 days or the money is
    // never collected. Waiting on the owner to check the Frisbii dashboard (are
    // paid orders `authorized` or `settled`?). If authorised only, either send
    // `settle: true` here or add a capture step on paid → shipped. Deliberately
    // left unchanged until then.
    const body = {
      order: {
        handle,
        amount: dkkToMinorUnits(params.amountDkk),
        currency: params.currency,
        customer: {
          email: params.customerEmail,
          handle: customerHandle,
        },
      },
      accept_url: params.returnUrl,
      cancel_url: params.returnUrl,
    }

    // No retry: creating a charge session is not idempotent.
    const response = await fetchWithTimeout(`${this.checkoutApiBaseUrl}/session/charge`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: basicAuthHeader(apiKey),
      },
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const detail = await response.text()
      throw new Error(`Frisbii createPaymentLink failed (${response.status}): ${detail}`)
    }

    const data = (await response.json()) as ChargeSessionResponse

    if (!data.id || !data.url) {
      throw new Error('Frisbii createPaymentLink returned an invalid response')
    }

    return {
      paymentLinkUrl: data.url,
      paymentReference: data.id,
    }
  }

  async cancelPaymentSession(sessionId: string): Promise<CancelPaymentSessionResult> {
    const apiKey = getApiKey()
    const id = sessionId.trim()

    if (!id) {
      return { ok: false, notFound: false, error: 'Missing session id' }
    }

    const response = await fetchWithTimeout(
      `${this.checkoutApiBaseUrl}/session/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          Authorization: basicAuthHeader(apiKey),
        },
      },
      { retries: 2 },
    )

    if (response.status === 204 || response.status === 404) {
      return response.status === 404 ? { ok: false, notFound: true } : { ok: true }
    }

    const detail = await response.text()
    return {
      ok: false,
      notFound: false,
      error: `Frisbii cancelPaymentSession failed (${response.status}): ${detail}`,
    }
  }

  async handleWebhook(
    body: unknown,
    headers: Record<string, string>,
  ): Promise<PaymentWebhookResult> {
    const webhookSecret = process.env.FLATPAY_WEBHOOK_SECRET

    // A JSON `null`, array or scalar is not a webhook (security review INPUT-8).
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new InvalidWebhookPayloadError('Frisbii webhook body must be a JSON object')
    }
    const event = body as FrisbiiWebhookEvent

    if (webhookSecret) {
      verifyWebhookSignature(event, headers, webhookSecret)
    } else if (process.env.NODE_ENV === 'production') {
      // Fail closed: a missing secret is a misconfiguration, not a licence to
      // mutate payment state from an unverified request (audit F2).
      throw new Error(
        'FLATPAY_WEBHOOK_SECRET is not configured — refusing to process an unverified payment webhook',
      )
    } else {
      console.warn(
        '[frisbii webhook] FLATPAY_WEBHOOK_SECRET not set — accepting webhook without signature verification (non-production only)',
      )
    }

    // Checked after the signature, so unsigned junk still answers 401. A signed
    // event with a non-string field is malformed, not a server error (INPUT-8).
    for (const field of [
      'id',
      'timestamp',
      'event_type',
      'event_id',
      'invoice',
      'payment_method_reference',
    ] as const) {
      const value = event[field]
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new InvalidWebhookPayloadError(`Frisbii webhook field ${field} must be a string`)
      }
    }
    const str = (value: string | null | undefined): string | undefined =>
      typeof value === 'string' ? value : undefined

    const eventType = str(event.event_type)
    const invoice = str(event.invoice)
    const sessionId = str(event.payment_method_reference)
    const status = resolveWebhookStatus(eventType?.toLowerCase() ?? '')

    return {
      orderId: invoice ?? '',
      paymentReference: sessionId ?? invoice ?? '',
      status,
      webhookId: str(event.id),
      eventId: str(event.event_id),
      eventType,
      sessionId,
      eventTimestamp: str(event.timestamp),
    }
  }

  /** Fetch the charge server-to-server (return URL, webhook confirmation, cron). */
  async getCharge(orderHandle: string): Promise<ChargeInfo | null> {
    const apiKey = getApiKey()
    const handle = sanitizeHandle(orderHandle)

    const response = await fetchWithTimeout(
      `${this.apiBaseUrl}/charge/${encodeURIComponent(handle)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: basicAuthHeader(apiKey),
        },
      },
      { retries: 2 },
    )

    if (response.status === 404) {
      return null
    }

    if (!response.ok) {
      console.warn('[frisbii] getCharge failed', {
        handle,
        status: response.status,
      })
      throw new Error(`Frisbii getCharge failed (${response.status})`)
    }

    const data = (await response.json()) as {
      state?: string
      amount?: number
      currency?: string
    }
    return {
      state: (data.state ?? '').toLowerCase(),
      amountMinor: typeof data.amount === 'number' ? data.amount : null,
      currency: data.currency ?? null,
    }
  }
}

export function createFrisbiiGateway(): PaymentGateway {
  return new FrisbiiPaymentGateway()
}
