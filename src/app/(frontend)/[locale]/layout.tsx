import type { Metadata } from 'next'
import { Playfair_Display, Source_Sans_3 } from 'next/font/google'
import { Suspense } from 'react'
import { NextIntlClientProvider } from 'next-intl'
import { getMessages, getTranslations, setRequestLocale } from 'next-intl/server'
import { hasLocale } from 'next-intl'
import { notFound } from 'next/navigation'

import '../../../styles/globals.css'

import { AnalyticsTracker } from '@/components/analytics/AnalyticsTracker'
import { Footer } from '@/components/layout/Footer'
import { Header } from '@/components/layout/Header'
import { NavigationProgress } from '@/components/layout/NavigationProgress'
import { CartProvider } from '@/components/cart/CartProvider'
import { routing, type Locale } from '@/i18n/routing'
import { businessInfoFromSettings } from '@/lib/business-info'
import { localeAlternates } from '@/lib/seo'
import { getServerUrl } from '@/lib/server-url'
import { getSiteSettings } from '@/lib/storefront'

const sourceSans = Source_Sans_3({
  subsets: ['latin', 'latin-ext'],
  variable: '--font-source-sans',
  display: 'swap',
})

const playfair = Playfair_Display({
  subsets: ['latin', 'latin-ext'],
  variable: '--font-playfair',
  display: 'swap',
})

type Props = {
  children: React.ReactNode
  params: Promise<{ locale: string }>
}

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>
}): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale: locale as Locale, namespace: 'meta' })

  return {
    metadataBase: new URL(getServerUrl()),
    // Pages set their own title; this is the fallback and the suffix (item 31).
    title: { default: t('title'), template: '%s — Balkan House' },
    description: t('description'),
    alternates: hasLocale(routing.locales, locale) ? localeAlternates('', locale) : undefined,
  }
}

/**
 * Root layout of the storefront. It owns <html> so the document carries the
 * page's language (audit item 34, WCAG 3.1.1). The locale comes from the route
 * parameter, not from getLocale()/headers, so the prerendered pages stay static.
 */
export default async function LocaleLayout({ children, params }: Props) {
  const { locale } = await params

  if (!hasLocale(routing.locales, locale)) {
    notFound()
  }

  setRequestLocale(locale)
  const [messages, settings, t] = await Promise.all([
    getMessages(),
    getSiteSettings(),
    getTranslations('common'),
  ])

  return (
    <html lang={locale} className={`${sourceSans.variable} ${playfair.variable}`}>
      <body className="min-h-dvh bg-cream font-sans text-text antialiased">
        <NextIntlClientProvider messages={messages}>
          <CartProvider>
            {/* First focusable element: keyboard users skip the header (item 35). */}
            <a
              href="#main"
              className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-burgundy focus:px-5 focus:py-2.5 focus:font-semibold focus:text-cream focus:shadow-lift"
            >
              {t('skipToContent')}
            </a>
            <div className="flex min-h-dvh flex-col">
              {/* Suspense because it reads useSearchParams, same as the header's
                  language switcher. */}
              <Suspense fallback={null}>
                <NavigationProgress />
              </Suspense>
              {/* Cookieless page-view tracking. Renders nothing and stores nothing
                  on the device — see src/lib/analytics/contracts.ts. */}
              <AnalyticsTracker />
              <Header />
              <main
                id="main"
                tabIndex={-1}
                className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 outline-none md:py-16"
              >
                {children}
              </main>
              <Footer
                supportEmail={settings.email}
                supportPhone={settings.phone}
                business={businessInfoFromSettings(settings)}
              />
            </div>
          </CartProvider>
        </NextIntlClientProvider>
        {/* Fixed paper grain over the whole storefront — see .bh-grain */}
        <div className="bh-grain" aria-hidden />
      </body>
    </html>
  )
}
