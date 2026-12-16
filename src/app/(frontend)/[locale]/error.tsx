'use client'

import { useEffect } from 'react'
import { useTranslations } from 'next-intl'

import { Link } from '@/i18n/navigation'

/**
 * Storefront error boundary (audit item 21): a failed render (database or
 * gateway trouble) shows a friendly page inside the normal layout, with a retry,
 * instead of the bare Next.js error screen.
 */
export default function LocaleError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const t = useTranslations('errorPage')

  useEffect(() => {
    console.error('[storefront] render error', error.digest ?? '', error)
  }, [error])

  return (
    <div className="rounded-shell mx-auto max-w-lg bg-paper p-10 text-center shadow-lift ring-1 ring-line/60">
      <h1 className="text-3xl font-bold text-text">{t('title')}</h1>
      <p className="mx-auto mt-4 max-w-sm leading-relaxed text-text-muted">{t('message')}</p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="rounded-full bg-burgundy px-7 py-3 font-semibold text-cream shadow-soft transition-all duration-500 ease-glide hover:bg-burgundy-dark hover:shadow-lift"
        >
          {t('retry')}
        </button>
        <Link href="/" className="font-semibold text-burgundy underline hover:text-burgundy-dark">
          {t('home')}
        </Link>
      </div>
      {error.digest && <p className="mt-6 text-xs text-text-muted">Ref: {error.digest}</p>}
    </div>
  )
}
