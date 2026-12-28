import { expect, test, type Page } from '@playwright/test'

import { createShop } from '../helpers/storefrontSeed'

/**
 * The shop's product list as an endless scroll, in a real browser: a category
 * seeded with more products than one page (24) loads the rest on scroll, stays
 * reachable without JavaScript, survives a trip to a product and back, and
 * changing category leaves the view at the top of the shop.
 */
const base = 'http://localhost:3000'

test.describe.configure({ mode: 'serial' })

const shop = createShop({ scrollList: true })
const listUrl = `${base}/ro/shop/${shop.scrollList.slug}`
const total = shop.scrollList.count
const loadMore = 'Arată mai multe produse'

test.beforeAll(() => shop.seed())
test.afterAll(() => shop.cleanup())

const cards = (page: Page) => page.locator('#main article')

/** Scrolls to the end of what is loaded until the whole list is there. */
async function loadWholeList(page: Page) {
  await expect(async () => {
    await page.evaluate(() =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
    )
    await expect(cards(page)).toHaveCount(total, { timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
}

test.describe('Shop product list', () => {
  test('loads the next page on scroll instead of offering page links', async ({ page }) => {
    await page.goto(listUrl)
    await expect(cards(page)).toHaveCount(24)

    await loadWholeList(page)

    // Each product exactly once, in order across the two batches.
    const titles = await cards(page).locator('h3').allInnerTexts()
    expect(new Set(titles).size).toBe(total)
    expect(titles[0]).toBe('Derulare de test 01')
    expect(titles[total - 1]).toBe(`Derulare de test ${total}`)

    // The list is complete: nothing left to load, and no numbered pages.
    await expect(page.getByRole('button', { name: loadMore })).toHaveCount(0)
    await expect(page.locator('#main a[href*="page="]')).toHaveCount(0)
  })

  test('without JavaScript the rest of the list is a plain link away', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false })
    const page = await context.newPage()
    await page.goto(listUrl)
    await expect(cards(page)).toHaveCount(24)

    await page.getByRole('link', { name: loadMore }).click()
    await expect(page).toHaveURL(/[?&]page=2$/)
    await expect(cards(page)).toHaveCount(total - 24)
    await expect(page.getByText(`Derulare de test ${total}`)).toBeVisible()
    await context.close()
  })

  test('coming back from a product keeps the loaded products and the place in the list', async ({ page }) => {
    await page.goto(listUrl)
    await loadWholeList(page)

    // A product from the second batch: only there because it was loaded.
    const name = 'Derulare de test 28'
    await page.getByRole('link', { name, exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()

    await page.goBack()
    await expect(page).toHaveURL(listUrl)
    await expect(cards(page)).toHaveCount(total)
    await expect(page.getByRole('link', { name, exact: true })).toBeInViewport()
  })

  test('choosing another category brings the top of the shop to just below the header', async ({ page }) => {
    await page.goto(listUrl)
    // Ends deep in the list, the category links far above the viewport.
    await loadWholeList(page)

    // Clicked in place: Playwright's own click would first scroll the link into
    // view, and where the customer has scrolled to is what is under test.
    await page.locator('#main nav a[href="/ro/shop"]').evaluate((link: HTMLElement) => link.click())
    await expect(page).toHaveURL(`${base}/ro/shop`)

    // The shop's first row sits a small gap under the sticky header: neither
    // hidden behind it nor left somewhere down the old list.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const header = document.querySelector('[data-site-header]')!.getBoundingClientRect()
          const shopTop = document.querySelector('[data-shop-top]')!.getBoundingClientRect()
          return Math.round(shopTop.top - header.bottom)
        }),
      )
      .toBe(16)
    await expect(page.getByRole('heading', { level: 1 })).toBeInViewport()
  })
})
