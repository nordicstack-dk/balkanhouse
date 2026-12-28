'use client'

import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { useLocale, useTranslations } from 'next-intl'

import { loadProductBatch } from '@/app/(frontend)/actions/shop-products'
import { productGridClassName } from '@/components/products/product-grid-class'
import { ProductCardSkeleton } from '@/components/ui/Skeleton'
import { Link } from '@/i18n/navigation'

type InfiniteProductsProps = {
  /**
   * Identifies the list (language, category, search, first page). The page also
   * passes it as `key`, so another category starts from a clean state.
   */
  listKey: string
  /** Route of the list, without the locale: '/shop' or '/shop/<slug>'. */
  basePath: string
  categorySlug?: string
  query?: string
  /** The page the server rendered into `children`. */
  startPage: number
  /** The page after it, or null when `children` is already the whole list. */
  nextPage: number | null
  /** The server-rendered cards of the first page. */
  children: ReactNode
}

type Batch = { page: number; items: ReactNode }

/*
 * What the customer had loaded in the lists they were last in. Opening a product
 * and pressing Back remounts this component with only the first page, which is
 * far too short for the browser to put them back where they were. Restoring the
 * loaded pages in the very first render gives the page its full height again.
 *
 * Only for that Back/Forward case: the router hands back the same first-page
 * element it rendered before, while a fresh visit gets a newly rendered one and
 * so starts clean (and never shows cards older than its first page).
 *
 * A handful of lists rather than one, so Back still works after a detour
 * through another list (the header's shop link is always within reach).
 */
type Snapshot = {
  firstPage: ReactNode
  batches: Batch[]
  nextPage: number | null
}
const MAX_SNAPSHOTS = 6
const snapshots = new Map<string, Snapshot>()

function rememberList(listKey: string, snapshot: Snapshot): void {
  // Re-inserting moves the list to the newest end; the oldest falls off.
  snapshots.delete(listKey)
  snapshots.set(listKey, snapshot)
  for (const oldest of snapshots.keys()) {
    if (snapshots.size <= MAX_SNAPSHOTS) break
    snapshots.delete(oldest)
  }
}

/** How far below the viewport the next page starts loading. */
const PRELOAD_MARGIN = '800px 0px'
const SKELETON_COUNT = 4

const noopSubscribe = () => () => {}

/** False in the server HTML and during hydration, true from then on. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
}

const moreButtonClassName =
  'flex h-11 items-center justify-center rounded-full bg-paper px-6 text-sm font-medium text-burgundy shadow-soft ring-1 ring-line transition-all duration-300 ease-glide hover:bg-burgundy hover:text-cream hover:shadow-lift hover:ring-burgundy active:scale-95 aria-disabled:pointer-events-none aria-disabled:opacity-60'

/**
 * The shop's product list as an endless scroll: the server renders the first
 * page, and each further page is fetched and appended as the customer nears the
 * end of what is loaded.
 *
 * Without JavaScript (and for crawlers) the control under the list is a plain
 * link to `?page=N`, which the server still renders, so every product stays
 * reachable.
 */
export function InfiniteProducts({
  listKey,
  basePath,
  categorySlug,
  query,
  startPage,
  nextPage: initialNextPage,
  children,
}: InfiniteProductsProps) {
  const t = useTranslations('shop')
  const locale = useLocale()
  const hydrated = useHydrated()

  const [restored] = useState(() => {
    const snapshot = snapshots.get(listKey)
    return snapshot && snapshot.firstPage === children ? snapshot : null
  })
  const [batches, setBatches] = useState<Batch[]>(restored?.batches ?? [])
  const [nextPage, setNextPage] = useState<number | null>(
    restored ? restored.nextPage : initialNextPage,
  )
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle')

  const inFlight = useRef(false)
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    rememberList(listKey, { firstPage: children, batches, nextPage })
  }, [listKey, children, batches, nextPage])

  const loadMore = useCallback(async () => {
    if (inFlight.current || nextPage == null) return
    inFlight.current = true
    setStatus('loading')
    try {
      const batch = await loadProductBatch({ locale, categorySlug, q: query, page: nextPage })
      if (batch.items) setBatches((loaded) => [...loaded, { page: nextPage, items: batch.items }])
      setNextPage(batch.nextPage)
      setStatus('idle')
    } catch {
      // Offline, or a deploy replaced the action while this tab was open. The
      // button below stays as a manual retry; nothing is retried automatically.
      setStatus('error')
    } finally {
      inFlight.current = false
    }
  }, [locale, categorySlug, query, nextPage])

  // Re-created after every batch: a new observer reports its target's current
  // state at once, so a batch too short to push the sentinel out of range (or a
  // very tall window) keeps loading instead of waiting for a scroll that may
  // never come.
  useEffect(() => {
    const node = sentinel.current
    if (!node || nextPage == null || status !== 'idle') return
    if (typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore()
      },
      { rootMargin: PRELOAD_MARGIN },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [nextPage, status, loadMore])

  const pageHref = (page: number) => ({
    pathname: basePath,
    query: {
      ...(query ? { q: query } : {}),
      ...(page > 1 ? { page: String(page) } : {}),
    },
  })

  return (
    <div>
      {startPage > 1 && (
        /* Reached through a `?page=N` address (an old bookmark, a search
           engine): the list starts mid-way, so offer the way back to its top. */
        <p className="mb-5 text-sm">
          <Link
            href={pageHref(1)}
            className="font-medium text-burgundy underline decoration-gold underline-offset-4 transition-colors duration-300 hover:decoration-burgundy"
          >
            {t('fromStart')}
          </Link>
        </p>
      )}

      <div className={productGridClassName} aria-busy={status === 'loading'}>
        {children}
        {batches.map((batch) => (
          <Fragment key={batch.page}>{batch.items}</Fragment>
        ))}
        {status === 'loading' &&
          Array.from({ length: SKELETON_COUNT }, (_, i) => (
            <div key={`loading-${i}`} aria-hidden>
              <ProductCardSkeleton />
            </div>
          ))}
      </div>

      {nextPage != null && (
        <div ref={sentinel} className="mt-10 flex flex-col items-center gap-3">
          {status === 'error' && (
            <p role="alert" className="text-sm text-text-muted">
              {t('loadMoreError')}
            </p>
          )}
          {hydrated ? (
            <button
              type="button"
              onClick={() => void loadMore()}
              /* aria-disabled, not disabled: a disabled button drops keyboard
                 focus, and loadMore ignores a second call anyway. */
              aria-disabled={status === 'loading'}
              className={moreButtonClassName}
            >
              {status === 'loading' ? t('loadingMore') : t('loadMore')}
            </button>
          ) : (
            <Link href={pageHref(nextPage)} className={moreButtonClassName}>
              {t('loadMore')}
            </Link>
          )}
        </div>
      )}

      {/* Always mounted, so screen readers announce the change of text. */}
      <p role="status" className="sr-only">
        {status === 'loading' ? t('loadingMore') : ''}
      </p>
    </div>
  )
}
