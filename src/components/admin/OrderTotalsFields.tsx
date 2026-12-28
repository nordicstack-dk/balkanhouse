'use client'

import { NumberField, useForm, useFormFields, useFormInitializing } from '@payloadcms/ui'
import type { NumberFieldClientComponent } from 'payload'
import React, { useEffect, useRef } from 'react'

import { isUnsetNumber, toFiniteNumber } from '@/lib/orders/line-item-row-path'
import { computeOrderTotals, orderTotalsInputFromFormState } from '@/lib/orders/order-totals'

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

// A custom field component is not given `admin.readOnly` as its `readOnly`
// prop (only the permission result), so it is passed on here.
function isReadOnly(props: React.ComponentProps<NumberFieldClientComponent>): boolean {
  return props.readOnly === true || props.field.admin?.readOnly === true
}

export const OrderSubtotalField: NumberFieldClientComponent = (props) => {
  useAutoOrderTotal(props.path, 'subtotalDkk')
  return <NumberField {...props} readOnly={isReadOnly(props)} />
}

export const OrderGrandTotalField: NumberFieldClientComponent = (props) => {
  useAutoOrderTotal(props.path, 'totalDkk')
  return <NumberField {...props} readOnly={isReadOnly(props)} />
}
