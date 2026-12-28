'use client'

import { useTranslations } from 'next-intl'

import { Link, usePathname } from '@/i18n/navigation'
import type { Category } from '@/payload-types'
import { LinkPendingEdge } from '@/components/ui/LinkPending'
import { OFFERS_SLUG } from '@/lib/promotions'

import { requestShopScrollTop, settleShopScroll } from './ShopScrollTop'

/** The slim category shape the shop layout passes to the client (audit item 33). */
export type NavCategory = Pick<Category, 'id' | 'slug' | 'name'>

type CategoryNavProps = {
  categories: NavCategory[]
  /** Hidden when nothing is discounted, so the row never leads to an empty page. */
  hasOffers?: boolean
}

/* A gold leading edge plus a paper surface, rather than a solid burgundy block
   that would fight the product grid for attention. */
/* Below md the list is one horizontal, scrollable row of chips, so it does not
   push the products below the first screen on a phone (audit item 36). */
const rowBase =
  'relative block whitespace-nowrap rounded-full py-1.5 px-3.5 text-sm ring-1 ring-line/70 transition-all duration-300 ease-glide md:whitespace-normal md:rounded-core md:py-2 md:pl-4 md:pr-3 md:ring-0'
const rowActive = 'bg-paper font-semibold text-burgundy shadow-soft ring-1 ring-line'
const rowIdle = 'text-text/85 hover:bg-paper/70 hover:text-burgundy'

/*
 * Every row leads to another product list, so each one opts out of Next's own
 * scrolling and settles the view through ShopScrollTop instead. The row that is
 * already open has no arrival to wait for: it goes back to the top at once.
 * onNavigate, not onClick, so opening a row in a new tab leaves this page alone.
 */
function scrollProps(isActive: boolean) {
  return {
    scroll: false,
    onNavigate: isActive ? settleShopScroll : requestShopScrollTop,
  } as const
}

function ActiveMark() {
  return (
    <span
      className="absolute inset-y-2 left-0 hidden w-[3px] rounded-full bg-gold md:block"
      aria-hidden
    />
  )
}

export function CategoryNav({ categories, hasOffers = false }: CategoryNavProps) {
  const t = useTranslations('shop')
  const pathname = usePathname()
  // '/shop' -> undefined, '/shop/<slug>' -> '<slug>'
  const activeSlug = decodeURIComponent(pathname.split('/')[2] ?? '') || undefined
  const offersActive = activeSlug === OFFERS_SLUG

  return (
    /*
     * From md up the sidebar stays in view while the endless product list
     * scrolls past, so another category is always one click away. It sticks
     * 5rem from the top: the site header (about 4rem) plus a gap, the same
     * resting place ShopScrollTop gives the shop after a category change.
     *
     * A list taller than the window scrolls inside the sidebar. That makes the
     * nav a clipping box, so it is 0.5rem larger on every side (padding, pulled
     * back by the negative margins) to leave room for the active row's ring and
     * shadow; `md:top-18` is the 5rem less that padding.
     */
    <nav
      aria-label={t('categoriesLabel')}
      className="-mx-4 shrink-0 md:sticky md:top-18 md:-mx-2 md:-my-2 md:max-h-[calc(100dvh-5rem)] md:w-56 md:self-start md:overflow-y-auto md:p-2"
    >
      <ul className="flex gap-2 overflow-x-auto px-4 pb-1 md:block md:space-y-1 md:overflow-visible md:px-0 md:pb-0">
        <li className="shrink-0">
          <Link
            href="/shop"
            {...scrollProps(!activeSlug)}
            className={`${rowBase} ${!activeSlug ? rowActive : rowIdle}`}
          >
            {!activeSlug && <ActiveMark />}
            {t('allCategories')}
            <LinkPendingEdge />
          </Link>
        </li>

        {hasOffers && (
          /* Offers are a filter across the catalogue, not a product type, so the
             row sits above the categories behind a rule. The gold dot ties it to
             the promo tags on the cards. */
          <li className="shrink-0 md:border-b md:border-line/70 md:pb-3">
            <Link
              href={`/shop/${OFFERS_SLUG}`}
              {...scrollProps(offersActive)}
              className={`${rowBase} ${offersActive ? rowActive : rowIdle}`}
            >
              {offersActive && <ActiveMark />}
              <span className="inline-flex items-center gap-2">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-gold" aria-hidden />
                {t('offers')}
              </span>
              <LinkPendingEdge />
            </Link>
          </li>
        )}

        {categories.map((cat) => {
          const isActive = activeSlug === cat.slug
          return (
            <li key={cat.id} className="shrink-0">
              <Link
                href={`/shop/${cat.slug}`}
                {...scrollProps(isActive)}
                className={`${rowBase} ${isActive ? rowActive : rowIdle}`}
              >
                {isActive && <ActiveMark />}
                {cat.name}
                <LinkPendingEdge />
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
