import { expect, test, type Page } from '@playwright/test'

import { login } from '../helpers/login'
import { createAdminUser } from '../helpers/seedUser'
import { adminApi } from '../helpers/shopApi'
import { createShop } from '../helpers/storefrontSeed'

/**
 * Order flows beyond a plain pickup order: home delivery and free delivery,
 * promotions, a price that changes while the product sits in the cart, and the
 * owner's side (payment link) through to the customer paying. Payments go to
 * the local Frisbii stand-in (tests/helpers/frisbii-mock.mjs), never to Frisbii.
 */
const base = 'http://localhost:3000'
const shop = createShop()
const admin = createAdminUser('orders')
let api: Awaited<ReturnType<typeof adminApi>>
let originalSettings: Record<string, unknown> = {}
let promotionId: number | null = null

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  shop.seed()
  admin.seed()
  api = await adminApi(admin)
  const settings = await api.getSettings()
  originalSettings = {
    deliveryPriceDkk: settings.deliveryPriceDkk ?? null,
    freeDeliveryAboveDkk: settings.freeDeliveryAboveDkk ?? null,
  }
})

test.afterAll(async () => {
  if (api) {
    if (promotionId != null) await api.deletePromotion(promotionId).catch(() => {})
    await api.updateSettings(originalSettings).catch(() => {})
    await api.dispose()
  }
  shop.cleanup()
  admin.cleanup()
})

async function goToCheckout(page: Page) {
  await page.goto(`${base}/ro/produs/${encodeURIComponent(shop.inStock.sku)}`)
  await expect(page.getByRole('heading', { level: 1, name: shop.inStock.ro })).toBeVisible()
  await page.getByRole('button', { name: 'Adaugă în coș' }).first().click()
  await expect(page.getByRole('button', { name: 'Adăugat în coș' }).first()).toBeVisible()
  await page.goto(`${base}/ro/checkout`)
  await expect(page.getByRole('heading', { name: 'Finalizare comandă' })).toBeVisible()
}

async function fillContact(page: Page) {
  await page.locator('#firstName').fill('Ana')
  await page.locator('#lastName').fill('Popescu')
  await page.locator('#email').fill(shop.shopperEmail)
  await page.locator('#phone').fill('+45 12 34 56 78')
}

async function chooseDelivery(page: Page) {
  await page.getByLabel(/Livrare la domiciliu/).check()
  await page.locator('#street').fill('Nørrebrogade 1')
  await page.locator('#city').fill('København N')
  await page.locator('#postalCode').fill('2200')
}

async function submitAndGetOrderNumber(page: Page): Promise<string> {
  await page.locator('#privacyConsent').check()
  await page.getByRole('button', { name: 'Trimite comanda' }).click()
  await expect(page).toHaveURL(/\/ro\/checkout\/confirmation\?order=BH-/, { timeout: 30_000 })
  return new URL(page.url()).searchParams.get('order')!
}

