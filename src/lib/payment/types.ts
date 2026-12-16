export interface CreatePaymentLinkParams {
  orderId: string | number
  amountDkk: number
  currency: 'DKK'
  customerEmail: string
  returnUrl: string
}

export interface CreatePaymentLinkResult {
  paymentLinkUrl: string
  paymentReference: string
}

export type PaymentWebhookStatus = 'paid' | 'cancelled' | 'pending'

export interface PaymentWebhookResult {
  orderId: string
  paymentReference: string
  status: PaymentWebhookStatus
  /**
   * Webhook id (Frisbii `id`). Covered by the signature, so it is the dedupe
   * key (security review AUTHZ-9); a redelivery of one webhook keeps it.
   */
  webhookId?: string
  /** Event id (Frisbii `event_id`). NOT covered by the signature. */
  eventId?: string
  eventType?: string
  /** Charge session id from Frisbii (`payment_method_reference`). */
  sessionId?: string
  /** Event creation time as sent by the gateway (ISO 8601), when present. */
  eventTimestamp?: string
}

/**
 * A webhook body that is not the shape the gateway documents (not a JSON
 * object, or a field of the wrong type). The route answers 400, not 500.
 */
export class InvalidWebhookPayloadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidWebhookPayloadError'
  }
}

/**
 * A charge as the gateway reports it server-to-server. Used to confirm what a
 * webhook claims before acting on it (audit items 1, 3 and 16).
 */
export interface ChargeInfo {
  /** Gateway charge state, lower-cased (`authorized`, `settled`, `failed`, `cancelled`, …). */
  state: string
  /** Charged amount in minor units (øre), when the gateway reports it. */
  amountMinor: number | null
  currency: string | null
}

export type CancelPaymentSessionResult =
  | { ok: true }
  | { ok: false; notFound: true }
  | { ok: false; notFound: false; error: string }

export interface PaymentGateway {
  createPaymentLink(params: CreatePaymentLinkParams): Promise<CreatePaymentLinkResult>
  /** Invalidates a checkout session so the payment link can no longer be used. */
  cancelPaymentSession(sessionId: string): Promise<CancelPaymentSessionResult>
  handleWebhook(body: unknown, headers: Record<string, string>): Promise<PaymentWebhookResult>
  /**
   * Fetch the charge for an order handle. Resolves `null` when the gateway has
   * no such charge (404); throws on any other failure so callers can retry.
   */
  getCharge(orderHandle: string): Promise<ChargeInfo | null>
}
