'use server'

import { isHumanCheckout } from '@/lib/bot-check'
import type { CartItem } from '@/lib/cart'
import {
  createOrder,
  type CheckoutCustomerInput,
  type CreateOrderResult,
} from '@/lib/orders/create-order'

export async function submitCheckout(
  customer: CheckoutCustomerInput,
  items: CartItem[],
  locale?: string,
): Promise<CreateOrderResult> {
  // Vercel BotID: refuse automated checkouts before any order work runs.
  if (!(await isHumanCheckout())) return { ok: false, error: 'bot_detected' }
  return createOrder({ customer, items, locale })
}
