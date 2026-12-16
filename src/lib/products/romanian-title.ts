import { ValidationError } from 'payload'
import type { Payload, PayloadRequest } from 'payload'

/**
 * Romanian is the default locale, and the product title is required and
 * localized. A product saved only under the en/da admin locale had no Romanian
 * title, so every later default-locale write (the admin, the import) failed
 * with a bare "title is invalid" (audit item 23). These hooks stop that state
 * from being created, repairing it the same way the import does: the Romanian
 * title is filled from the English or Danish one.
 */

const DEFAULT_LOCALE = 'ro'
/** Set on the repair write so the hooks do not run on it again. */
export const RO_TITLE_REPAIR_CONTEXT = 'romanianTitleRepair'

type Titles = Partial<Record<'ro' | 'da' | 'en', string | null>>

function clean(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** The title to copy into Romanian: English first, then Danish. */
export function fallbackRomanianTitle(titles: Titles | null | undefined): string | null {
  return clean(titles?.en) ?? clean(titles?.da)
}

async function storedTitles(
  payload: Pick<Payload, 'findByID'>,
  id: number | string,
  req?: PayloadRequest,
): Promise<Titles> {
  const doc = (await payload.findByID({
    collection: 'products',
    id,
    locale: 'all',
    depth: 0,
    req,
    context: { [RO_TITLE_REPAIR_CONTEXT]: true, skipAdminLabelReadFix: true },
  })) as { title?: unknown }
  return doc.title && typeof doc.title === 'object' ? (doc.title as Titles) : {}
}

/**
 * beforeValidate, Romanian writes: a missing or blank Romanian title is filled
 * from the other locales when the product already has one there; otherwise
 * the save fails with a clear message on the title field.
 */
export async function ensureRomanianTitleOnDefaultLocaleWrite(args: {
  data: Record<string, unknown> | undefined
  originalDoc?: { id?: number | string } | null
  operation: 'create' | 'update'
  req: Pick<PayloadRequest, 'locale' | 'context' | 'payload'> & Partial<PayloadRequest>
}): Promise<Record<string, unknown> | undefined> {
  const { data, originalDoc, operation, req } = args
  if (!data || req.context?.[RO_TITLE_REPAIR_CONTEXT]) return data
  if ((req.locale ?? DEFAULT_LOCALE) !== DEFAULT_LOCALE) return data

  const provided = data.title
  if (clean(provided)) return data
  // An update that does not touch the title keeps the stored one, unless the
  // stored Romanian title is itself missing (the broken state).
  // An explicitly blanked title is the operator's mistake: refuse it below.
  if (operation === 'update' && provided === undefined && originalDoc?.id != null) {
    const titles = await storedTitles(req.payload, originalDoc.id, req as PayloadRequest)
    if (clean(titles.ro)) return data
    const repaired = fallbackRomanianTitle(titles)
    if (repaired) return { ...data, title: repaired }
  }

  throw new ValidationError({
    collection: 'products',
    errors: [
      {
        path: 'title',
        message:
          'A Romanian title is required: Romanian is the shop\u2019s default language. Fill it in (switch the admin language to Română) before saving.',
      },
    ],
  })
}

/**
 * afterChange, en/da writes: when the product still has no Romanian title,
 * copy this one into Romanian in the same transaction, so a product created
 * under another admin locale is never left without a default-locale title.
 */
export async function repairRomanianTitleAfterOtherLocaleWrite(args: {
  doc: { id: number | string; title?: unknown }
  req: Pick<PayloadRequest, 'locale' | 'context' | 'payload'> & Partial<PayloadRequest>
}): Promise<boolean> {
  const { doc, req } = args
  if (req.context?.[RO_TITLE_REPAIR_CONTEXT]) return false
  // The product import writes the Romanian title itself (and repairs a
  // missing one) before its per-locale writes; skip the extra lookup there.
  if (req.context?.skipSkuImageAutoLink && req.context?.skipStorefrontRevalidate) return false
  const locale = req.locale ?? DEFAULT_LOCALE
  if (locale === DEFAULT_LOCALE || locale === 'all') return false

  const titles = await storedTitles(req.payload, doc.id, req as PayloadRequest)
  if (clean(titles.ro)) return false
  const repaired = clean(doc.title) ?? fallbackRomanianTitle(titles)
  if (!repaired) return false

  await req.payload.update({
    collection: 'products',
    id: doc.id,
    locale: DEFAULT_LOCALE,
    data: { title: repaired },
    req: req as PayloadRequest,
    context: {
      [RO_TITLE_REPAIR_CONTEXT]: true,
      skipSkuImageAutoLink: true,
      skipStorefrontRevalidate: true,
    },
  })
  return true
}
