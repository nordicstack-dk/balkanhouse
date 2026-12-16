import { MAX_CART_QUANTITY } from '@/lib/cart'
import { SHIPPING_METHOD, type ShippingMethod } from '@/lib/contracts'

/**
 * Checkout input limits (audit item 12). The server action receives whatever a
 * client sends, so every field is checked for type and size here, before any
 * string method is called on it.
 */
export const CHECKOUT_LIMITS = {
  /** Distinct products per order. */
  maxItems: 50,
  /** Units of one product per order. Mirrors the cart's quantity input. */
  maxQuantity: MAX_CART_QUANTITY,
  maxNameLength: 100,
  maxEmailLength: 254,
  maxPhoneLength: 40,
  maxAddressLength: 200,
  maxCityLength: 60,
  maxNotesLength: 500,
} as const

/*
 * Content rules (security review INPUT-1). Names, the address and the notes
 * end up in emails sent from the shop's own domain to whatever address was
 * typed, and mail clients auto-link URLs and phone numbers. So these fields
 * reject links, email addresses, phone-number runs, line breaks and invisible
 * control/bidi characters, while accepting real Romanian and Danish input
 * such as "Ana-Maria O'Neil", "Ștefan", "Søren", "Str. Mihai Eminescu 12,
 * ap. 3" and "Østerbrogade 1, 2. th.".
 */

/** Control characters (incl. CR/LF/tab), zero-width and bidi formatting characters. */
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\u2028\u2029]/u
/**
 * Notes come from a textarea: line feed and tab are fine, and so are the
 * zero-width joiner and emoji tag characters that emoji sequences use.
 * Bidi overrides, other format characters and C0/C1 controls are not.
 */
const NOTES_BAD_CHARS = /(?![\u200D\u{E0020}-\u{E007F}])[\p{Cf}\u2028\u2029\u0000-\u0008\u000B-\u001F\u007F-\u009F]/u

/**
 * Link-looking text that needs no domain analysis: a scheme (`x://`), `www.`,
 * or a bare `http`/`https` word.
 */
const SCHEME_LIKE = new RegExp(
  [
    '[a-z][a-z0-9+.-]*:\\/\\/',
    '(?<![\\p{L}\\p{N}])www\\d?\\.',
    '(?<![\\p{L}\\p{N}])https?(?![\\p{L}\\p{N}])',
  ].join('|'),
  'iu',
)

/** Every "label.label" pair, overlapping, so "paypal.co.uk" yields paypal|co and co|uk. */
const DOT_PAIRS = /(?<![\p{L}\p{N}-])(?=([\p{L}\p{N}-]+)\.([\p{L}\p{N}-]+))/gu

/** Danish floor/side: "2.tv", "st.th", "1.mf", "3.sal", "kl.th". */
const FLOOR_LEFT = /^(?:\d{1,2}|st|kl)$/i
const FLOOR_RIGHT = new Set(['tv', 'th', 'mf', 'sal', 'st'])
/** Street-name abbreviations written without a space: "Str.Mihai", "Gl.Kongevej", "Sdr.Boulevard". */
const STREET_ABBREVIATIONS = new Set([
  // Danish
  'gl', 'ny', 'nr', 'sdr', 'ndr', 'nø', 'sø', 'skt', 'st', 'vestre', 'østre', 'h', 'c',
  // Romanian
  'str', 'bd', 'bdul', 'b-dul', 'bul', 'cal', 'sos', 'șos', 'şos', 'al', 'ale', 'pța', 'pta',
  'sp', 'int', 'nr', 'bl', 'sc', 'et', 'ap', 'jud', 'com', 'mun', 'sat', 'sect', 'sec', 'dr', 'sf',
])
/**
 * Real TLDs of 4+ letters that could follow an abbreviation ("Str.Shop"):
 * these never count as the word after an abbreviation.
 */
const LONG_TLDS = new Set([
  'shop', 'store', 'online', 'site', 'website', 'click', 'live', 'info', 'link', 'life', 'world',
  'today', 'money', 'cash', 'bank', 'email', 'page', 'help', 'support', 'digital', 'cloud', 'group',
  'center', 'network', 'tech', 'space', 'zone', 'host', 'work', 'pics', 'mobi', 'name', 'asia',
  'loan', 'loans', 'finance', 'pay', 'refund', 'delivery', 'express', 'post', 'parcel', 'icu',
])

