import { describe, it, expect } from 'vitest'

import {
  isValidCity,
  isValidNotes,
  isValidPersonName,
  isValidStreet,
  normalizeDanishPostcode,
  validateCheckoutInput,
} from '@/lib/orders/checkout-input'

// Security review INPUT-1: free text in checkout ends up in the "order
// received" email sent to whatever address was typed. Links, emails, phone
// numbers and line breaks must not pass; real customers must.

const item = { productId: 1, quantity: 1 }

const pickupCustomer = {
  firstName: 'Ana',
  lastName: 'Pop',
  email: 'ana@example.invalid',
  phone: '+45 11 22 33 44',
  shippingMethod: 'pickup',
  privacyConsent: true,
}

const deliveryCustomer = {
  ...pickupCustomer,
  shippingMethod: 'delivery',
  address: { street: 'Østerbrogade 1, 2. th.', city: 'København Ø', postalCode: '2100' },
}

function withAddress(address: Record<string, unknown>) {
  return { ...deliveryCustomer, address: { ...deliveryCustomer.address, ...address } }
}

describe('checkout names (INPUT-1)', () => {
  it.each([
    'Ana-Maria',
    "Ana-Maria O'Neil",
    'Ana-Maria O’Neil',
    'Søren',
    'Ștefan',
    'Şerban',
    'Ærøskøbing Åse',
    'Ioana Mădălina',
    'J. R.',
    'Jean-Luc St. Pierre',
    'Zoë',
    'José María de la Cruz',
    // REV-3 / REV-6
    'J. P. Hansen',
    'H.C. Andersen',
    'O\u00B4Neil',
    'Anne\u2013Marie',
  ])('accepts %j', (name) => {
    expect(isValidPersonName(name)).toBe(true)
    const result = validateCheckoutInput({ ...pickupCustomer, firstName: name, lastName: name }, [item])
    expect(result.ok).toBe(true)
  })

  it('stores apostrophe and dash variants as plain ASCII (REV-6)', () => {
    for (const [input, stored] of [
      ['O\u00B4Neil', "O'Neil"],
      ['O\u2019Neil', "O'Neil"],
      ['O\u0060Neil', "O'Neil"],
      ['Anne\u2013Marie', 'Anne-Marie'],
    ]) {
      const result = validateCheckoutInput({ ...pickupCustomer, lastName: input }, [item])
      expect(result.ok && result.value.lastName).toBe(stored)
    }
  })

  it('stores a decomposed diacritic in NFC form', () => {
    const result = validateCheckoutInput(
      { ...pickupCustomer, firstName: 'S\u0326tefan' },
      [item],
    )
    expect(result.ok && result.value.firstName).toBe('Ștefan')
  })

  it.each([
    'Pay at https://x.y',
    'Customer. Pay now at www.evil.dk',
    'Visit balkanhouse-pay.com',
    'support@evil.example',
    'Call 12345678',
    'Call +45 12 34 56 78',
    'Ana\nYour card payment FAILED',
    'Ana\r\nPop',
    'Ana\tPop',
    'Ana\u202Epop', // right-to-left override
    'Ana\u200Bpop', // zero-width space
    'R2D2',
    '-Ana',
    'Ana: urgent',
    'a'.repeat(51),
    // REV-3: domains outside any TLD list
    'Refund at mobilepay-dk.me',
    'Ana paypal.co.uk',
    'Ion bit.do',
    'Ana evil.com',
    'Ana pay-here.shop',
    // Our call: one person per name field, no "&" or brackets
    'Ion & Maria',
    'Pop (Ionescu)',
  ])('rejects %j with invalid_name', (name) => {
    expect(isValidPersonName(name)).toBe(false)
    expect(validateCheckoutInput({ ...pickupCustomer, firstName: name }, [item])).toEqual({
      ok: false,
      error: 'invalid_name',
    })
    expect(validateCheckoutInput({ ...pickupCustomer, lastName: name }, [item])).toEqual({
      ok: false,
      error: 'invalid_name',
    })
  })

  it('keeps the hard size cap as invalid_input', () => {
    expect(validateCheckoutInput({ ...pickupCustomer, firstName: 'x'.repeat(101) }, [item])).toEqual({
      ok: false,
      error: 'invalid_input',
    })
  })
})

