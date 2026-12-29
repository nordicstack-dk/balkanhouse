import { headers } from 'next/headers'
import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { STOREFRONT_CACHE_TAGS, revalidateStorefrontTags } from '@/lib/revalidate-storefront'

import { internalErrorResponse } from '../_lib/error-response'

/**
 * Clear every storefront cache now, triggered by the "Refresh storefront"
 * button in Site Settings.
 *
 * Saving in the admin panel already clears the cache through Payload's hooks.
 * This is for the changes those hooks never see: rows edited directly in the
 * database. Without it such a change waits out the cache's 5-minute lifetime
 * and is then served stale once more before it shows.
 *
 * Authenticated as a signed-in admin, like the other admin actions in this
 * folder. It deletes nothing: the next page load simply reads the database.
 */
export async function POST() {
  try {
    const payload = await getPayloadClient()
    const { user } = await payload.auth({ headers: await headers() })

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    revalidateStorefrontTags(...STOREFRONT_CACHE_TAGS)

    return NextResponse.json({ ok: true })
  } catch (error: unknown) {
    return internalErrorResponse('refresh-storefront', error, 'Refresh failed')
  }
}