/**
 * True when `left.right` looks like a domain: the right label is 2+ letters
 * (an alphabetic final label, the shape of every TLD). Exceptions that real
 * addresses need: a one-letter left label (initials, "H.C.Andersen"), a Danish
 * floor/side ("2.tv", "st.th"), or a known street abbreviation followed by a
 * word of 4+ letters that is not itself a TLD ("Str.Mihai", "Gl.Kongevej").
 */
function isDomainPair(left: string, right: string): boolean {
  if (!/^\p{L}{2,}$/u.test(right)) return false
  const l = left.toLowerCase()
  const r = right.toLowerCase()
  if (/^\p{L}$/u.test(left)) return false
  if (FLOOR_LEFT.test(l) && FLOOR_RIGHT.has(r)) return false
  if (STREET_ABBREVIATIONS.has(l) && Array.from(r).length >= 4 && !LONG_TLDS.has(r)) return false
  return true
}

function containsDomain(value: string): boolean {
  for (const match of value.matchAll(DOT_PAIRS)) {
    if (isDomainPair(match[1], match[2])) return true
  }
  return false
}

/**
 * Notes (pickup only, never emailed) use a looser test so prose like
 * "f.eks." or "ca.kl.14" passes: a domain counts there only when the right
 * label is a common TLD or a path follows.
 */
const NOTES_DOMAIN =
  /[\p{L}\p{N}-]\.(?:com|net|org|dk|de|se|no|uk|ro|eu|io|xyz|app|link|ly|do|me|co|info|biz|shop|online|site|top|click|live|pay|cc|tk|ru)(?![\p{L}\p{N}])|[\p{L}\p{N}-]\.\p{L}{2,}\//iu

/** Eight or more digits in a row, optionally split by single spaces, dots, dashes or brackets. */
const PHONE_RUN = /(?:\d[\s().-]?){8,}/u

/** Letters (any script, with combining marks), spaces, hyphen, apostrophe and dot. */
const NAME_CHARS = /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u
/**
 * A dot directly followed by a letter ("paypal.co", "bit.do"): never in a real
 * name. The one exception is an initial between dots, so "H.C. Andersen" passes.
 */