describe('checkout delivery address (INPUT-1)', () => {
  it.each([
    'Str. Mihai Eminescu 12, ap. 3',
    'Str.Mihai Eminescu 12',
    'Østerbrogade 1, 2. th.',
    'Nørrebrogade 12, 2. tv.',
    'Gl. Kongevej 10A, st.',
    'Gl.Kongevej 10',
    'H.C. Andersens Boulevard 27, 4. sal',
    "Sankt Hans Gade 5, c/o Ana O'Neil",
    'Bd. Unirii nr. 5, bl. A2, sc. 1, et. 3, ap. 12',
    'Vesterbrogade 123B, 1. mf (#4)',
    'Strada Roșu 3',
    // REV-3: Danish floor/side and Romanian abbreviations without a space
    'Nørrebrogade 1, 2.tv',
    'Østerbrogade 1, st.th',
    'Ved Stranden 2, 1.mf',
    'Amagerbrogade 5, 3.sal',
    'Sdr.Boulevard 12',
    'Bd.Unirii 5',
    // REV-6: copy/paste punctuation
    'Nørrebrogade 1\u20133',
    'Nørrebrogade 1\u20143',
    'Bryggen \u201EKalvebod\u201C 3',
    'Bryggen \u201CKalvebod\u201D 3',
  ])('accepts street %j', (street) => {
    expect(isValidStreet(street)).toBe(true)
    expect(validateCheckoutInput(withAddress({ street }), [item]).ok).toBe(true)
  })

  it.each([
    'Your order is on hold. Pay now at https://balkanhouse-pay.example/x',
    'Gade 1 www.evil.dk',
    'Gade 1, pay at evil.com',
    'Gade 1, bit.ly/abc',
    'Gade 1, call +45 12 34 56 78',
    'Gade 1, call 12345678',
    'Gade 1, mail help@evil.example',
    'Gade 1\nYour order is on hold',
    'Gade 1\u202E',
    'Gade 1: pay now',
    // REV-3: generic domains
    'Login mobilepay.de/x',
    'mobilepay.de/x',
    'evil.com',
    'www.evil.dk',
    'bit.ly/x',
    'pay-here.shop',
    'Gade 1, mobilepay-dk.me',
    'Gade 1 paypal.co.uk',
    'Gade 1 bit.do',
    'Str.Shop 1',
    'Gade 1, Evil.Com',
  ])('rejects street %j with invalid_address', (street) => {
    expect(isValidStreet(street)).toBe(false)
    expect(validateCheckoutInput(withAddress({ street }), [item])).toEqual({
      ok: false,
      error: 'invalid_address',
    })
  })

  it.each(['København K', 'Aarhus C', 'Frederiksberg C', '2100 København Ø', 'Høje-Taastrup', 'K'])(
    'accepts city %j',
    (city) => {
      expect(isValidCity(city)).toBe(true)
      expect(validateCheckoutInput(withAddress({ city }), [item]).ok).toBe(true)
    },
  )

  it.each(['www.evil.dk', 'pay-now.com', 'Aarhus\nC', 'Aarhus 12345678', 'Aarhus @ evil', 'Aarhus/https', 'mobilepay.de', 'pay-here.shop', 'Aarhus bit.do'])(
    'rejects city %j with invalid_address',
    (city) => {
      expect(isValidCity(city)).toBe(false)
      expect(validateCheckoutInput(withAddress({ city }), [item])).toEqual({
        ok: false,
        error: 'invalid_address',
      })
    },
  )

  it('accepts a 4-digit Danish postcode and strips a DK prefix', () => {
    for (const [input, stored] of [
      ['2100', '2100'],
      ['DK-2100', '2100'],
      ['dk 8000', '8000'],
      [' 1050 ', '1050'],
    ]) {
      const result = validateCheckoutInput(withAddress({ postalCode: input }), [item])
      expect(result.ok && result.value.address?.postalCode).toBe(stored)
    }
    expect(normalizeDanishPostcode('2100')).toBe('2100')
  })

  it.each(['12345', 'abc', '210', '21 00', '2100 København', 'DK2100x', '０２１０'])(
    'rejects postcode %j with invalid_postal_code',
    (postalCode) => {
      expect(validateCheckoutInput(withAddress({ postalCode }), [item])).toEqual({
        ok: false,
        error: 'invalid_postal_code',
      })
    },
  )

  it('still reports a missing address before a malformed one', () => {
    expect(validateCheckoutInput(withAddress({ street: '' }), [item])).toEqual({
      ok: false,
      error: 'missing_address',
    })
  })

  it('pickup orders need no address, and an address sent with pickup is ignored', () => {
    const result = validateCheckoutInput(
      { ...pickupCustomer, address: { street: 'https://evil.example', city: 'x', postalCode: 'y' } },
      [item],
    )
    expect(result.ok).toBe(true)
    expect(result.ok && result.value.address).toBeUndefined()
  })
})

