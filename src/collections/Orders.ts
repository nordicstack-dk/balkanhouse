import type { CollectionConfig } from 'payload'

import {
  ORDER_STATUS,
  ORDER_STATUS_OPTIONS,
  SHIPPING_METHOD,
  SHIPPING_METHOD_OPTIONS,
  UNIT_OPTIONS,
} from '@/lib/contracts'
import {
  sendOrderCancelled,
  sendOrderShipped,
  sendPaymentConfirmed,
} from '@/lib/email/send-order-email'
import { generateOrderNumber } from '@/lib/orders/order-number'
import {
  applyCustomerSnapshot,
  orderNeedsCustomerSnapshot,
  relationId,
} from '@/lib/orders/customer-snapshot'
import { orderHasAdminAdjustments, syncAdminAdjustments } from '@/lib/orders/admin-adjustments'
import {
  assertOrderFinancialFieldsUnchanged,
  canUpdateOrderFinancialFields,
} from '@/lib/orders/order-financial-lock'
import { assertOrderStatusTransition } from '@/lib/orders/order-transitions'
import { releaseGatewaySessionAfterManualPaid } from '@/lib/orders/manual-paid'
import type { OrderStatus } from '@/lib/contracts'
import { syncOrderTotalsData } from '@/lib/orders/order-totals'
import { runAfterResponse } from '@/lib/after-response'
import { sendPaymentLinkHandler } from '@/collections/endpoints/send-payment-link'
import { cancelPaymentLinkHandler } from '@/collections/endpoints/cancel-payment-link'
import { resendOrderEmailHandler } from '@/collections/endpoints/resend-order-email'
import { createLogger } from '@/lib/log'
import type { Order } from '@/payload-types'
import { authenticatedOnly } from '@/access'

const log = createLogger('orders')

