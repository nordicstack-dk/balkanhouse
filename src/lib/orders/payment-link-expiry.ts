/**
 * How long a payment link stays payable. One source for the expiry cron and
 * the payment-link email, so the date the customer is told is the date the
 * cron cancels on (audit item 28).
 */
export function getPaymentLinkExpiryHours(): number {
  const raw = process.env.PAYMENT_LINK_EXPIRY_HOURS
  const parsed = raw ? Number.parseInt(raw, 10) : 72
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 72
}

/** When a link sent at `sentAt` expires. */
export function paymentLinkExpiresAt(sentAt: Date | string): Date {
  const sent = typeof sentAt === 'string' ? new Date(sentAt) : sentAt
  return new Date(sent.getTime() + getPaymentLinkExpiryHours() * 60 * 60 * 1000)
}
