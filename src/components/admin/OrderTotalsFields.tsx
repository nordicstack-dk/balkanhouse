'use client'

import {
  NumberField,
  useConfig,
  useDocumentInfo,
  useForm,
  useFormFields,
  useFormInitializing,
} from '@payloadcms/ui'
import type { NumberFieldClientComponent } from 'payload'
import React, { useEffect, useRef, useState } from 'react'

import { businessInfoFromSettings, deliveryCostDkk, type BusinessInfo } from '@/lib/business-info'
import { SHIPPING_METHOD } from '@/lib/contracts'
import { nextAutoShippingCost } from '@/lib/orders/auto-shipping-cost'
import { isUnsetNumber, toFiniteNumber } from '@/lib/orders/line-item-row-path'
import { isOrderFinanciallyLockedDoc } from '@/lib/orders/order-lock-status'
import { computeOrderTotals, orderTotalsInputFromFormState } from '@/lib/orders/order-totals'
import type { Order } from '@/payload-types'

/**
 * Keeps a sidebar total in step with the line items, shipping cost and
 * discount while the admin edits the order. The server recomputes both totals
 * on save with the same function (Orders beforeValidate / beforeChange), so
 * this shows what will be stored.
 *
 * A total that is already saved is only rewritten after one of its inputs
 * changes, never just because the order was opened: opening a paid order must
 * not touch its locked amounts.
 */
function useAutoOrderTotal(path: string, key: 'subtotalDkk' | 'totalDkk'): void {
  const { dispatchFields } = useForm()
  // The form replaces its whole state in its own mount effect, which runs after
  // this one: anything dispatched before that is thrown away.
  const initializing = useFormInitializing()
  const computed = useFormFields(
    ([fields]) => computeOrderTotals(orderTotalsInputFromFormState(fields))[key],
  )
  const current = useFormFields(([fields]) => fields[path]?.value)
  const previousComputed = useRef(computed)

  useEffect(() => {
    if (initializing) {
      return
    }

    const inputsChanged = previousComputed.current !== computed
    previousComputed.current = computed

    if (!inputsChanged && !isUnsetNumber(current)) {
      return
    }

    if (toFiniteNumber(current) === computed) {
      return
    }

    dispatchFields({
      type: 'UPDATE',
      path,
      value: computed,
      // Clears a "required" error left by an earlier Save attempt.
      valid: true,
      errorMessage: undefined,
    })
  }, [computed, current, dispatchFields, initializing, path])
}

type DeliverySettings = Pick<BusinessInfo, 'deliveryPriceDkk' | 'freeDeliveryAboveDkk'>

/** The delivery price and free-delivery threshold from Site Settings; null until loaded. */
function useDeliverySettings(): DeliverySettings | null {
  const { config } = useConfig()
  const [settings, setSettings] = useState<DeliverySettings | null>(null)
  // Relative on purpose (like the customer lookup): always the origin the
  // admin was opened on.
  const settingsUrl = `${config.routes.api}/globals/settings?depth=0`

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      try {
        const response = await fetch(settingsUrl, { credentials: 'include' })
        if (!response.ok || cancelled) {
          return
        }

        const info = businessInfoFromSettings(await response.json())
        if (!cancelled) {
          setSettings(info)
        }
      } catch {
        // Without the settings the field simply stays manual.
      }
    }

    void load()

    return () => {
      cancelled = true
    }
  }, [settingsUrl])

  return settings
}

/**
 * Gives an order made or edited in the admin the same delivery cost checkout
 * would charge (deliveryCostDkk: the Site Settings price for home delivery,
 * free from the threshold, nothing for pickup), and keeps it right when the
 * shipping method or the lines change.
 *
 * The field stays a normal input: nextAutoShippingCost only rewrites it while
 * it still holds the amount the settings implied, so a typed amount is kept.
 * Orders whose amounts are locked are never touched.
 */
function useAutoShippingCost(path: string): void {
  const { id: documentId, data, initialData } = useDocumentInfo()
  const { dispatchFields } = useForm()
  const initializing = useFormInitializing()
  const settings = useDeliverySettings()
  const subtotal = useFormFields(
    ([fields]) => computeOrderTotals(orderTotalsInputFromFormState(fields)).subtotalDkk,
  )
  const isDelivery =
    useFormFields(([fields]) => fields.shippingMethod?.value) === SHIPPING_METHOD.DELIVERY
  const current = useFormFields(([fields]) => fields[path]?.value)

  const savedOrder = (data ?? initialData) as Pick<Order, 'status' | 'paymentReference'> | undefined
  const locked = isOrderFinanciallyLockedDoc(savedOrder)
  const expected = settings ? deliveryCostDkk(settings, subtotal, isDelivery) : null
  const isNewOrder = documentId == null
  const previousExpected = useRef<number | null>(null)

  useEffect(() => {
    if (initializing || expected == null || locked) {
      return
    }

    const next = nextAutoShippingCost({
      previousExpected: previousExpected.current,
      expected,
      current,
      isNewOrder,
    })
    previousExpected.current = expected

    if (next == null) {
      return
    }

    dispatchFields({ type: 'UPDATE', path, value: next, valid: true, errorMessage: undefined })
  }, [current, dispatchFields, expected, initializing, isNewOrder, locked, path])
}

// A custom field component is not given `admin.readOnly` as its `readOnly`
// prop (only the permission result), so it is passed on here.
function isReadOnly(props: React.ComponentProps<NumberFieldClientComponent>): boolean {
  return props.readOnly === true || props.field.admin?.readOnly === true
}

export const OrderSubtotalField: NumberFieldClientComponent = (props) => {
  useAutoOrderTotal(props.path, 'subtotalDkk')
  return <NumberField {...props} readOnly={isReadOnly(props)} />
}

export const OrderShippingCostField: NumberFieldClientComponent = (props) => {
  useAutoShippingCost(props.path)
  return <NumberField {...props} />
}

export const OrderGrandTotalField: NumberFieldClientComponent = (props) => {
  useAutoOrderTotal(props.path, 'totalDkk')
  return <NumberField {...props} readOnly={isReadOnly(props)} />
}