export const Orders: CollectionConfig = {
  slug: 'orders',
  labels: {
    singular: 'Order',
    plural: 'Orders',
  },
  access: { ...authenticatedOnly },
  admin: {
    useAsTitle: 'orderNumber',
    defaultColumns: ['orderNumber', 'status', 'customerEmail', 'totalDkk', 'createdAt'],
    listSearchableFields: ['orderNumber', 'customerEmail', 'customerLastName'],
    group: 'Sales',
    description: 'Customer orders. Confirm new orders, send the payment link, then mark as shipped.',
    components: {
      beforeListTable: ['@/components/admin/OrdersAttention#OrdersAttentionBanner'],
    },
  },
  endpoints: [
    {
      path: '/:id/send-payment-link',
      method: 'post',
      handler: sendPaymentLinkHandler,
    },
    {
      path: '/:id/cancel-payment-link',
      method: 'post',
      handler: cancelPaymentLinkHandler,
    },
    {
      path: '/:id/resend-email',
      method: 'post',
      handler: resendOrderEmailHandler,
    },
  ],
  fields: [
    {
      name: 'orderNumber',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      // Generated up front: the field is read-only, so the admin "new order"
      // form could never pass its required check otherwise.
      defaultValue: () => generateOrderNumber(),
      admin: {
        readOnly: true,
      },
    },
    {
      name: 'locale',
      type: 'text',
      defaultValue: 'ro',
      // Kept as text (not a select) to avoid a column-type change on db push;
      // validate constrains it to the routing locales instead (audit F33).
      validate: (value: unknown) =>
        value == null || (typeof value === 'string' && ['ro', 'da', 'en'].includes(value))
          ? true
          : 'Locale must be one of ro, da, en',
      admin: {
        readOnly: true,
        position: 'sidebar',
        description: 'Shop language the customer ordered in (ro/da/en). Drives email language and the payment-return page.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      // Indexed: filtered on every expiry-cron run and payment-path guard (audit F16).
      index: true,
      defaultValue: ORDER_STATUS.AWAITING_CONFIRMATION,
      options: ORDER_STATUS_OPTIONS,
      admin: {
        position: 'sidebar',
        description:
          'Allowed changes: awaiting confirmation → cancelled; awaiting payment → paid (paid by other means); paid → shipped or cancelled; shipped → cancelled. Sending or cancelling a payment link moves between awaiting confirmation and awaiting payment. Cancel paid or shipped orders only after refunding in Frisbii.',
      },
    },
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Customer',
          fields: [
            {
              name: 'customer',
              type: 'relationship',
              relationTo: 'customers',
              // Indexed for customer→orders join lookups.
              index: true,
              admin: {
                description:
                  'Optional link to a saved customer record. Choosing one fills in the blank fields below (and the delivery address for a delivery order).',
              },
            },
            {
              name: 'customerFirstName',
              type: 'text',
              required: true,
            },
            {
              name: 'customerLastName',
              type: 'text',
              required: true,
              // Indexed: an admin list-search field (audit F17).
              index: true,
            },
            {
              name: 'customerPhone',
              type: 'text',
              required: true,
            },
            {
              name: 'customerEmail',
              type: 'email',
              required: true,
              // Indexed: an admin list-search field and common support lookup (audit F17).
              index: true,
            },
          ],
        },
        {
          label: 'Line items',
          fields: [
            {
              name: 'lineItems',
              type: 'array',
              required: true,
              minRows: 1,
              fields: [
                {
                  name: 'product',
                  type: 'relationship',
                  relationTo: 'products',
                  admin: {
                    description: 'Reference only — prices are snapshotted below',
                    components: {
                      Field: '@/components/admin/OrderLineProductField#OrderLineProductField',
                    },
                  },
                },
                {
                  name: 'sku',
                  type: 'text',
                  required: true,
                },
                {
                  name: 'productName',
                  type: 'text',
                  required: true,
                },
                {
                  name: 'unit',
                  type: 'select',
                  required: true,
                  options: UNIT_OPTIONS,
                },
                {
                  name: 'unitPriceDkk',
                  type: 'number',
                  required: true,
                  min: 0,
                  admin: {
                    components: {
                      Field: '@/components/admin/order-line-item-fields/OrderLineItemFields#OrderLineUnitPriceField',
                    },
                  },
                },
                {
                  name: 'quantity',
                  type: 'number',
                  required: true,
                  min: 1,
                  admin: {
                    components: {
                      Field: '@/components/admin/order-line-item-fields/OrderLineItemFields#OrderLineQuantityField',
                    },
                  },
                },
                {
                  name: 'lineTotalDkk',
                  type: 'number',
                  required: true,
                  min: 0,
                  admin: {
                    description: 'Auto-calculated from unit price × quantity; editable for custom totals',
                    components: {
                      Field: '@/components/admin/order-line-item-fields/OrderLineItemFields#OrderLineTotalField',
                    },
                  },
                },
                {
                  name: 'originalQuantity',
                  type: 'number',
                  min: 1,
                  admin: {
                    readOnly: true,
                    description: 'Customer-ordered quantity before admin adjustment',
                  },
                },
                {
                  name: 'originalUnitPriceDkk',
                  type: 'number',
                  min: 0,
                  admin: {
                    readOnly: true,
                    description: 'Customer-ordered unit price before admin adjustment',
                  },
                },
                {
                  name: 'lineTotalOverridden',
                  type: 'checkbox',
                  defaultValue: false,
                  admin: {
                    hidden: true,
                  },
                },
                {
                  name: 'adminAdjusted',
                  type: 'checkbox',
                  defaultValue: false,
                  admin: {
                    readOnly: true,
                    description:
                      'Set when quantity, price, line total, or product was changed by admin',
                  },
                },
              ],
            },
          ],
        },
        {
          label: 'Shipping',
          fields: [
            {
              name: 'shippingMethod',
              type: 'select',
              label: 'Shipping method',
              defaultValue: SHIPPING_METHOD.PICKUP,
              options: SHIPPING_METHOD_OPTIONS,
            },
            {
              name: 'customerAddress',
              type: 'group',
              label: 'Delivery address',
              admin: {
                condition: (data) => data.shippingMethod === SHIPPING_METHOD.DELIVERY,
                description: 'Customer delivery address',
              },
              fields: [
                {
                  name: 'street',
                  type: 'text',
                  label: 'Street',
                },
                {
                  name: 'city',
                  type: 'text',
                  label: 'City',
                },
                {
                  name: 'postalCode',
                  type: 'text',
                  label: 'Postal code',
                },
                {
                  name: 'country',
                  type: 'text',
                  defaultValue: 'DK',
                  admin: {
                    hidden: true,
                  },
                },
              ],
            },
            {
              name: 'pickupNotes',
              type: 'textarea',
              label: 'Pickup notes',
              admin: {
                condition: (data) => data.shippingMethod === SHIPPING_METHOD.PICKUP,
                description: 'Customer notes for pickup (e.g. preferred time)',
              },
            },
            {
              name: 'trackingNumber',
              type: 'text',
              label: 'Tracking number',
              admin: {
                description: 'Optional — add when the order is shipped',
              },
            },
          ],
        },
        {
          label: 'Payment',
          fields: [
            {
              name: 'sendPaymentLinkAction',
              type: 'ui',
              admin: {
                components: {
                  Field: '@/components/admin/SendPaymentLinkButton#SendPaymentLinkButton',
                },
              },
            },
            {
              name: 'cancelPaymentLinkAction',
              type: 'ui',
              admin: {
                components: {
                  Field: '@/components/admin/CancelPaymentLinkButton#CancelPaymentLinkButton',
                },
              },
            },
            {
              name: 'cancelPaidOrderAction',
              type: 'ui',
              admin: {
                components: {
                  Field: '@/components/admin/CancelPaidOrderButton#CancelPaidOrderButton',
                },
              },
            },
            {
              name: 'paymentProvider',
              type: 'text',
              admin: {
                readOnly: true,
              },
            },
            {
              name: 'paymentReference',
              type: 'text',
              // Indexed: the primary order lookup key on every incoming webhook (audit F15).
              index: true,
              admin: {
                readOnly: true,
              },
            },
            {
              name: 'paymentLinkUrl',
              type: 'text',
              admin: {
                readOnly: true,
              },
            },
            {
              name: 'paymentLinkSentAt',
              type: 'date',
              admin: {
                readOnly: true,
                description: 'When the payment link was last sent to the customer',
                date: {
                  pickerAppearance: 'dayAndTime',
                },
              },
            },
            {
              name: 'paidAt',
              type: 'date',
              admin: {
                readOnly: true,
                date: {
                  pickerAppearance: 'dayAndTime',
                },
              },
            },
            {
              name: 'paymentAmountDkk',
              type: 'number',
              min: 0,
              admin: {
                readOnly: true,
                description:
                  'Amount sent to Frisbii with the current payment link. Compared with the charged amount when the payment arrives.',
              },
            },
            {
              name: 'paymentAlert',
              type: 'textarea',
              admin: {
                description:
                  'Set automatically when a payment needs a human: the charged amount differs from the order, or a payment arrived for a cancelled order. Check Frisbii, resolve (refund or reinstate), then clear this field.',
              },
            },
          ],
        },
        {
          label: 'Email activity',
          description: 'Delivery status of order emails, tracked from Resend webhooks.',
          fields: [
            {
              name: 'emailActivity',
              type: 'ui',
              admin: {
                components: {
                  Field: '@/components/admin/OrderEmailActivity#OrderEmailActivity',
                },
              },
            },
          ],
        },
      ],
    },
    {
      // Renders nothing. It lives in the sidebar because the sidebar stays
      // mounted whichever tab is open: it watches the customer and the
      // shipping method and fills in the customer's details.
      name: 'customerAutofill',
      type: 'ui',
      admin: {
        position: 'sidebar',
        components: {
          Field: '@/components/admin/OrderCustomerAutofill#OrderCustomerAutofill',
        },
      },
    },
    {
      name: 'subtotalDkk',
      type: 'number',
      required: true,
      min: 0,
      admin: {
        // Always recomputed from the line items on save, so typing here had no effect.
        readOnly: true,
        position: 'sidebar',
        description:
          'Calculated from the line items. Totals and line items are locked while a payment link is live and after payment. Saving a change then shows an error.',
        components: {
          Field: '@/components/admin/OrderTotalsFields#OrderSubtotalField',
        },
      },
    },
    {
      name: 'shippingCostDkk',
      type: 'number',
      min: 0,
      defaultValue: 0,
      admin: {
        position: 'sidebar',
        description:
          'Filled in for a home-delivery order from Site Settings (delivery price, free from the threshold). Type another amount to overrule it.',
        components: {
          Field: '@/components/admin/OrderTotalsFields#OrderShippingCostField',
        },
      },
    },
    {
      name: 'discountDkk',
      type: 'number',
      min: 0,
      defaultValue: 0,
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'totalDkk',
      type: 'number',
      required: true,
      min: 0,
      admin: {
        readOnly: true,
        position: 'sidebar',
        description: 'Calculated: subtotal + shipping cost − discount.',
        components: {
          Field: '@/components/admin/OrderTotalsFields#OrderGrandTotalField',
        },
      },
    },
    {
      name: 'hasAdminAdjustments',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        readOnly: true,
        position: 'sidebar',
        description: 'True when line items were modified after the order was placed',
      },
    },
    {
      name: 'anonymisedAt',
      type: 'date',
      admin: {
        readOnly: true,
        position: 'sidebar',
        description:
          'Set when the retention job blanked the customer’s personal data on this order (Site Settings → Privacy). Amounts and lines are kept for bookkeeping.',
      },
    },
    {
      name: 'notes',
      type: 'textarea',
      admin: {
        description:
          'Internal notes (not shown to customer). When cancelling a paid order, include the Frisbii refund reference here.',
      },
    },
  ],
  hooks: {
    beforeDelete: [
      async ({ req, id }) => {
        // Remove the order's email-activity rows first. order_emails.order is a
        // required (NOT NULL) relationship whose FK is ON DELETE SET NULL, so
        // deleting an order would otherwise make Postgres try to null order_id
        // and violate the NOT NULL constraint — aborting the whole delete
        // transaction (prod: "current transaction is aborted"). Passing req keeps
        // this in the same transaction as the order delete.
        await req.payload.delete({
          collection: 'order-emails',
          where: { order: { equals: id } },
          req,
        })
      },
    ],
    beforeValidate: [
      // Everything a new order can work out for itself is filled in here,
      // before validation, so required fields the admin form (or an API
      // caller) left to the server do not fail the "required" check. Checkout
      // sends all of it already, so nothing changes for its orders.
      async ({ data, operation, req }) => {
        if (operation !== 'create' || !data) {
          return data
        }

        let next: Record<string, unknown> = data

        if (!next.orderNumber) {
          next = { ...next, orderNumber: generateOrderNumber() }
        }

        // A saved customer supplies the contact fields that were left blank.
        const customerId = relationId(next.customer)
        if (customerId != null && orderNeedsCustomerSnapshot(next)) {
          const customer = await req.payload.findByID({
            collection: 'customers',
            id: customerId,
            depth: 0,
            disableErrors: true,
            req,
          })
          next = applyCustomerSnapshot(next, customer)
        }

        if (Array.isArray(next.lineItems) && next.lineItems.length > 0) {
          next = syncOrderTotalsData(next)
        }

        return next
      },
    ],
    beforeChange: [
      ({ data, operation, originalDoc, context }) => {
        if (!data) {
          return data
        }

        if (operation === 'update' && originalDoc) {
          // Status rules (audit item 6). Server code that moves orders
          // (endpoints, webhook, return page, cron) passes systemTransition.
          const from = originalDoc.status as OrderStatus
          const to = (data.status ?? from) as OrderStatus
          const system = Boolean(context?.systemTransition)
          assertOrderStatusTransition(from, to, { system })

          // Manual "paid by other means" (audit item 2): record when.
          if (
            !system &&
            from === ORDER_STATUS.AWAITING_PAYMENT &&
            to === ORDER_STATUS.PAID &&
            !data.paidAt
          ) {
            data.paidAt = new Date().toISOString()
          }

          // Throws a visible ValidationError (no silent drop, audit item 6).
          assertOrderFinancialFieldsUnchanged(data as Partial<Order>, originalDoc as Order)
        }

        const financiallyLocked =
          operation === 'update' &&
          originalDoc != null &&
          !canUpdateOrderFinancialFields(originalDoc as Order)

        if (financiallyLocked) {
          return data
        }

        if (operation === 'update' && data.lineItems && originalDoc?.lineItems) {
          data.lineItems = syncAdminAdjustments(
            data.lineItems,
            originalDoc.lineItems,
            operation,
          ) as typeof data.lineItems
          data.hasAdminAdjustments = orderHasAdminAdjustments(data.lineItems)
        }

        const shouldRecalculateTotals =
          data.lineItems ||
          data.shippingCostDkk !== undefined ||
          data.discountDkk !== undefined

        if (shouldRecalculateTotals && (data.lineItems || originalDoc?.lineItems)) {
          return syncOrderTotalsData(data, originalDoc as Order | undefined)
        }

        return data
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, operation, context, req }) => {
        if (operation !== 'update' || !previousDoc) {
          return
        }

        const order = doc as Order
        const prevStatus = previousDoc.status
        const nextStatus = order.status

        if (prevStatus === nextStatus) {
          return
        }

        log.info('status changed', {
          orderNumber: order.orderNumber,
          orderId: order.id,
          from: prevStatus,
          to: nextStatus,
        })

        // Manual paid while a link was live: withdraw the gateway session after
        // commit, unless the customer has in fact paid on it (audit item 2).
        if (
          !context?.systemTransition &&
          prevStatus === ORDER_STATUS.AWAITING_PAYMENT &&
          nextStatus === ORDER_STATUS.PAID &&
          order.paymentReference
        ) {
          await runAfterResponse(() => releaseGatewaySessionAfterManualPaid(order), {
            event: 'manual_paid_session_release',
            orderId: order.id,
          })
        }

        // afterChange runs inside the update's DB transaction, before commit.
        // A caller that must not emit a phantom email if that transaction rolls
        // back (e.g. the long-running expiry cron) sets skipStatusEmail and
        // sends the email itself after the update has committed.
        if (context?.skipStatusEmail) {
          log.info('status email deferred to caller', { orderId: order.id, to: nextStatus })
          return
        }

        const sender =
          nextStatus === ORDER_STATUS.PAID
            ? sendPaymentConfirmed
            : nextStatus === ORDER_STATUS.SHIPPED
              ? sendOrderShipped
              : nextStatus === ORDER_STATUS.CANCELLED
                ? sendOrderCancelled
                : null

        if (!sender) {
          return
        }

        // Send AFTER the response, not inline here. Payload commits this
        // update's transaction only once every hook returns, so awaiting the
        // Resend send (plus its order-emails write, which takes a second pool
        // connection) inside this hook holds the transaction and a DB
        // connection open across the whole network round-trip. Under the small
        // serverless pool that starved connections and left the update to time
        // out and roll back — the admin Save spun forever and the status change
        // was lost. Deferring lets the status commit immediately; Vercel keeps
        // the instance alive for the deferred send via `after()`/waitUntil.
        await runAfterResponse(() => sender(order, { payload: req.payload }), {
          event: 'status_email',
          orderId: order.id,
          to: nextStatus,
        })
      },
    ],
  },
}