const NAME_DOT_LETTER = /\.(?!\p{L}\.)\p{L}/u
/** Street: letters, digits, spaces and the punctuation real addresses use. */
const STREET_CHARS = /^[\p{L}\p{M}\p{N} .,'"()/#&-]+$/u
/** City: letters, digits (e.g. "2100 København Ø"), spaces, hyphen, apostrophe, dot, comma. */
const CITY_CHARS = /^[\p{L}\p{M}\p{N} .,'()-]+$/u
/** Danish postcode, the only delivery country (create-order.ts DELIVERY_COUNTRY). */
const DK_POSTCODE = /^\d{4}$/
/** Longest first or last name accepted (the hard size cap is maxNameLength). */
export const NAME_MAX_LENGTH = 50

/**
 * Keyboard and copy/paste variants mapped to plain ASCII before validation
 * and storage: acute accent, backtick, prime and curly quotes become an
 * apostrophe; en/em dashes and the minus sign a hyphen; curly double quotes
 * a straight double quote.
 */
export function normalizeTypography(value: string): string {
  return value
    .replace(/[\u00B4\u0060\u02B9\u02BC\u2018\u2019\u2032]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u201C\u201D\u201E\u00AB\u00BB]/g, '"')
}

function isLinkFree(value: string): boolean {
  return !SCHEME_LIKE.test(value) && !containsDomain(value) && !value.includes('@')
}

export function isValidPersonName(value: string): boolean {
  const name = normalizeTypography(value)
  return (
    Array.from(name).length <= NAME_MAX_LENGTH &&
    !CONTROL_CHARS.test(name) &&
    NAME_CHARS.test(name) &&
    !NAME_DOT_LETTER.test(name) &&
    !SCHEME_LIKE.test(name)
  )
}

export function isValidStreet(value: string): boolean {
  const street = normalizeTypography(value)
  return (
    !CONTROL_CHARS.test(street) &&
    STREET_CHARS.test(street) &&
    isLinkFree(street) &&
    !PHONE_RUN.test(street)
  )
}

export function isValidCity(value: string): boolean {
  const city = normalizeTypography(value)
  return (
    !CONTROL_CHARS.test(city) &&
    CITY_CHARS.test(city) &&
    isLinkFree(city) &&
    !PHONE_RUN.test(city)
  )
}

/** "2100", "DK-2100" and "DK 2100" → "2100"; anything else → null. */
export function normalizeDanishPostcode(value: string): string | null {
  const stripped = value.replace(/^dk[\s-]?/i, '')
  return DK_POSTCODE.test(stripped) ? stripped : null
}

/** Notes may hold emoji and line breaks; they must not hold control/bidi characters. */
export function hasValidNotesCharacters(value: string): boolean {
  return !NOTES_BAD_CHARS.test(value)
}

/** Notes must not carry links. */
export function isValidNotes(value: string): boolean {
  return !SCHEME_LIKE.test(value) && !NOTES_DOMAIN.test(value)
}

export type ValidCheckoutInput = {
  firstName: string
  lastName: string
  email: string
  phone: string
  shippingMethod: ShippingMethod
  address?: { street: string; city: string; postalCode: string }
  pickupNotes?: string
  privacyConsent: true
  newsletterOptIn: boolean
  /** Merged by product id, quantities validated. */
  items: { productId: number; quantity: number }[]
}

export type CheckoutInputError =
  | 'invalid_input'
  | 'empty_cart'
  | 'missing_fields'
  | 'missing_address'
  | 'invalid_email'
  | 'privacy_consent_required'
  | 'invalid_name'
  | 'invalid_address'
  | 'invalid_postal_code'
  | 'invalid_notes'
  | 'invalid_characters'

type Result = { ok: true; value: ValidCheckoutInput } | { ok: false; error: CheckoutInputError }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * undefined → '', string → trimmed and NFC-normalised (so a decomposed "ș"
 * from some keyboards is stored like a typed one), anything else → null.
 */
function readString(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') return null
  const trimmed = value.normalize('NFC').replace(/\r\n?/g, '\n').trim()
  return trimmed.length > max ? null : trimmed
}

export function validateCheckoutInput(customer: unknown, items: unknown): Result {
  if (!Array.isArray(items)) return { ok: false, error: 'invalid_input' }
  if (items.length === 0) return { ok: false, error: 'empty_cart' }
  if (!isRecord(customer)) return { ok: false, error: 'invalid_input' }

  // Items: integer product ids and integer quantities in range; duplicates
  // merged so one product cannot be split across lines to dodge the cap.
  const quantities = new Map<number, number>()
  for (const item of items) {
    if (!isRecord(item)) return { ok: false, error: 'invalid_input' }
    const { productId, quantity } = item
    if (typeof productId !== 'number' || !Number.isSafeInteger(productId) || productId <= 0) {
      return { ok: false, error: 'invalid_input' }
    }
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > CHECKOUT_LIMITS.maxQuantity
    ) {
      return { ok: false, error: 'invalid_input' }
    }
    quantities.set(productId, (quantities.get(productId) ?? 0) + quantity)
  }
  if (quantities.size > CHECKOUT_LIMITS.maxItems) return { ok: false, error: 'invalid_input' }
  for (const total of quantities.values()) {
    if (total > CHECKOUT_LIMITS.maxQuantity) return { ok: false, error: 'invalid_input' }
  }

  const firstName = readString(customer.firstName, CHECKOUT_LIMITS.maxNameLength)
  const lastName = readString(customer.lastName, CHECKOUT_LIMITS.maxNameLength)
  const email = readString(customer.email, CHECKOUT_LIMITS.maxEmailLength)
  const phone = readString(customer.phone, CHECKOUT_LIMITS.maxPhoneLength)
  const pickupNotes = readString(customer.pickupNotes, CHECKOUT_LIMITS.maxNotesLength)
  if (
    firstName === null ||
    lastName === null ||
    email === null ||
    phone === null ||
    pickupNotes === null
  ) {
    return { ok: false, error: 'invalid_input' }
  }
  if (!firstName || !lastName || !email || !phone) return { ok: false, error: 'missing_fields' }
  if (!isValidPersonName(firstName) || !isValidPersonName(lastName)) {
    return { ok: false, error: 'invalid_name' }
  }

  if (customer.privacyConsent !== true) return { ok: false, error: 'privacy_consent_required' }

  const normalizedEmail = email.toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { ok: false, error: 'invalid_email' }
  }

  const shippingMethod = customer.shippingMethod
  if (shippingMethod !== SHIPPING_METHOD.PICKUP && shippingMethod !== SHIPPING_METHOD.DELIVERY) {
    return { ok: false, error: 'missing_fields' }
  }

  let address: ValidCheckoutInput['address']
  if (shippingMethod === SHIPPING_METHOD.DELIVERY) {
    const raw = customer.address
    if (raw !== undefined && raw !== null && !isRecord(raw)) {
      return { ok: false, error: 'invalid_input' }
    }
    const source = (raw ?? {}) as Record<string, unknown>
    const street = readString(source.street, CHECKOUT_LIMITS.maxAddressLength)
    const city = readString(source.city, CHECKOUT_LIMITS.maxCityLength)
    const rawPostalCode = readString(source.postalCode, CHECKOUT_LIMITS.maxNameLength)
    if (street === null || city === null || rawPostalCode === null) {
      return { ok: false, error: 'invalid_input' }
    }
    if (!street || !city || !rawPostalCode) return { ok: false, error: 'missing_address' }
    if (!isValidStreet(street) || !isValidCity(city)) return { ok: false, error: 'invalid_address' }
    // Delivery is Denmark only (create-order.ts DELIVERY_COUNTRY = 'DK').
    const postalCode = normalizeDanishPostcode(rawPostalCode)
    if (!postalCode) return { ok: false, error: 'invalid_postal_code' }
    address = { street: normalizeTypography(street), city: normalizeTypography(city), postalCode }
  }

  // Notes are only kept on pickup orders; a delivery order drops them unread.
  if (shippingMethod === SHIPPING_METHOD.PICKUP && pickupNotes) {
    if (!hasValidNotesCharacters(pickupNotes)) return { ok: false, error: 'invalid_characters' }
    if (!isValidNotes(pickupNotes)) return { ok: false, error: 'invalid_notes' }
  }

  return {
    ok: true,
    value: {
      firstName: normalizeTypography(firstName),
      lastName: normalizeTypography(lastName),
      email: normalizedEmail,
      phone,
      shippingMethod,
      address,
      pickupNotes:
        shippingMethod === SHIPPING_METHOD.PICKUP && pickupNotes ? pickupNotes : undefined,
      privacyConsent: true,
      newsletterOptIn: customer.newsletterOptIn === true,
      items: [...quantities].map(([productId, quantity]) => ({ productId, quantity })),
    },
  }
}

