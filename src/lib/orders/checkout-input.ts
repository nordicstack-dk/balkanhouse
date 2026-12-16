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
/** Same, but allowing line feed and tab: notes come from a textarea. */
const CONTROL_CHARS_EXCEPT_NEWLINE = /[\p{Cf}\u2028\u2029\u0000-\u0008\u000B-\u001F\u007F-\u009F]/u

/**
 * Link-looking text: a scheme (`https://`, `mailto:`-style `x://`), `www.`, a
 * bare `http`/`https` word, or `label.tld` for TLDs that phishing commonly
 * uses. `Str.Mihai` or `Gl.Kongevej` (no space after the dot) are not caught,
 * because their second part is not in the TLD list.
 */
const URL_LIKE = new RegExp(
  [
    '[a-z][a-z0-9+.-]*:\\/\\/',
    '(?<![\\p{L}\\p{N}])www\\d?\\.',
    '(?<![\\p{L}\\p{N}])https?(?![\\p{L}\\p{N}])',
    '[\\p{L}\\p{N}-]\\.(?:com|net|org|dk|ro|eu|io|xyz|app|link|ly|info|biz|shop|online|site|top|click|live|pay|cc|tk|ru)(?![\\p{L}\\p{N}])',
  ].join('|'),
  'iu',
)

/** Eight or more digits in a row, optionally split by single spaces, dots, dashes or brackets. */
const PHONE_RUN = /(?:\d[\s().-]?){8,}/u

/** Letters (any script, with combining marks), spaces, hyphen, apostrophes and dot. */
const NAME_CHARS = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u
/** Street: letters, digits, spaces and the punctuation real addresses use. */
const STREET_CHARS = /^[\p{L}\p{M}\p{N} .,'’()/#&-]+$/u
/** City: letters, digits (e.g. "2100 København Ø"), spaces, hyphen, apostrophes, dot, comma. */
const CITY_CHARS = /^[\p{L}\p{M}\p{N} .,'’()-]+$/u
/** Danish postcode, the only delivery country (create-order.ts DELIVERY_COUNTRY). */
const DK_POSTCODE = /^\d{4}$/
/** Longest first or last name accepted (the hard size cap is maxNameLength). */
export const NAME_MAX_LENGTH = 50

function isLinkFree(value: string): boolean {
  return !URL_LIKE.test(value) && !value.includes('@')
}

export function isValidPersonName(value: string): boolean {
  return (
    Array.from(value).length <= NAME_MAX_LENGTH &&
    !CONTROL_CHARS.test(value) &&
    NAME_CHARS.test(value) &&
    isLinkFree(value)
  )
}

export function isValidStreet(value: string): boolean {
  return (
    !CONTROL_CHARS.test(value) &&
    STREET_CHARS.test(value) &&
    isLinkFree(value) &&
    !PHONE_RUN.test(value)
  )
}

export function isValidCity(value: string): boolean {
  return (
    !CONTROL_CHARS.test(value) &&
    CITY_CHARS.test(value) &&
    isLinkFree(value) &&
    !PHONE_RUN.test(value)
  )
}

/** "2100", "DK-2100" and "DK 2100" → "2100"; anything else → null. */
export function normalizeDanishPostcode(value: string): string | null {
  const stripped = value.replace(/^dk[\s-]?/i, '')
  return DK_POSTCODE.test(stripped) ? stripped : null
}

export function isValidNotes(value: string): boolean {
  return !CONTROL_CHARS_EXCEPT_NEWLINE.test(value) && !URL_LIKE.test(value)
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
    address = { street, city, postalCode }
  }

  // Notes are only kept on pickup orders; a delivery order drops them unread.
  if (shippingMethod === SHIPPING_METHOD.PICKUP && pickupNotes && !isValidNotes(pickupNotes)) {
    return { ok: false, error: 'invalid_notes' }
  }

  return {
    ok: true,
    value: {
      firstName,
      lastName,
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