test.describe('Orders', () => {
  test('home delivery adds the delivery price to the order', async ({ page }) => {
    await api.updateSettings({ deliveryPriceDkk: 49, freeDeliveryAboveDkk: 500 })
    await goToCheckout(page)
    await fillContact(page)
    await chooseDelivery(page)
    await expect(page.getByText(/49,00/).first()).toBeVisible()
    await expect(page.getByText(/74,50/).first()).toBeVisible()

    const orderNumber = await submitAndGetOrderNumber(page)
    await expect(page.getByText(/74,50/).first()).toBeVisible()
    const order = await api.orderByNumber(orderNumber)
    expect(order.shippingMethod).toBe('delivery')
    expect(order.totalDkk).toBe(74.5)
  })

  test('delivery is free above the threshold', async ({ page }) => {
    await api.updateSettings({ deliveryPriceDkk: 49, freeDeliveryAboveDkk: 20 })
    await goToCheckout(page)
    await fillContact(page)
    await chooseDelivery(page)
    await expect(page.getByText('Gratuit', { exact: true }).first()).toBeVisible()

    const orderNumber = await submitAndGetOrderNumber(page)
    expect((await api.orderByNumber(orderNumber)).totalDkk).toBe(25.5)
  })

  test('a promotion lowers the price in the shop and in the order', async ({ page }) => {
    promotionId = await api.createPromotion(`E2E promo ${shop.inStock.sku}`, shop.inStock.sku, 20)
    await page.goto(`${base}/ro/produs/${encodeURIComponent(shop.inStock.sku)}`)
    await expect(page.getByText(/20,40/).first()).toBeVisible()
    await expect(page.getByText(/-20\s?%/).first()).toBeVisible()

    await goToCheckout(page)
    // The checkout summary shows the original price struck through and the saving.
    await expect(page.locator('s', { hasText: '25,50' }).first()).toBeVisible()
    await expect(page.getByText('Economisești')).toBeVisible()
    await expect(page.getByText(/5,10/).first()).toBeVisible()

    // So does the basket, with the discount badge on the line.
    await page.goto(`${base}/ro/cos`)
    await expect(page.locator('s', { hasText: '25,50' }).first()).toBeVisible()
    await expect(page.getByText(/-20\s?%/).first()).toBeVisible()
    await expect(page.getByText('Economisești')).toBeVisible()
    await page.goto(`${base}/ro/checkout`)

    await fillContact(page)
    const orderNumber = await submitAndGetOrderNumber(page)
    await expect(page.getByText(/20,40/).first()).toBeVisible()
    expect((await api.orderByNumber(orderNumber)).totalDkk).toBe(20.4)

    await api.deletePromotion(promotionId)
    promotionId = null
  })

  test('a price that changed in the cart is charged at the new price, and the customer is told', async ({ page }) => {
    await goToCheckout(page)
    await fillContact(page)
    await api.setPrice(shop.inStock.sku, 27)
    try {
      await page.locator('#privacyConsent').check()
      await page.getByRole('button', { name: 'Trimite comanda' }).click()
      await expect(page.getByRole('heading', { name: 'Comanda a fost trimisă, cu un preț actualizat' })).toBeVisible({
        timeout: 30_000,
      })
      await expect(page.getByText(/27,00/).first()).toBeVisible()
    } finally {
      await api.setPrice(shop.inStock.sku, shop.inStock.priceDkk)
    }
  })

  test('the owner sends a payment link and the customer pays', async ({ page, browser }) => {
    await goToCheckout(page)
    await fillContact(page)
    const orderNumber = await submitAndGetOrderNumber(page)
    const order = await api.orderByNumber(orderNumber)
    expect(order.status).toBe('awaiting_confirmation')

    // Owner: open the order in the admin and send the payment link.
    const ownerContext = await browser.newContext()
    const owner = await ownerContext.newPage()
    await login({ page: owner, user: admin })
    await owner.goto(`${base}/admin/collections/orders/${order.id}`)
    await expect(owner.getByRole('heading', { level: 1, name: orderNumber })).toBeVisible({ timeout: 30_000 })
    await owner.getByRole('button', { name: 'Payment', exact: true }).click()
    await owner.getByRole('button', { name: 'Send payment link' }).click()
    const link = owner.getByRole('link', { name: /http:\/\/localhost:3999\/pay\// })
    await expect(link).toBeVisible({ timeout: 30_000 })
    const paymentUrl = await link.getAttribute('href')
    expect((await api.orderByNumber(orderNumber)).status).toBe('awaiting_payment')
    await ownerContext.close()

    // Customer: pay on the (stand-in) payment page and return to the shop.
    await page.goto(paymentUrl!)
    await expect(page).toHaveURL(new RegExp(`/ro/checkout/confirmation\\?order=${orderNumber}`))
    await expect(page.getByRole('heading', { name: 'Plata a fost primită' })).toBeVisible({ timeout: 30_000 })
    expect((await api.orderByNumber(orderNumber)).status).toBe('paid')
  })
})
