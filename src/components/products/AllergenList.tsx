import { useTranslations } from 'next-intl'

import type { AllergenEU } from '@/lib/contracts'

/**
 * Allergens in the shopper's language (audit item 30): labels come from the
 * `allergens.<code>` message keys, not the English admin labels in enums.ts.
 */
export function AllergenList({ allergens }: { allergens: AllergenEU[] }) {
  const t = useTranslations('allergens')
  if (!allergens.length) return null

  return (
    <ul className="flex flex-wrap gap-2">
      {allergens.map((a) => (
        <li
          key={a}
          className="rounded-tag bg-cream px-2.5 py-1 text-sm text-text ring-1 ring-line"
        >
          {t(a)}
        </li>
      ))}
    </ul>
  )
}
