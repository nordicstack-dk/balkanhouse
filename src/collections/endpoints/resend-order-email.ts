import { headersWithCors } from 'payload'
import type { PayloadHandler } from 'payload'

import { resendOrderEmail } from '@/lib/orders/resend-order-email'

/** POST /api/orders/:id/resend-email  { emailId } — admin only (audit item 19). */
export const resendOrderEmailHandler: PayloadHandler = async (req) => {
  const respond = (body: unknown, status: number) =>
    Response.json(body, { status, headers: headersWithCors({ headers: new Headers(), req }) })

  if (!req.user) return respond({ error: 'Unauthorized' }, 401)

  const id = req.routeParams?.id
  let emailId: unknown
  try {
    emailId = ((await req.json?.()) as { emailId?: unknown } | undefined)?.emailId
  } catch {
    emailId = undefined
  }
  if (!id || (typeof emailId !== 'number' && typeof emailId !== 'string')) {
    return respond({ error: 'Missing order id or emailId' }, 400)
  }

  const result = await resendOrderEmail(req.payload, id as string | number, emailId)
  return result.ok ? respond({ ok: true }, 200) : respond({ error: result.error }, result.status)
}
