import { expect, test, type Page } from '@playwright/test'

import { cleanupStorefront, seedStorefront, shop } from '../helpers/storefrontSeed'

/**
 * Customer flows in a real browser, against products seeded into the test
 * database: browsing, search, language switching, cart, checkout and the
 * confirmation page. No email or payment keys are set in the test environment,
 * so placing an order sends nothing outside this machine.
 */
const base = 'http://localhost:3000'
const productUrl = (locale: string, sku: string) => `${base}/${locale}/produs/${encodeURIComponent(sku)}`

test.describe.configure({ mode: 'serial' })

test.beforeAll(() => seedStorefront())
test.afterAll(() => cleanupStorefront())

async function addInStockProductToCart(page: Page) {
  await page.goto(productUrl('ro', shop.inStock.sku))
  await expect(page.getByRole('heading', { level: 1, name: shop.inStock.ro })).toBeVisible()
  await page.getByRole('button', { name: 'Adaugă în coș' }).first().click()
  await expect(page.getByRole('button', { name: /Adăugat|Adaugat/ }).first()).toBeVisible()
}

async function openCheckoutWithProduct(page: Page) {
  await addInStockProductToCart(page)
  await page.goto(`${base}/ro/cos`)
  await expect(page.getByText(shop.inStock.ro).first()).toBeVisible()
  await page.getByRole('link', { name: 'Continuă spre finalizare' }).or(page.getByRole('button', { name: 'Continuă spre finalizare' })).first().click()
  await expect(page).toHaveURL(/\/ro\/checkout$/)
}

async function fillPickupDetails(page: Page, firstName = 'Ana') {
  await page.locator('#firstName').fill(firstName)
  await page.locator('#lastName').fill('Popescu')
  await page.locator('#email').fill(shop.shopperEmail)
  await page.locator('#phone').fill('+45 12 34 56 78')
  await page.locator('#privacyConsent').check()
}

test.describe('Storefront', () => {
  test('the bare domain redirects to a language', async ({ browser }) => {
    const ro = await browser.newContext({ locale: 'ro-RO' })
    const roPage = await ro.newPage()
    await roPage.goto(base)
    await expect(roPage).toHaveURL(`${base}/ro`)
    await ro.close()

    const da = await browser.newContext({ locale: 'da-DK' })
    const daPage = await da.newPage()
    await daPage.goto(base)
    await expect(daPage).toHaveURL(`${base}/da`)
    await da.close()
  })

  test('search finds published products, ignoring diacritics, and never hidden ones', async ({ page }) => {
    await page.goto(`${base}/ro/shop`)
    await page.getByLabel(/caută/i).first().fill('zacusca de test')
    await page.getByRole('button', { name: 'Caută', exact: true }).click()
    await expect(page).toHaveURL(/[?&]q=/)
    await expect(page.getByText(shop.inStock.ro).first()).toBeVisible()

    await page.goto(`${base}/ro/shop?q=${encodeURIComponent('magiun epuizat de test')}`)
    await expect(page.getByText(shop.soldOut.ro).first()).toBeVisible()

    await page.goto(`${base}/ro/shop?q=${encodeURIComponent('produs ascuns de test')}`)
    await expect(page.locator('#main').getByText('Nu am găsit produse.')).toBeVisible()
    // The page repeats the query, so look for the product card, not the words.
    await expect(page.locator(`a[href*="${encodeURIComponent(shop.hidden.sku)}"]`)).toHaveCount(0)
    await expect(page.getByText(shop.hidden.ro, { exact: true })).toHaveCount(0)
  })

  test('a sold-out product cannot be added to the cart', async ({ page }) => {
    await page.goto(productUrl('ro', shop.soldOut.sku))
    await expect(page.getByRole('heading', { level: 1, name: shop.soldOut.ro })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Indisponibil' }).first()).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Adaugă în coș' })).toHaveCount(0)
  })

  test('a hidden product page is not found', async ({ page }) => {
    const response = await page.goto(productUrl('ro', shop.hidden.sku))
    expect(response?.status()).toBe(404)
    await expect(page.getByText(shop.hidden.ro)).toHaveCount(0)
  })

  test('the language switcher keeps the page and translates it', async ({ page }) => {
    await page.goto(productUrl('ro', shop.inStock.sku))
    await expect(page.getByRole('heading', { level: 1, name: shop.inStock.ro })).toBeVisible()
    await page.getByRole('link', { name: 'DA', exact: true }).first().click()
    await expect(page).toHaveURL(productUrl('da', shop.inStock.sku))
    await expect(page.getByRole('heading', { level: 1, name: shop.inStock.da })).toBeVisible()
  })

  test('the cart survives a reload', async ({ page }) => {
    await addInStockProductToCart(page)
    await page.goto(`${base}/ro/cos`)
    await expect(page.getByText(shop.inStock.ro).first()).toBeVisible()
    await page.reload()
    await expect(page.getByText(shop.inStock.ro).first()).toBeVisible()
    await expect(page.getByText(/25,50/).first()).toBeVisible()
  })

  test('checkout refuses a name that carries a link, and places no order', async ({ page }) => {
    await openCheckoutWithProduct(page)
    await fillPickupDetails(page, 'Win www.evil.example')
    await page.getByRole('button', { name: 'Trimite comanda' }).click()
    await expect(page.getByText(/scrii prenumele și numele doar cu litere/)).toBeVisible()
    await expect(page).toHaveURL(/\/ro\/checkout$/)
  })

  test('a customer places a pickup order and sees the confirmation', async ({ page }) => {
    await openCheckoutWithProduct(page)
    await fillPickupDetails(page)
    await page.getByRole('button', { name: 'Trimite comanda' }).click()

    await expect(page).toHaveURL(/\/ro\/checkout\/confirmation\?order=BH-/, { timeout: 30_000 })
    await expect(page.getByRole('heading', { name: 'Comanda ta a fost înregistrată' })).toBeVisible()
    await expect(page.getByText(/BH-[0-9A-Z]{6,12}-[0-9A-Z]{1,8}/).first()).toBeVisible()
    await expect(page.getByText(/25,50/).first()).toBeVisible()
    // The address is masked on the page; the full address never appears.
    await expect(page.getByText('e***@example.invalid')).toBeVisible()
    await expect(page.getByText(shop.shopperEmail)).toHaveCount(0)

    // The cart is emptied once the order is placed.
    await page.goto(`${base}/ro/cos`)
    await expect(page.getByText(shop.inStock.ro)).toHaveCount(0)
  })

  test('the confirmation page does not reveal unknown or malformed orders', async ({ page }) => {
    for (const order of ['BH-ZZZZZZZZ-ZZZZZZZZ', 'not-an-order', '<script>alert(1)</script>']) {
      await page.goto(`${base}/ro/checkout/confirmation?order=${encodeURIComponent(order)}`)
      await expect(page.getByRole('heading', { name: 'Comanda nu a fost găsită' })).toBeVisible()
      await expect(page.getByText(order)).toHaveCount(0)
    }
  })
})