describe('checkout pickup notes (INPUT-1)', () => {
  it.each([
    'I will come around 14:30.',
    'Vin pe la ora 17, mulțumesc!\nSun la ușă.',
    'Ring på klokken, 2. sal. Tlf. 11 22 33 44',
    'Please keep the cozonac aside (2 pcs).',
    // REV-6: emoji, including ZWJ sequences and skin tones
    'Mulțumesc! \u{1F64F}\u{1F3FD} \u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u2764\uFE0F',
    'Jeg kommer f.eks. ca.kl.14',
  ])('accepts %j', (pickupNotes) => {
    expect(isValidNotes(pickupNotes)).toBe(true)
    const result = validateCheckoutInput({ ...pickupCustomer, pickupNotes }, [item])
    expect(result.ok && result.value.pickupNotes).toBe(pickupNotes)
  })

  it('normalises CRLF line breaks', () => {
    const result = validateCheckoutInput({ ...pickupCustomer, pickupNotes: 'a\r\nb' }, [item])
    expect(result.ok && result.value.pickupNotes).toBe('a\nb')
  })

  it.each([
    'Pay at https://evil.example/now',
    'See www.evil.dk',
    'evil.com/pay',
    'Pay at mobilepay.de/x',
    'See bit.do',
    'Refund at mobilepay-dk.me',
  ])('rejects %j with invalid_notes', (pickupNotes) => {
    expect(validateCheckoutInput({ ...pickupCustomer, pickupNotes }, [item])).toEqual({
      ok: false,
      error: 'invalid_notes',
    })
  })

  it.each(['Note\u0007bell', 'Note\u202Ereversed', 'Note\u200Bhidden'])(
    'rejects %j with invalid_characters, not the links message (REV-6)',
    (pickupNotes) => {
      expect(validateCheckoutInput({ ...pickupCustomer, pickupNotes }, [item])).toEqual({
        ok: false,
        error: 'invalid_characters',
      })
    },
  )

  it('ignores notes on a delivery order', () => {
    const result = validateCheckoutInput(
      { ...deliveryCustomer, pickupNotes: 'https://evil.example' },
      [item],
    )
    expect(result.ok && result.value.pickupNotes).toBeUndefined()
  })

  it('keeps the 500-character cap', () => {
    expect(validateCheckoutInput({ ...pickupCustomer, pickupNotes: 'x'.repeat(501) }, [item])).toEqual({
      ok: false,
      error: 'invalid_input',
    })
  })
})
