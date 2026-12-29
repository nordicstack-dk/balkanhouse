'use client'

import { Button, toast } from '@payloadcms/ui'
import React, { useCallback, useState } from 'react'

/**
 * "Refresh storefront" in Site Settings: clears every storefront cache on
 * demand (POST /api/admin/refresh-storefront).
 *
 * Saving in the admin panel clears the cache by itself, so this is only needed
 * after a change made directly in the database. Nothing is deleted and nothing
 * in the form changes, hence no confirmation and no form reset.
 */
export function RefreshStorefrontButton() {
  const [loading, setLoading] = useState(false)

  const handleRefresh = useCallback(async () => {
    if (loading) return

    setLoading(true)
    try {
      const response = await fetch('/api/admin/refresh-storefront', {
        method: 'POST',
        credentials: 'include',
      })
      const body = (await response.json()) as { ok?: boolean; error?: string }

      if (!response.ok) {
        toast.error(body.error ?? 'Refresh failed')
        return
      }

      toast.success('Storefront refreshed. The next page load reads the database.')
    } catch {
      toast.error('Refresh failed')
    } finally {
      setLoading(false)
    }
  }, [loading])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
      <div>
        <Button buttonStyle="secondary" disabled={loading} onClick={handleRefresh} type="button">
          {loading ? 'Refreshing…' : 'Refresh storefront now'}
        </Button>
      </div>
      <p style={{ margin: 0, color: 'var(--theme-elevation-500)' }}>
        Clears the storefront cache, so the shop shows what the database holds right now. Use it
        after changing products, categories, promotions or page content directly in the database.
        Changes saved in this admin panel do not need it.
      </p>
    </div>
  )
}
