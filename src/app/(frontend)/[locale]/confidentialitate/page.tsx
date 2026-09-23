import { getTranslations, setRequestLocale } from 'next-intl/server'

import { assertLocale } from '@/i18n/locale-guard'
import { getSiteSettings } from '@/lib/storefront'

type Props = {
  params: Promise<{ locale: string }>
}

/**
 * Public privacy notice.
 *
 * This page is the Article 13 half of the analytics work: measuring visitors
 * without consent is lawful precisely *because* the processing is minimal and
 * transparent, and transparency is not optional. The copy deliberately avoids
 * legal register — "a secret that changes every day and is deleted after 48
 * hours" is something a shopper can actually evaluate, where "pseudonymised
 * identifiers subject to rotation" is not.
 *
 * The full reasoning, legal bases and operational detail live in
 * docs/analytics-privacy.md; keep the two in step.
 */
export default async function PrivacyPage({ params }: Props) {
  const { locale: rawLocale } = await params
  const locale = assertLocale(rawLocale)
  setRequestLocale(locale)

  const [t, settings] = await Promise.all([getTranslations('privacy'), getSiteSettings()])
  const email = settings.email?.trim()

  const collected = [t('collect1'), t('collect2'), t('collect3'), t('collect4'), t('collect5')]
  const notCollected = [t('notCollect1'), t('notCollect2'), t('notCollect3')]

  return (
    <div className="max-w-3xl">
      <h1 className="mb-6 text-4xl font-bold text-text md:text-5xl">{t('title')}</h1>

      <p className="text-lg leading-relaxed text-text-muted">{t('intro')}</p>

      <Section title={t('collectTitle')}>
        <p className="leading-relaxed text-text-muted">{t('collectIntro')}</p>
        <List items={collected} />
      </Section>

      <Section title={t('notCollectTitle')}>
        <p className="leading-relaxed text-text-muted">{t('notCollectIntro')}</p>
        <List items={notCollected} />
      </Section>

      {/* The heart of the notice — given its own emphasis rather than being
          buried as the fifth paragraph of a wall of text. */}
      <section className="rounded-core mt-10 border-l-[3px] border-gold bg-cream px-6 py-5">
        <h2 className="text-xl font-bold text-text">{t('keyTitle')}</h2>
        <p className="mt-3 leading-relaxed text-text-muted">{t('keyBody')}</p>
      </section>

      <Section title={t('cookiesTitle')}>
        <p className="leading-relaxed text-text-muted">{t('cookiesBody')}</p>
      </Section>

      <Section title={t('optOutTitle')}>
        <p className="leading-relaxed text-text-muted">{t('optOutBody')}</p>
      </Section>

      <Section title={t('rightsTitle')}>
        <p className="leading-relaxed text-text-muted">{t('rightsBody')}</p>
      </Section>

      {email && (
        <Section title={t('contactTitle')}>
          <p className="leading-relaxed text-text-muted">
            {t('contactBody')}{' '}
            <a
              href={`mailto:${email}`}
              className="font-medium text-burgundy underline decoration-gold decoration-1 underline-offset-4 transition-colors duration-300 hover:text-burgundy-dark hover:decoration-burgundy"
            >
              {email}
            </a>
          </p>
        </Section>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-3 text-xl font-bold text-text">{title}</h2>
      {children}
    </section>
  )
}

function List({ items }: { items: string[] }) {
  return (
    <ul className="mt-4 space-y-2.5">
      {items.map((item) => (
        <li key={item} className="flex gap-3 leading-relaxed text-text-muted">
          <span aria-hidden className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-gold" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  )
}
