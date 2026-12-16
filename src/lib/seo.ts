import type { Metadata } from 'next'

import { routing, type Locale } from '@/i18n/routing'
import { getServerUrl } from '@/lib/server-url'

/** A locale-less path, or one per locale when the segment is translated (category slugs). */
export type LocalePath = string | Partial<Record<Locale, string>>

function pathFor(path: LocalePath, locale: Locale): string {
  if (typeof path === 'string') return path
  return path[locale] ?? path[routing.defaultLocale] ?? ''
}

/** Absolute URL of a storefront path in one locale. */
export function localeUrl(path: LocalePath, locale: Locale): string {
  return `${getServerUrl()}/${locale}${pathFor(path, locale)}`
}

/**
 * Canonical and hreflang alternates for a storefront path (audit item 31),
 * e.g. '' (home), '/shop', '/produs/ABC'.
 */
export function localeAlternates(path: LocalePath, locale: Locale): Metadata['alternates'] {
  const languages: Record<string, string> = {}
  for (const l of routing.locales) languages[l] = localeUrl(path, l)
  languages['x-default'] = localeUrl(path, routing.defaultLocale)
  return { canonical: localeUrl(path, locale), languages }
}
