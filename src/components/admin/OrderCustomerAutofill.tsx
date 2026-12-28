'use client'

import { useConfig, useDocumentInfo, useForm, useFormFields } from '@payloadcms/ui'
import type { UIFieldClientComponent } from 'payload'
import { useEffect, useRef } from 'react'

import { SHIPPING_METHOD } from '@/lib/contracts'
import {
  customerSnapshotValues,
  isBlankText,
  relationId,
  type CustomerSnapshotSource,
} from '@/lib/orders/customer-snapshot'

/**
 * Invisible helper on the order form. Choosing a saved customer copies their
 * name, phone and email into the order's own fields, and for a delivery order
 * their address, so the admin does not retype them.
 *
 * It sits in the sidebar (not on the customer field) because only the open
 * tab's fields are mounted: from here it also sees the shipping method change
 * on the Shipping tab, and it keeps track of what it filled in across tabs.
 *
 * It only fills a field that is blank or still holds what it put there, so
 * anything typed by hand stays. An order that is already saved is left alone
 * until the admin changes the customer or the shipping method.
 */
export const OrderCustomerAutofill: UIFieldClientComponent = () => {
  const { id: documentId } = useDocumentInfo()
  const { config } = useConfig()
  const { dispatchFields, getFields } = useForm()

  const customerId = relationId(useFormFields(([fields]) => fields.customer?.value))
  const isDelivery =
    useFormFields(([fields]) => fields.shippingMethod?.value) === SHIPPING_METHOD.DELIVERY

  const selection = `${customerId ?? ''}|${isDelivery}`
  // For a saved order the selection it opens with counts as already handled.
  const appliedSelection = useRef<string | null>(documentId != null ? selection : null)
  const autofilled = useRef<Record<string, string>>({})
  // Relative on purpose (like the line-item product lookup): always the origin
  // the admin was opened on, whatever NEXT_PUBLIC_SERVER_URL says.
  const customersUrl = `${config.routes.api}/customers`

  useEffect(() => {
    if (selection === appliedSelection.current) {
      return
    }

    if (customerId == null) {
      appliedSelection.current = selection
      return
    }

    let cancelled = false

    const fillFromCustomer = async () => {
      try {
        const response = await fetch(`${customersUrl}/${encodeURIComponent(customerId)}?depth=0`, {
          credentials: 'include',
        })
        if (!response.ok || cancelled) {
          return
        }

        const customer = (await response.json()) as CustomerSnapshotSource
        if (cancelled) {
          return
        }

        const fields = getFields()
        const values = customerSnapshotValues(customer, { includeAddress: isDelivery })

        // Switching to a customer who has no value for a field (or to pickup,
        // which takes no address) must not leave the previous customer's
        // value behind.
        for (const [fieldPath, previous] of Object.entries(autofilled.current)) {
          if (fieldPath in values) {
            continue
          }

          delete autofilled.current[fieldPath]
          if (fields[fieldPath]?.value === previous) {
            dispatchFields({ type: 'UPDATE', path: fieldPath, value: '' })
          }
        }

        for (const [fieldPath, value] of Object.entries(values)) {
          const current = fields[fieldPath]?.value
          const untouched = isBlankText(current) || current === autofilled.current[fieldPath]
          if (!untouched) {
            continue
          }

          autofilled.current[fieldPath] = value
          if (current === value) {
            continue
          }

          dispatchFields({
            type: 'UPDATE',
            path: fieldPath,
            value,
            // Clears a "required" error left by an earlier Save attempt.
            valid: true,
            errorMessage: undefined,
          })
        }

        appliedSelection.current = selection
      } catch {
        // Leave the fields as they are; the admin can still type them.
      }
    }

    void fillFromCustomer()

    return () => {
      cancelled = true
    }
  }, [customerId, customersUrl, dispatchFields, getFields, isDelivery, selection])

  return null
}