type CustomerFields = {
  firstName?: string | null
  lastName?: string | null
  phone?: string | null
  newsletterOptIn?: boolean | null
  privacyConsentAt?: string | null
  address?: { street?: string | null; city?: string | null; postalCode?: string | null } | null
}

/**
 * What an anonymous checkout may change on an EXISTING customer found by email
 * (audit item 11): nothing that is already filled. Blank fields are filled,
 * the newsletter flag can only be switched on, and the first consent time is
 * kept. The order keeps its own snapshot of what was typed, so nothing is lost.
 * Returns null when nothing would change.
 */
export function customerFillInUpdate(
  current: CustomerFields,
  incoming: {
    firstName: string
    lastName: string
    phone: string
    newsletterOptIn: boolean
    privacyConsentAt: string
    address?: { street: string; city: string; postalCode: string; country: string }
  },
): Record<string, unknown> | null {
  const update: Record<string, unknown> = {}
  if (!current.firstName?.trim()) update.firstName = incoming.firstName
  if (!current.lastName?.trim()) update.lastName = incoming.lastName
  if (!current.phone?.trim()) update.phone = incoming.phone
  if (incoming.newsletterOptIn && !current.newsletterOptIn) update.newsletterOptIn = true
  if (!current.privacyConsentAt) update.privacyConsentAt = incoming.privacyConsentAt
  const hasAddress = Boolean(
    current.address?.street?.trim() || current.address?.city?.trim() || current.address?.postalCode?.trim(),
  )
  if (incoming.address && !hasAddress) update.address = incoming.address
  return Object.keys(update).length ? update : null
}
